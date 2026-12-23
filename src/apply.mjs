// Makes the changes of a settled plan. Each is recorded before it is made and marked after.
import { lstatSync, symlinkSync } from "node:fs";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { applyRemoval } from "./apply-removal.mjs";
import {
	checkUnchanged,
	findItem,
	itemsOf,
	letSignalsIn,
} from "./apply-shared.mjs";
import { stageBundle } from "./bundle.mjs";
import {
	createBackup,
	homeRelative,
	makeOwnFolder,
	readManaged,
	writeManaged,
} from "./files.mjs";
import { writeEntry } from "./mcp.mjs";
import {
	applyOrder,
	blockText,
	editText,
	planBundle,
	realPlace,
	reasonOf,
	sha,
} from "./plan.mjs";
import { doneText, whatOf } from "./report.mjs";
import { backupSkill, installSkill, putInPlace } from "./skills.mjs";
import { InstallError, runInstall, stillLacking } from "./tools.mjs";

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
	store.data.kept = store.data.kept.filter(
		(kept) => !plan.forget?.some((gone) => isDeepStrictEqual(gone, kept)),
	);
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
