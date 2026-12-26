// Undoes the items that a plan removes. Each is marked before it is undone and dropped after.
import { readdirSync, rmdirSync, rmSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
	checkUnchanged,
	findItem,
	letSignalsIn,
	writeSkill,
} from "./apply-shared.mjs";
import { containersOf, forgetContainers } from "./containers.mjs";
import {
	attempt,
	fileOnRecord,
	ownFolder,
	readManaged,
	writeManaged,
} from "./files.mjs";
import {
	addEntry,
	addHook,
	deleteAt,
	isEmptyJson,
	parseJson,
	printJson,
	pruneEmpty,
	removeEntry,
	removeHook,
	replaceHook,
	setAt,
} from "./json-settings.mjs";
import { keepEdited, keepEntry, restoreEntry } from "./mcp.mjs";
import { hasRules } from "./part-rules.mjs";
import { orderOn, recordsWithout } from "./plan-block.mjs";
import { blockText, itemsOf, reasonOf, sha } from "./plan.mjs";
import { updateChosen, withBlockAgents } from "./record.mjs";
import { removeBlock, writeBlock } from "./preferences/block.mjs";
import {
	doneText,
	keptEdited,
	keptOnRecord,
	notAttempted,
	savedAt,
	stateStays,
	whatOf,
} from "./report.mjs";
import { isBlock } from "./shared-file.mjs";
import { keepStrayed, strayed } from "./skill-folders.mjs";
import { removeSkill } from "./skills.mjs";
import { TARGETS } from "./targets.mjs";
import {
	deleteToml,
	isEmptyToml,
	pruneToml,
	setToml,
} from "./toml-settings.mjs";

const FILE_KINDS = ["key", "list", "hook", "block"];

const isToml = (file) => file.endsWith(".toml");

// The text of a settings or instruction file without one item of ours, or with what was there.
function undoText({ item, at, seen }, text) {
	const { prior } = item;
	if (item.kind === "block") return removeBlock(text, item);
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
		// The block took the line breaks that creedify added with it, so one that is left is the user's.
		return { text, empty: text === "" };
	}
	if (isToml(file)) {
		const next = pruneToml(text, containers);
		return { text: next, empty: isEmptyToml(next) };
	}
	const doc = parseJson(text);
	const size = () => JSON.stringify(doc.data).length;
	const before = size();
	pruneEmpty(doc, containers);
	return {
		// Printing an unchanged document again could still lay it out anew.
		text: size() === before ? text : printJson(doc),
		empty: isEmptyJson(doc),
	};
}

// Takes what `change` names out of its file, then what creedify made around it, and deletes a
// file of creedify's that is left with nothing.
function rewrite({ ctx, store, backup }, change, undo) {
	const { item, at } = change;
	const current = readManaged(ctx, at.file);
	// A file that is gone is made again only for what was there before.
	if (current === null && !(undo && item.prior.present)) return;
	const undone = undo ? undoText(change, current ?? "") : current;
	const containers = containersOf(ctx, store, at.file);
	const tidy = tidyText(at.file, item.kind, undone, containers);
	const gone = tidy.empty && fileOnRecord(ctx, store, at.file)?.created;
	if (gone || tidy.text !== current) {
		writeManaged(ctx, store, backup, at.file, gone ? null : tidy.text);
	}
}

function removeFromFile(run, change) {
	for (const item of itemsOf(change)) run.store.startRemoval(item);
	rewrite(run, change, true);
	forgetContainers(run.ctx, run.store, change);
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
			const needsTerminal = error.name === "McpError" && !error.commandMissing;
			if (needsTerminal && target === "claude" && prior.present) {
				error.message += `\nRun ${plan.removal.command} in a plain terminal, outside a Claude Code session.`;
			}
			throw error;
		}
	},
};

function renderBlock({ ctx, store, backup }, change, records) {
	const { at, seen } = change;
	const agents = itemsOf(change).map((item) => item.target);
	const order = orderOn(store.data, agents);
	const body = blockText(ctx, { order, records }, agents);
	const value = sha(body);
	const items = itemsOf(change).map((item) => ({ ...item, value }));
	const wrote = value !== seen.value;
	// The preview says nothing of a quiet one, which holds what is due unless a part failed to go.
	if (wrote && change.quiet) return { unwritten: true };
	for (const item of items) store.begin({ ...item, before: seen });
	if (wrote) {
		const { text } = writeBlock(readManaged(ctx, at.file), body);
		writeManaged(ctx, store, backup, at.file, text);
	}
	for (const item of items) store.finish(item);
	store.forgetAnswers(items);
	return { unwritten: !wrote };
}

