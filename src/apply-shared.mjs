// What making a change and undoing one both need.
import { lstatSync } from "node:fs";
import { dirname } from "node:path";
import { setImmediate as turn } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { homeRelative } from "./files.mjs";
import { sameEntry, tablesBeside } from "./mcp.mjs";
import { innerComments, placeOf } from "./plan-item.mjs";
import { itemsOf, PlanError, readState } from "./plan.mjs";
import { heldBack, isBlock, isHeld } from "./shared-file.mjs";
import { backupSkill, checkSource, installSkill } from "./skills.mjs";

// A signal that arrived while a command ran is acted on only when the event loop turns, which
// this lets it do before anything else is changed.
export async function letSignalsIn() {
	await turn();
	await turn();
}

export const findItem = (store, { kind, target, location }) =>
	store.data.items.find(
		(item) =>
			item.kind === kind &&
			item.target === target &&
			item.location === location,
	);

// A skills folder that was not there is creedify's to take away once nothing is left in it.
function noteNewFolder({ ctx, store }, folder) {
	if (lstatSync(folder, { throwIfNoEntry: false })) return;
	store.data.folders = [
		...new Set([...(store.data.folders ?? []), homeRelative(ctx, folder)]),
	];
	store.save();
}

// Marks a change as made. Items that leave a shared skills folder to others go in the same step.
export function finishItems(store, change) {
	const { leaving = [] } = change;
	if (leaving.length) store.handOver(itemsOf(change), leaving);
	else for (const item of itemsOf(change)) store.finish(item);
}

// Copies a skill to its place and records each item of it.
export function writeSkill({ ctx, store, backup }, change) {
	const { from, place, recorded } = change.at;
	const { value, guarded } = change.item;
	const isHandOver = change.op === "hand";
	// Asked again of the copy, but here nothing is on record or in the backup yet.
	checkSource(ctx, from, value);
	const kept = backupSkill(ctx, backup, from, place, { recorded, value });
	const backupPath = kept && homeRelative(ctx, kept);
	let prior = { present: false };
	if (change.seen.link !== undefined) prior = change.seen;
	else if (backupPath) prior = { present: true, backup: backupPath };

	// Until the new copy is there, each item on record stays with the part that it has, whose removal can be
	// what a run that was cut off is repeated for.
	const staying = (isHandOver ? change.holding : change.leaving).map((item) => {
		const { kind, target, location, part, source } = findItem(store, item);
		return { kind, target, location, part, source, value, guarded };
	});
	const isHeld = isHandOver && staying.length > 0;
	for (const item of [...(isHeld ? [] : itemsOf(change)), ...staying]) {
		const found = findItem(store, item);
		const earlier = found?.prior ?? item.prior;
		// A folder that was already there was never copied, and is about to be replaced.
		const lacksCopy = earlier?.present && !earlier.backup && !earlier.link;
		const next = lacksCopy ? prior : (earlier ?? prior);
		if (found && lacksCopy) found.prior = next;
		store.begin({ ...item, prior: next, before: change.seen });
	}
	noteNewFolder({ ctx, store }, dirname(place));
	installSkill(ctx, backup, from, place, { recorded, value });
	if (isHandOver) store.handOver(itemsOf(change), change.leaving);
	else finishItems(store, change);
}

// A Codex entry is read with its text, whose final newline another change to the file can take. Of the
// comments in it only those inside a value could be lost.
const sameState = (change, a, b) =>
	change.item?.kind === "mcp" && a.present && b.present
		? sameEntry(a.value, b.value) &&
			isDeepStrictEqual(innerComments(change, a), innerComments(change, b))
		: isDeepStrictEqual(a, b);

// Only a removal has them, because only a removal could take the user's tables with it.
const sameBeside = (ctx, { item, beside }) =>
	!beside ||
	isDeepStrictEqual(tablesBeside(ctx, item.target, item.location), beside);

// The paths of the agents can come to lead to other files while the preview waits.
function samePlace({ ctx, store }, change) {
	if (!isBlock(change.item)) return true;
	const pairs = heldBack(ctx, store);
	return itemsOf(change).every(
		(item) =>
			placeOf(ctx, item) === change.at.real && !isHeld(pairs, item.target),
	);
}

export function checkUnchanged(run, planned) {
	const { ctx, plan } = run;
	if (
		samePlace(run, planned) &&
		sameState(planned, readState(ctx, planned), planned.seen) &&
		sameBeside(ctx, planned)
	) {
		return;
	}
	const command = planned.removal ? plan.removal.command : "./install.sh";
	throw new PlanError(
		`changed after the preview, so it was left as it is; run ${command} again`,
	);
}
