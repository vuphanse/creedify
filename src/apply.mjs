// Makes the changes of a settled plan. Each is recorded before it is made and marked after.
import { symlinkSync } from "node:fs";
import { setImmediate as turn } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import {
	createBackup,
	homeRelative,
	makeOwnFolder,
	readManaged,
	writeManaged,
} from "./files.mjs";
import { writeEntry } from "./mcp.mjs";
import { editText, PlanError, readState, reasonOf } from "./plan.mjs";
import { doneText, whatOf } from "./report.mjs";
import { backupSkill, installSkill, putInPlace } from "./skills.mjs";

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

function make(run, change) {
	if (!isDeepStrictEqual(readState(run.ctx, change), change.seen)) {
		throw new PlanError(
			"changed after the preview, so it was left as it is; run ./install.sh again",
		);
	}
	const kind = change.item?.kind ?? "link";
	if (change.op === "adopt") adopt(run, change);
	else (WRITES[kind] ?? WRITES.file)(run, change);
	forgetKept(run.store, change);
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
		if (record) store.data.parts[id] = record;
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

export async function applyPlan(ctx, store, plan) {
	const run = { ctx, store, backup: createBackup(ctx) };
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

	const apply = async (id, changes) => {
		for (const change of changes) {
			await letSignalsIn();
			try {
				make(run, change);
				done.push({ part: id, text: doneText(change) });
			} catch (error) {
				const reason = `${whatOf(change)}: ${reasonOf(error)}`;
				failed.push({ part: id, reason });
				broken.add(id);
				return;
			}
		}
	};
	const changesOf = (id) => plan.changes.filter((change) => change.part === id);

	await apply("creedify", changesOf("creedify"));
	for (const { id, requires } of plan.parts) {
		const missing = requires.find((other) => broken.has(other));
		if (missing) {
			const why = `requires ${missing}, which failed`;
			skipped.push({ part: id, what: "", why });
			broken.add(id);
		} else await apply(id, changesOf(id));
	}
	await letSignalsIn();

	// A part that left nothing behind must not count as installed.
	const present = new Set(store.data.items.map((item) => item.part));
	for (const id of broken) {
		if (!installed.has(id) && !present.has(id)) delete store.data.parts[id];
	}
	store.save();
	return { done, skipped, failed };
}