// Returns what there is to say of the item beyond that it was done.
function unmake(run, change, records) {
	const { op, item, seen } = change;
	// An item that only leaves the record may never have been compared with the machine.
	if (seen !== undefined) checkUnchanged(run, change);
	if (op === "render") return renderBlock(run, change, records());
	if (op === "hand") {
		if (seen.value !== item.value) return writeSkill(run, change);
		// The same bytes: only the record changes.
		run.store.handOver(itemsOf(change), change.leaving);
		return;
	}
	if (op === "forget") {
		// Nothing of a block that another agent still reads is tidied away.
		if (FILE_KINDS.includes(item.kind) && !change.quiet) {
			rewrite(run, change, false);
		}
		if (seen !== undefined) forgetContainers(run.ctx, run.store, change);
		// Before the item is dropped, so that one that cannot be saved stays on record.
		const { target, location, prior } = item;
		const saved =
			change.save && keepEntry(run.backup, location, prior.value, target);
		const staying = seen?.present ? seen.value : undefined;
		const kept = keepEdited(
			run.backup,
			findItem(run.store, item),
			null,
			staying,
		);
		// One that another agent still reads was not looked for, and is there.
		const stays = item.kind === "block" && seen?.present !== false;
		for (const each of itemsOf(change)) {
			if (stays) run.store.leave(each);
			else run.store.drop(each, change.heirs);
		}
		return { saved, kept };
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

const without = (drop, ids) =>
	Object.fromEntries(Object.entries(drop).filter(([id]) => !ids.has(id)));

// The records of the parts that are gone, and the commands that would uninstall their CLIs.
// `installing` are the parts that the same run installs, which stay.
function dropParts(store, { drop }, broken, installing) {
	const after = recordsWithout(store.data.parts, without(drop, broken));
	const gone = [];
	// What is removed is no longer chosen, also where it was never done.
	updateChosen(store.data, { drop: without(drop, broken) });
	for (const id of Object.keys(drop)) {
		if (broken.has(id) || !after[id]) continue;
		const left = store.data.items.some((item) => item?.part === id);
		const stays = left || installing.has(id) || after[id].targets.length > 0;
		if (stays) store.data.parts[id] = after[id];
		else {
			gone.push(after[id]);
			delete store.data.parts[id];
		}
		// So that installing it again asks again, but not about a block. One that was refused is still in
		// its file, or its answer would have gone with it.
		const isStillOf = (answer) =>
			isBlock(answer) || (stays && !drop[id]?.includes(answer.target));
		store.data.kept = store.data.kept.filter(
			(answer) => answer.part !== id || isStillOf(answer),
		);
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

function dropStrayed(store, strays, broken) {
	if (!strays.length) return;
	const isGone = (item) =>
		!broken.has(item.part) &&
		strays.some((stray) => isDeepStrictEqual(stray, item));
	keepStrayed(
		store.data,
		strayed(store.data).filter((item) => !isGone(item)),
	);
	store.save();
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

export async function applyRemoval(run, plan, { done, skipped, failed }) {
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
			withBlockAgents(store.data),
			without(plan.removal.drop, staying()),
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
			if (left?.kept?.length) {
				notes.push(keptEdited(left.kept.map((file) => run.ctx.tilde(file))));
			}
			if (left?.missing) {
				const { command } = plan.removal;
				notes.push(left.note, `The next ${command} clears it.`);
			} else if (!change.quiet && !left?.unwritten) {
				done.push({ part: change.part, text: doneText(change) });
			}
		} catch (error) {
			const what = whatOf(change);
			if (isRender(change) && !change.needed) {
				// Nothing that goes is in this block, so the removal is done without it.
				skipped.push({ part: change.part, what, why: reasonOf(error) });
				continue;
			}
			failed.push({
				part: change.part,
				reason: `${what}: ${reasonOf(error)}`,
			});
			restate(change, keptOnRecord);
			// A block that was not written keeps the rules, so their parts must stay on record.
			const owners = isRender(change)
				? plan.removal.parts.filter((id) => hasRules(store.data.parts[id]))
				: [change.part];
			for (const id of owners) broken.add(id);
		}
	}
	await letSignalsIn();
	dropNewFolders(run);
	const installing = new Set(plan.parts.map(({ id }) => id));
	const uninstall = dropParts(store, plan.removal, staying(), installing);
	dropStrayed(store, plan.removal.strays, broken);
	forgetAll(run, changes.filter(isOwn), done, skipped, failed);
	return { notes, uninstall, broken: [...broken] };
}
