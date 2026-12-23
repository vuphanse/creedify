// Finds out how far a run that was cut off got, from what the machine holds now.
import { holder, readState } from "./plan-item.mjs";
import { changeFor, isAt } from "./plan-removal.mjs";

// Works on the record in memory, so that it is saved with the next changes. An item that fits
// neither case stays as it is, for the plan to compare both of its values.
export function settleInterrupted(ctx, store) {
	const gone = new Set();
	for (const item of store.data.items) {
		if (item?.status === "done") continue;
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
		if (item.status === "removing" && isAt(ctx, change, item.prior)) {
			gone.add(item);
		} else if (seen.present && holder(ctx, change)(item.value)) {
			item.status = "done";
			delete item.before;
		}
	}
	store.data.items = store.data.items.filter((item) => !gone.has(item));
}
