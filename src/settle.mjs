// Finds out how far a run that was cut off got, from what the machine holds now.
import { forgetContainers } from "./containers.mjs";
import { isUnrecorded } from "./mcp.mjs";
import { holder, readState } from "./plan-item.mjs";
import { changeFor, isAt } from "./plan-removal.mjs";
import { settleItem } from "./record.mjs";
import { hasMoved } from "./shared-file.mjs";

// Works on the record in memory, so that it is saved with the next changes. An item that fits
// neither case stays as it is, for the plan to compare both of its values.
export function settleInterrupted(ctx, store) {
	const gone = new Set();
	for (const item of store.data.items) {
		// What an agent reads now says nothing of a change to the file that it read then.
		if (item?.status === "done" || hasMoved(ctx, item)) continue;
		let change;
		let seen;
		try {
			change = changeFor(ctx, item);
			seen = readState(ctx, change);
		} catch {
			// The plan meets what is wrong here too, and says it.
			continue;
		}
		change.seen = seen;
		// A Claude Code entry that only `before` holds is kept until a run can save it.
		const holdsEntry =
			item.kind === "mcp" &&
			item.target === "claude" &&
			item.before?.present &&
			isUnrecorded(item, item.before.value);
		if (item.status === "removing" && isAt(ctx, change, item.prior)) {
			if (holdsEntry) continue;
			gone.add(item);
			forgetContainers(ctx, store, change);
		} else if (seen.present && holder(ctx, change)(item.value)) {
			settleItem(store, item, { keepBefore: holdsEntry });
		}
	}
	store.data.items = store.data.items.filter((item) => !gone.has(item));
}
