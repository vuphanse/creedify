// Items, and answers about them, whose part lets go of them while another part declares the
// same: they change owner where they are, instead of being removed and added again.
import { declares, sourceOf } from "./declared.mjs";
import { installedAgents } from "./record.mjs";

const covers = (drop, id, target) =>
	id in drop && (drop[id]?.includes(target) ?? true);

// `speaking` are the chosen parts whose definitions say what they declare in this run, `drop`
// what is removed of each part, and `heir` finds who the record would hand a skill over to.
export function movedEntries(ctx, store, parts, plan) {
	const { chosen, speaking, targets, drop, bundles, heir } = plan;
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
		return declares(ctx, part, entry, bundles.get(part.id)?.skills);
	};
	// Two parts can hold skills of one name that differ. So a skill is copied from the part it
	// goes to whenever that can be done now, and otherwise changes owner only when it is the
	// skill itself that moved there: its own part no longer has it, and the source is the same.
	const keepsCopy = (entry) => {
		if (speaking.some((part) => takes(part, entry))) return false;
		if (heir({ item: entry })?.from) return false;
		const own = parts.find((part) => part.id === entry.part);
		return !own || !declares(ctx, own, entry);
	};

	const moved = new Map();
	for (const entry of [...store.data.items, ...store.data.kept]) {
		if (!entry?.part || entry.kind === "import" || !lets(entry)) continue;
		const isSkill = entry.kind === "skill";
		if (isSkill && !keepsCopy(entry)) continue;
		const taker = takers.find(
			(part) =>
				takes(part, entry) &&
				(!isSkill || sourceOf(part, entry) === entry.source),
		);
		if (!taker) continue;
		const { kind, target, location } = entry;
		moved.set(entry, { kind, target, location, part: taker.id });
	}
	return moved;
}
