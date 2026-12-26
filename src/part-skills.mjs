// The skills that the record names for a part, each with its agents. `corpusSkills` are those from the
// corpus, `ownSkills` those from the part's CLI or its own folder, which only a part with such has. While a
// later part has the item for a skill, nothing else tells that it is this part's too.
import { TARGETS } from "./targets.mjs";

// Those that can be read, because a record can be damaged.
const listed = (skills) =>
	(Array.isArray(skills) ? skills : []).filter(
		(skill) => typeof skill?.name === "string" && Array.isArray(skill.targets),
	);
const lists = (skills, name, target) =>
	listed(skills).some(
		(skill) => skill.name === name && skill.targets.includes(target),
	);

export const hasFromCorpus = (record, name, target) =>
	lists(record?.corpusSkills, name, target);

export const hasOnRecord = (record, name, target) =>
	hasFromCorpus(record, name, target) || lists(record?.ownSkills, name, target);

export const namesOnRecord = (record, target) => [
	...new Set(
		[...listed(record?.corpusSkills), ...listed(record?.ownSkills)]
			.filter((skill) => skill.targets.includes(target))
			.map(({ name }) => name),
	),
];

// The skills `now` with those that the record from `before` has for the agents `left` out of the run.
function withLeft(now, before, left) {
	if (!before || !left.length) return now;
	const names = new Set([...now, ...listed(before)].map(({ name }) => name));
	return [...names]
		.map((name) => ({
			name,
			targets: TARGETS.map((t) => t.id).filter((id) =>
				lists(left.includes(id) ? before : now, name, id),
			),
		}))
		.filter(({ targets }) => targets.length);
}

const declaredFrom = (part, isWanted) =>
	part.skills
		.filter(({ from }) => isWanted(from))
		.map(({ name, targets }) => ({ name, targets }));

export const corpusSkillsOf = (part, before, left) =>
	withLeft(
		declaredFrom(part, (from) => from === "corpus"),
		before,
		left,
	);

function bundledIn(staged) {
	const names = new Set([...staged.values()].flatMap((s) => [...s.keys()]));
	return [...names].map((name) => ({
		name,
		targets: [...staged.keys()].filter((id) => staged.get(id).has(name)),
	}));
}

// `staged` is what the CLI of the part wrote in this run, by agent. As long as it has not been run, what the
// record says of it holds. Undefined for a part that has no such skills.
export function ownSkillsOf(part, staged, before, left) {
	const declared = declaredFrom(part, (from) => from !== "corpus");
	let bundled = staged ? bundledIn(staged) : [];
	if (part.skillCommand && !staged) bundled = listed(before);
	const isDeclared = ({ name }) =>
		declared.some((skill) => skill.name === name);
	const now = [...declared, ...bundled.filter((skill) => !isDeclared(skill))];
	const skills = withLeft(now, before, left);
	return skills.length ? skills : undefined;
}

// The record of a part as a run begins that takes it off the agents `leaving`, given the one from before the
// run. Its skills there stay named until it is gone, or a repeat of the run would hand none of them on.
export function keepSkills(record, before, leaving) {
	const kept = (field) => withLeft(record[field] ?? [], before[field], leaving);
	const next = { ...record, corpusSkills: kept("corpusSkills") };
	const ownSkills = kept("ownSkills");
	return ownSkills.length ? { ...next, ownSkills } : next;
}

// What a later run compares, in an order that says nothing: of an agent that the part is not on, nothing
// reads them.
export const skillsInUse = (skills, targets) =>
	listed(skills)
		.flatMap((skill) =>
			skill.targets
				.filter((id) => targets.includes(id))
				.map((id) => `${id} ${skill.name}`),
		)
		.sort();
