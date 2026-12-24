// The rules that a part has on each agent, which are those that the last run covering the agent gave
// it. A part's record holds the newest ones as `rules`, and in `earlierRules` those of the agents
// that a run left out since.
import { isDeepStrictEqual } from "node:util";

const rulesOn = ({ rules, earlierRules }, agent) =>
	earlierRules?.[agent] ?? rules;

// What a part gives to a block that these agents read. Where they have different rules of it, the
// newest count.
export function rulesFor(record, agents) {
	const lists = (record?.targets ?? [])
		.filter((agent) => agents.includes(agent))
		.map((agent) => rulesOn(record, agent));
	return lists.find((rules) => rules === record.rules) ?? lists[0] ?? [];
}

export const hasRules = (record) =>
	[record?.rules, ...Object.values(record?.earlierRules ?? {})].some(
		(rules) => rules?.length,
	);

// The record with these rules by agent, less those that say nothing: of an agent that the part is
// not on, or the same as the newest.
export function withEarlierRules(record, earlier = {}) {
	const next = { ...record };
	delete next.earlierRules;
	const told = Object.entries(earlier).filter(
		([agent, rules]) =>
			record.targets.includes(agent) && !isDeepStrictEqual(rules, record.rules),
	);
	if (told.length) next.earlierRules = Object.fromEntries(told);
	return next;
}

// The record after a run that left out the agents `left`, given the one from before it.
export const keepRules = (record, before, left) =>
	withEarlierRules(
		record,
		Object.fromEntries(
			left
				.filter((agent) => before?.targets.includes(agent))
				.map((agent) => [agent, rulesOn(before, agent)]),
		),
	);

// The record once `others` have the newest rules too, because they read the block that the run
// writes for `agents`. That holds only for a part that is on one of those.
export function shareRules(record, agents, others) {
	if (!agents.some((agent) => record.targets.includes(agent))) return record;
	const earlier = Object.entries(record.earlierRules ?? {});
	return withEarlierRules(
		record,
		Object.fromEntries(earlier.filter(([agent]) => !others.includes(agent))),
	);
}
