// What a run records as chosen, so that what it cannot finish is ticked again, and what it takes
// off that.
import { installedAgents } from "./record.mjs";
import { detectTargets, TARGETS } from "./targets.mjs";

// `refused` are the parts whose CLI the user declined with an answer of their own, and `dropped`
// the parts that are removed.
export function choiceOf(command, ctx, store, parts, selection, refused) {
	const { targets, install } = selection;
	const add = {};
	const drop = {};
	const takeOff = (id, from) => {
		if (from === null || drop[id] === null) drop[id] = null;
		else drop[id] = [...new Set([...(drop[id] ?? []), ...from])];
	};
	for (const part of parts) {
		if (!install.includes(part.id) || refused.has(part.id)) continue;
		const own = targets.filter((id) => part.targets.includes(id));
		if (own.length) add[part.id] = own;
		// Agents that the definition has dropped since.
		const gone = TARGETS.map((t) => t.id).filter(
			(id) => !part.targets.includes(id),
		);
		takeOff(part.id, gone);
	}
	// Only a list that was shown says what the user no longer wants.
	const listed = !command.yes;
	const unpicked =
		listed && !command.targets
			? detectTargets(ctx)
					.map(({ id }) => id)
					.filter((id) => !targets.includes(id))
			: [];
	for (const id of Object.keys(store.data.chosen)) {
		if (listed && !command.parts && !install.includes(id)) takeOff(id, null);
		else takeOff(id, unpicked);
	}
	for (const id of [...refused, ...selection.remove.parts]) takeOff(id, null);
	return { add, drop, refused: [...refused] };
}

// Whether the record must be written for the choice alone, in a run with nothing else to do.
// `planned` are the parts in the plan, which being done records them.
export function choiceToRecord(store, { add, drop, refused }, planned) {
	const { chosen, knownParts } = store.data;
	const forgets = Object.entries(drop).some(([id, targets]) =>
		chosen[id]?.some((target) => !targets || targets.includes(target)),
	);
	// A new part is ticked again anyway, so only a refusal of one has to be written.
	const declines = refused.some(
		(id) => store.exists && !knownParts.includes(id),
	);
	const remembers = Object.entries(add).some(
		([id, targets]) =>
			store.exists &&
			knownParts.includes(id) &&
			!planned.includes(id) &&
			targets.some(
				(target) =>
					!chosen[id]?.includes(target) &&
					!installedAgents(store.data, id).includes(target),
			),
	);
	return forgets || declines || remembers;
}
