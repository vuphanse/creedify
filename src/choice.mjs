// What a run records as chosen, so that what it cannot finish is ticked again, and what it takes
// off that.
import { installedAgents } from "./record.mjs";
import { detectTargets, TARGETS } from "./targets.mjs";

// `refused` are the parts whose CLI the user declined with an answer of their own.
export function choiceOf(command, ctx, store, parts, selection, refused) {
	const { targets, install, remove } = selection;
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
	// Only a list that was shown says what the user no longer wants, and only of the parts it was
	// about: those on it, or the ones that --parts names. An extra part whose folder was not
	// named is on none.
	const listed = command.yes ? [] : parts.map(({ id }) => id);
	const about = listed.filter((id) => command.parts?.includes(id) ?? true);
	const unpicked = command.targets
		? []
		: detectTargets(ctx)
				.map(({ id }) => id)
				.filter((id) => !targets.includes(id));
	// With --targets, a part is unticked for the named agents alone.
	const unticked = command.targets ?? null;
	for (const id of about) {
		takeOff(id, install.includes(id) ? unpicked : unticked);
	}
	for (const id of remove.parts) takeOff(id, unticked);
	for (const id of refused) takeOff(id, null);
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
