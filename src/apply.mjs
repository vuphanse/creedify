// Makes the changes of a settled plan. Each is recorded before it is made and marked after; one
// that is undone is marked before and dropped after.
import {
	lstatSync,
	readdirSync,
	rmdirSync,
	rmSync,
	symlinkSync,
	unlinkSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { stageBundle } from "./bundle.mjs";
import {
	attempt,
	createBackup,
	homeRelative,
	makeOwnFolder,
	ownFolder,
	readManaged,
	writeManaged,
} from "./files.mjs";
import {
	addEntry,
	addHook,
	deleteAt,
	getAt,
	parseJson,
	printJson,
	pruneEmpty,
	removeEntry,
	removeHook,
	replaceHook,
	setAt,
} from "./json-settings.mjs";
import { keepEntry, restoreEntry, sameEntry, writeEntry } from "./mcp.mjs";
import {
	applyOrder,
	blockText,
	editText,
	planBundle,
	PlanError,
	readState,
	realPlace,
	reasonOf,
	sha,
} from "./plan.mjs";
import { removeBlock, writeBlock } from "./preferences/block.mjs";
import { recordsWithout } from "./plan-block.mjs";
import {
	doneText,
	keptOnRecord,
	notAttempted,
	savedAt,
	stateStays,
	whatOf,
} from "./report.mjs";
import {
	backupSkill,
	installSkill,
	putInPlace,
	removeSkill,
} from "./skills.mjs";
import { TARGETS } from "./targets.mjs";
import { deleteToml, pruneToml, setToml } from "./toml-settings.mjs";
import { InstallError, runInstall, stillLacking } from "./tools.mjs";

// A signal that arrived while a command ran is acted on only when the event loop turns, which
// this lets it do before anything else is changed.
async function letSignalsIn() {
	await turn();
	await turn();
}

const findItem = (store, { kind, target, location }) =>
	store.data.items.find(
		(item) =>
			item.kind === kind &&
			item.target === target &&
			item.location === location,
	);

const itemsOf = ({ item, also = [] }) => [item, ...also];

// An adopted item is as the machine has it, so only the record changes.
function adopt({ store }, change) {
	for (const item of itemsOf(change)) {
		const prior =
			item.prior ?? (item.kind === "skill" ? { present: true } : change.seen);
		store.begin({ ...item, prior, before: change.seen });
		store.finish(item);
	}
}

const WRITES = {
	skill({ ctx, store, backup }, change) {
		const { from, place, recorded } = change.at;
		const kept = backupSkill(ctx, backup, from, place, { recorded });
		const backupPath = kept && homeRelative(ctx, kept);
		let prior = { present: false };
		if (change.seen.link !== undefined) prior = change.seen;
		else if (backupPath) prior = { present: true, backup: backupPath };

		for (const item of itemsOf(change)) {
			const earlier = findItem(store, item)?.prior ?? item.prior;
			// A folder that was already there was never copied, and is about to be replaced.
			const lacksCopy = earlier?.present && !earlier.backup && !earlier.link;
			const next = lacksCopy ? prior : (earlier ?? prior);
			const found = findItem(store, item);
			if (found && lacksCopy) found.prior = next;
			store.begin({ ...item, prior: next, before: change.seen });
		}
		noteNewFolder({ ctx, store }, dirname(place));
		installSkill(ctx, backup, from, place, { recorded });
		for (const item of itemsOf(change)) store.finish(item);
	},
	mcp({ ctx, store, backup }, { item, part }) {
		const io = { store, backup, part };
		writeEntry(ctx, io, item.target, item.location, item.value);
	},
	link({ ctx, store }, { at }) {
		makeOwnFolder(ctx);
		putInPlace(ctx, at.path, (made) => symlinkSync(at.link, made));
		store.data.link = at.link;
		store.save();
	},
	file({ ctx, store, backup }, change) {
		const { at, seen } = change;
		const edit = editText(change, readManaged(ctx, at.file));
		for (const item of itemsOf(change)) {
			const next = { ...item, before: seen };
			next.prior ??= seen;
			// Only a block that creedify adds to the file has a separator of its own.
			if (item.kind === "block" && (!seen.present || !findItem(store, item))) {
				next.separator = edit.separator;
			}
			store.begin(next);
		}
		writeManaged(ctx, store, backup, at.file, edit.text);
		if (edit.containers?.length) {
			const { containers } = store.data.files[homeRelative(ctx, at.file)];
			for (const path of edit.containers) {
				if (!containers.some((known) => isDeepStrictEqual(known, path))) {
					containers.push(path);
				}
			}
			store.save();
		}
		for (const item of itemsOf(change)) store.finish(item);
	},
};

// The block as it is due now that the other parts are done, failed or skipped. Null when the file
// and the record already hold that.
function blockAtItsTurn({ ctx, store, plan }, change) {
	// Its own part is done only with the block, which holds that part's rules too.
	const own = plan.parts.find(({ id }) => id === change.part);
	const records = { ...store.data.parts, [own.id]: own.record };
	const body = blockText(
		ctx,
		{ order: plan.knownParts, records },
		itemsOf(change).map((item) => item.target),
	);
	const value = sha(body);
	const next = {
		...change,
		at: { ...change.at, body },
		item: { ...change.item, value },
		also: change.also?.map((item) => ({ ...item, value })),
	};
	const { seen } = change;
	if (!seen.present || seen.value !== value) {
		if (next.op === "adopt") next.op = seen.present ? "update" : "install";
		return next;
	}
	const recorded = itemsOf(next).every((item) => {
		const found = findItem(store, item);
		return found?.status === "done" && found.value === value;
	});
	return recorded ? null : { ...next, op: "adopt" };
}

// A skills folder that was not there is creedify's to take away once nothing is left in it.
function noteNewFolder({ ctx, store }, folder) {
	if (lstatSync(folder, { throwIfNoEntry: false })) return;
	store.data.folders = [
		...new Set([...(store.data.folders ?? []), homeRelative(ctx, folder)]),
	];
	store.save();
}

// A Codex entry is read with its text, whose final newline another change to the file can take.
const sameState = ({ item }, a, b) =>
	item?.kind === "mcp" && a.present && b.present
		? sameEntry(a.value, b.value)
		: isDeepStrictEqual(a, b);

function checkUnchanged({ ctx, plan }, planned) {
	if (sameState(planned, readState(ctx, planned), planned.seen)) return;
	const command = planned.removal ? plan.removal.command : "./install.sh";
	throw new PlanError(
		`changed after the preview, so it was left as it is; run ${command} again`,
	);
}

// Returns the change as it was made, or null when there turned out to be nothing to make.
function make(run, planned) {
	checkUnchanged(run, planned);
	const kind = planned.item?.kind ?? "link";
	const change = kind === "block" ? blockAtItsTurn(run, planned) : planned;
	if (!change) return null;
	if (change.op === "adopt") adopt(run, change);
	else (WRITES[kind] ?? WRITES.file)(run, change);
	forgetKept(run.store, change);
	return change;
}

// An answer about a value is no longer of use once ours is in its place.
function forgetKept(store, change) {
	if (!change.item) return;
	const about = itemsOf(change);
	const kept = store.data.kept.filter(
		(entry) =>
			!about.some(
				(item) =>
					item.kind === entry.kind &&
					item.target === entry.target &&
					item.location === entry.location,
			),
	);
	if (kept.length !== store.data.kept.length) {
		store.data.kept = kept;
		store.save();
	}
}

// --- Removing ---

const FILE_KINDS = ["key", "list", "hook", "block"];

const isToml = (file) => file.endsWith(".toml");

// The text of a settings or instruction file without one item of ours, or with what was there.
function undoText({ item, at, seen }, text) {
	const { prior } = item;
	if (item.kind === "block") return removeBlock(text, item.separator ?? "");
	if (item.kind === "key" && isToml(at.file)) {
		return prior.present
			? setToml(text, at.path, prior.value).text
			: deleteToml(text, at.path, []);
	}
	const doc = parseJson(text);
	const found = item.kind === "hook" && { ...at.hook, hook: seen.value };
	if (item.kind === "key") {
		if (prior.present) setAt(doc, at.path, prior.value);
		else deleteAt(doc, at.path, []);
	} else if (item.kind === "list") {
		// There before creedify, and lost by a change that stopped half way.
		if (prior.present) addEntry(doc, at.path, at.entry);
		else removeEntry(doc, at.path, at.entry);
	} else if (!prior.present) removeHook(doc, found);
	else if (seen.present) replaceHook(doc, found, prior.value);
	else addHook(doc, { ...at.hook, hook: prior.value });
	return printJson(doc);
}

// Drops the containers creedify made that hold nothing now, and says whether the file holds
// nothing at all.
function tidyText(file, kind, text, containers) {
	if (kind === "block") {
		return { text, containers, empty: !text.replace(/^\uFEFF/, "").trim() };
	}
	if (isToml(file)) {
		const next = pruneToml(text, containers);
		const empty = !next.replace(/^\uFEFF/, "").trim();
		return { text: next, containers, empty };
	}
	const doc = parseJson(text);
	const size = () => JSON.stringify(doc.data).length;
	const before = size();
	pruneEmpty(doc, containers);
	return {
		// Printing an unchanged document again could still lay it out anew.
		text: size() === before ? text : printJson(doc),
		containers: containers.filter((path) => getAt(doc, path).present),
		empty: Object.keys(doc.data).length === 0,
	};
}

// Takes what `change` names out of its file, then what creedify made around it, and deletes a
// file of creedify's that is left with nothing.
function rewrite({ ctx, store, backup }, change, undo) {
	const { item, at } = change;
	const current = readManaged(ctx, at.file);
	// A file that is gone is made again only for what was there before.
	if (current === null && !(undo && item.prior.present)) return;
	const rels = [item, ...(change.also ?? [])].map(({ location }) =>
		item.kind === "block" ? location : homeRelative(ctx, at.file),
	);
	const entries = rels.flatMap((rel) => store.data.files[rel] ?? []);
	const containers = entries.flatMap((entry) =>
		Array.isArray(entry.containers) ? entry.containers : [],
	);
	const undone = undo ? undoText(change, current ?? "") : current;
	const tidy = tidyText(at.file, item.kind, undone, containers);
	const gone = tidy.empty && entries.some((entry) => entry.created);
	if (!gone && tidy.text !== current) {
		writeManaged(ctx, store, backup, at.file, tidy.text);
	}
	if (gone) writeManaged(ctx, store, backup, at.file, null);
	const entry = store.data.files[rels[0]];
	if (entry && tidy.containers.length !== entry.containers?.length) {
		entry.containers = tidy.containers;
		store.save();
	}
}

function removeFromFile(run, change) {
	for (const item of itemsOf(change)) run.store.startRemoval(item);
	rewrite(run, change, true);
	for (const item of itemsOf(change)) run.store.drop(item);
}

const REMOVALS = {
	skill({ ctx, store, backup }, change) {
		const { at, item, seen, restore } = change;
		for (const each of itemsOf(change)) store.startRemoval(each);
		if (seen.present && seen.link === undefined) {
			const guarded = item.guarded ?? [];
			backup.folder(at.place, { ships: (path) => guarded.includes(path) });
		}
		removeSkill(ctx, at.place, restore);
		for (const each of itemsOf(change)) store.drop(each);
	},
	mcp({ ctx, store, backup, plan }, { item }) {
		const io = { store, backup, part: item.part };
		const { target, location, prior } = item;
		try {
			return restoreEntry(ctx, io, target, location, prior);
		} catch (error) {
			if (error.name === "McpError" && target === "claude" && prior.present) {
				error.message += `\nRun ${plan.removal.command} in a plain terminal, outside a Claude Code session.`;
			}
			throw error;
		}
	},
};

function renderBlock({ ctx, store, backup }, change, records) {
	const { at, seen } = change;
	const order = store.data.knownParts;
	const agents = itemsOf(change).map((item) => item.target);
	const body = blockText(ctx, { order, records }, agents);
	const value = sha(body);
	const items = itemsOf(change).map((item) => ({ ...item, value }));
	for (const item of items) store.begin({ ...item, before: seen });
	const wrote = value !== seen.value;
	if (wrote) {
		const { text } = writeBlock(readManaged(ctx, at.file), body);
		writeManaged(ctx, store, backup, at.file, text);
	}
	for (const item of items) store.finish(item);
	return { unwritten: !wrote };
}

// Returns what there is to say of the item beyond that it was done.
function unmake(run, change, records) {
	const { op, item, seen } = change;
	// An item that only leaves the record may never have been compared with the machine.
	if (seen !== undefined) checkUnchanged(run, change);
	if (op === "render") return renderBlock(run, change, records());
	if (op === "forget") {
		// Nothing of a block that another agent still reads is tidied away.
		if (FILE_KINDS.includes(item.kind) && !change.quiet) {
			rewrite(run, change, false);
		}
		// Before the item is dropped, so that one that cannot be saved stays on record.
		const saved =
			change.save && keepEntry(run.backup, item.location, item.prior.value);
		for (const each of itemsOf(change)) run.store.drop(each);
		return { saved };
	}
	if (FILE_KINDS.includes(item.kind)) return removeFromFile(run, change);
	return REMOVALS[item.kind](run, change);
}

function dropNewFolders({ ctx, store }) {
	const known = TARGETS.map((target) => target.skillsDir.slice("~/".length));
	const made = Array.isArray(store.data.folders) ? store.data.folders : [];
	const kept = made.filter((rel) => {
		if (!known.includes(rel)) return true;
		try {
			const path = join(ctx.home, rel);
			if (readdirSync(path).length) return true;
			rmdirSync(path);
			return false;
		} catch (error) {
			return error.code !== "ENOENT";
		}
	});
	if (kept.length !== made.length) {
		store.data.folders = kept;
		store.save();
	}
}

// The records of the parts that are gone, and the commands that would uninstall their CLIs.
function dropParts(store, { parts, targets }, broken) {
	const after = recordsWithout(store.data.parts, parts, targets);
	const gone = [];
	for (const id of parts) {
		if (broken.has(id) || !after[id]) continue;
		const left = store.data.items.some((item) => item?.part === id);
		if (left || after[id].targets.length) {
			store.data.parts[id] = after[id];
		} else {
			gone.push(after[id]);
			delete store.data.parts[id];
		}
	}
	store.save();
	const used = Object.values(store.data.parts).map(({ uninstall }) =>
		JSON.stringify(uninstall),
	);
	const commands = gone
		.map(({ uninstall }) => JSON.stringify(uninstall))
		.filter((command) => command !== "null" && !used.includes(command));
	return [...new Set(commands)].map((command) => JSON.parse(command));
}

// Creedify's own link and record, which go only when nothing is left that they serve.
function forgetAll(run, own, done, skipped, failed) {
	const { ctx, store } = run;
	if (!own.some((change) => change.op === "erase")) return;
	if (store.data.items.length || failed.length) {
		const what = "~/.creedify/state.json";
		const why = stateStays(run.plan.removal.command);
		skipped.push({ part: "creedify", what, why });
		return;
	}
	for (const change of own) {
		try {
			if (change.op === "erase") {
				const cache = join(ownFolder(ctx), "cache");
				attempt(ctx, "delete", cache, () =>
					rmSync(cache, { recursive: true, force: true }),
				);
				store.discard();
			} else {
				checkUnchanged(run, change);
				attempt(ctx, "delete", change.at.path, () =>
					unlinkSync(change.at.path),
				);
			}
			done.push({ part: change.part, text: doneText(change) });
		} catch (error) {
			const reason = `${change.where}: ${reasonOf(error)}`;
			failed.push({ part: change.part, reason });
			return;
		}
	}
}

async function applyRemoval(run, plan, { done, skipped, failed }) {
	const { store } = run;
	const changes = plan.changes.filter((change) => change.removal);
	const isOwn = (change) => !change.item;
	const isRender = (change) => change.op === "render";
	const notes = [];
	// A failed action stops its part, and the others go on.
	const broken = new Set();
	// The parts whose records stay as they are.
	const staying = () => new Set([...broken, ...plan.removal.held]);
	const records = () =>
		recordsWithout(
			store.data.parts,
			plan.removal.parts.filter((id) => !staying().has(id)),
			plan.removal.targets,
		);
	const ordered = [
		...changes.filter((change) => !isOwn(change) && !isRender(change)),
		// Written last, from the parts that are gone by then.
		...changes.filter(isRender),
	];
	// Completes the line about an entry that was to be saved.
	const restate = ({ save, why }, outcome) => {
		if (!save) return;
		skipped[skipped.indexOf(save)] = { ...save, why: `${why}; ${outcome}` };
	};
	for (const change of ordered) {
		if (broken.has(change.part) && !isRender(change)) {
			// A quiet one has its line already.
			if (change.quiet) restate(change, keptOnRecord);
			else {
				const what = whatOf(change);
				skipped.push({ part: change.part, what, why: notAttempted });
			}
			continue;
		}
		await letSignalsIn();
		try {
			const left = unmake(run, change, records);
			if (left?.saved) restate(change, savedAt(run.ctx.tilde(left.saved)));
			if (left?.missing) {
				const { command } = plan.removal;
				notes.push(left.note, `The next ${command} clears it.`);
			} else if (!change.quiet && !left?.unwritten) {
				done.push({ part: change.part, text: doneText(change) });
			}
		} catch (error) {
			const reason = `${whatOf(change)}: ${reasonOf(error)}`;
			failed.push({ part: change.part, reason });
			restate(change, keptOnRecord);
			// A block that was not written keeps the rules, so their parts must stay on record.
			const owners = isRender(change)
				? plan.removal.parts.filter((id) => store.data.parts[id]?.rules.length)
				: [change.part];
			for (const id of owners) broken.add(id);
		}
	}
	await letSignalsIn();
	dropNewFolders(run);
	const uninstall = dropParts(store, plan.removal, staying());
	forgetAll(run, changes.filter(isOwn), done, skipped, failed);
	return { notes, uninstall };
}

const sameItem = (a, b) =>
	a.kind === b.kind && a.target === b.target && a.location === b.location;

// What is known about the run before its first change, so that a run that is cut off leaves it.
function recordRun(store, plan) {
	for (const { id, record } of plan.parts) {
		// Agents and rules are recorded once the part is done, because a block takes the rules of
		// every part that is recorded on its agent.
		const { targets = [], rules = [] } = store.data.parts[id] ?? {};
		store.data.parts[id] = { ...record, targets, rules };
	}
	store.data.knownParts = [
		...new Set([...store.data.knownParts, ...plan.knownParts]),
	];
	for (const entry of plan.remember) {
		const others = store.data.kept.filter((kept) => !sameItem(kept, entry));
		store.data.kept = [...others, entry];
	}
	store.save();
}

// Runs each install once, however many parts wait for it.
function installer(run, plan, done) {
	const { ctx, store } = run;
	const installs = plan.changes.filter((change) => change.op === "command");
	const failures = new Map();
	return async ({ id, cli }) => {
		for (const install of installs.filter((i) => i.parts.includes(id))) {
			if (!failures.has(install)) {
				await letSignalsIn();
				let failure = null;
				try {
					runInstall(ctx, install.argv);
					store.command(id, install.argv);
					done.push({ part: id, text: doneText(install) });
				} catch (error) {
					failure = reasonOf(error);
				}
				failures.set(install, failure);
			}
			const reason = failures.get(install) ?? stillLacking(ctx, cli);
			if (reason) return reason;
		}
		return null;
	};
}

// The skills of a part that could list them only now, in place of what the preview had for them.
function listSkills({ ctx, store, plan }, id, changes) {
	const part = plan.sources.parts.find((other) => other.id === id);
	const staged = stageBundle(ctx, part, plan.sources.targets);
	const listed = planBundle(ctx, store, plan.sources, id, staged);
	const covered = (change) =>
		change.item?.kind === "skill" &&
		listed.supplied.includes(realPlace(ctx, change.at.place));
	return {
		...listed,
		changes: [...listed.changes, ...changes.filter((c) => !covered(c))],
	};
}

export async function applyPlan(ctx, store, plan) {
	const run = { ctx, store, backup: createBackup(ctx), plan };
	const done = [];
	const skipped = [...plan.skipped];
	const failed = [...plan.failed];
	const installed = new Set(Object.keys(store.data.parts));
	const broken = new Set(
		[...failed, ...skipped.filter(({ what }) => what === "")].map(
			({ part }) => part,
		),
	);
	recordRun(store, plan);
	// What is removed goes first, so that the install sees the places it frees.
	const removed = plan.removal
		? await applyRemoval(run, plan, { done, skipped, failed })
		: { notes: [], uninstall: [] };
	const changes = plan.changes.filter((change) => !change.removal);

	const apply = async (id, changes) => {
		for (const change of changes) {
			await letSignalsIn();
			try {
				const made = make(run, change);
				if (made) done.push({ part: id, text: doneText(made) });
			} catch (error) {
				const reason = `${whatOf(change)}: ${reasonOf(error)}`;
				failed.push({ part: id, reason });
				broken.add(id);
				return;
			}
		}
	};
	const finish = ({ id, record }) => {
		if (broken.has(id)) return;
		store.data.parts[id] = record;
		store.save();
	};
	const isBlock = (change) => change.item?.kind === "block";
	const blocks = changes.filter(isBlock);
	const others = changes.filter(
		(change) => !isBlock(change) && change.op !== "command",
	);
	const of = (id, changes) => changes.filter((change) => change.part === id);
	const install = installer(run, plan, done);

	// Skills whose supplier is known only after its install, by place.
	const taken = new Map();
	const order = new Map(plan.knownParts.map((id, i) => [id, i]));
	// A later part that now supplies a skill takes it from an earlier one.
	const stillDue = ({ item, at }, id) => {
		if (item?.kind !== "skill" || !taken.size) return true;
		const taker = taken.get(realPlace(ctx, at.place));
		if (!taker || order.get(id) >= order.get(taker)) return true;
		return broken.has(taker) && findItem(store, item)?.part !== taker;
	};

	await apply("creedify", of("creedify", others));
	const withBlock = plan.parts.filter(({ id }) => of(id, blocks).length);
	// Those parts go first, so that it is known what they supply before others write it.
	const first = plan.parts.filter((part) => part.later);
	for (const part of applyOrder([...first, ...plan.parts])) {
		const { id, requires, later } = part;
		const missing = requires.find((other) => broken.has(other));
		if (missing) {
			const why = `requires ${missing}, which failed`;
			skipped.push({ part: id, what: "", why });
			broken.add(id);
			continue;
		}
		let changes = of(id, others).filter((change) => stillDue(change, id));
		let supplied = [];
		try {
			const reason = await install(part);
			if (reason) throw new InstallError(reason);
			if (later) {
				const listed = listSkills(run, id, changes);
				skipped.push(...listed.skipped);
				({ changes, supplied } = listed);
			}
		} catch (error) {
			failed.push({ part: id, reason: reasonOf(error) });
			broken.add(id);
			continue;
		}
		for (const place of supplied) taken.set(place, id);
		await apply(id, changes);
		if (!withBlock.includes(part)) finish(part);
	}

	// The block comes after every part, because it holds the rules of those that are done.
	for (const part of withBlock) {
		if (broken.has(part.id)) continue;
		await apply(part.id, of(part.id, blocks));
		finish(part);
	}
	await letSignalsIn();

	// A part that left nothing behind must not count as installed.
	const present = new Set(store.data.items.map((item) => item?.part));
	for (const id of broken) {
		if (!installed.has(id) && !present.has(id)) delete store.data.parts[id];
	}
	// Saving would bring a deleted record back.
	if (store.exists) store.save();
	const backup = run.backup.dir && ctx.tilde(run.backup.dir);
	return { done, skipped, failed, backup, ...removed };
}
