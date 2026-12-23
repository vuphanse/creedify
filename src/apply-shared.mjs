// What making a change and undoing one both need.
import { setImmediate as turn } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { sameEntry } from "./mcp.mjs";
import { PlanError, readState } from "./plan.mjs";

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

export const itemsOf = ({ item, also = [] }) => [item, ...also];

// A Codex entry is read with its text, whose final newline another change to the file can take.
const sameState = ({ item }, a, b) =>
	item?.kind === "mcp" && a.present && b.present
		? sameEntry(a.value, b.value)
		: isDeepStrictEqual(a, b);

export function checkUnchanged({ ctx, plan }, planned) {
	if (sameState(planned, readState(ctx, planned), planned.seen)) return;
	const command = planned.removal ? plan.removal.command : "./install.sh";
	throw new PlanError(
		`changed after the preview, so it was left as it is; run ${command} again`,
	);
}
