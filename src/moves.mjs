// Items, and answers about them, whose part lets go of them while another part declares the
// same: they change owner where they are, instead of being removed and added again.
import { declares } from "./declared.mjs";
import { installedAgents } from "./record.mjs";

const covers = (drop, id, target) =>
	id in drop && (drop[id]?.includes(target) ?? true);

// `speaking` are the chosen parts whose definitions say what they declare in this run, and
// `drop` what is removed of each part.
export function movedEntries(ctx, store, parts, plan) {
	const { chosen, speaking, targets, drop } = plan;
	const lets = (entry) => {
		if (covers(drop, entry.part, entry.target)) return true;
		const own = speaking.find((part) => part.id === entry.part);
		return (
			Boolean(own) &&
			targets.includes(entry.target) &&
			!declares(ctx, own, entry)
		);
	};
	// The chosen parts first, then those that are installed and stay.
	const takers = [
		...chosen.filter((part) => !speaking.includes(part)),
		...speaking,
		...parts.filter((part) => !chosen.includes(part)),
	];
	const takes = (part, entry) => {
		const onTarget = chosen.includes(part)
			? targets.includes(entry.target)
			: installedAgents(store.data, part.id).includes(entry.target) &&
				!covers(drop, part.id, entry.target);
		if (!onTarget || part.id === entry.part) return false;
		// A skill that a part can supply now is copied from it instead.
		if (entry.kind === "skill" && speaking.includes(part)) return false;
		return declares(ctx, part, entry);
	};

	const moved = new Map();
	for (const entry of [...store.data.items, ...store.data.kept]) {
		if (!entry?.part || entry.kind === "import" || !lets(entry)) continue;
		const taker = takers.find((part) => takes(part, entry));
		if (!taker) continue;
		const { kind, target, location } = entry;
		moved.set(entry, { kind, target, location, part: taker.id });
	}
	return moved;
}
