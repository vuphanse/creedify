// Which skills go where, and which part supplies each. Writes nothing.
import { statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { declares } from "./declared.mjs";
import {
	guardPath,
	homeRelative,
	ProtectedFileError,
	refuseCredentials,
} from "./files.mjs";
import {
	decide,
	emptyOut,
	findItem,
	holder,
	itemOfFolder,
	lastOf,
	PlanError,
	propose,
	readState,
	reasonOf,
	sameItem,
	skip,
} from "./plan-item.mjs";
import { laterReason, whatOf } from "./report.mjs";
import { readSource } from "./skills.mjs";
import { TARGETS } from "./targets.mjs";

// Two agents' folders can be one, by a link.
export const realPlace = (ctx, place) =>
	join(guardPath(ctx, dirname(place)), basename(place));

// The agents that have the skill folder at `path` in their own skills folder, each with its path to it.
export function agentsAt(ctx, path) {
	const placeOf = (place) => {
		try {
			return realPlace(ctx, place);
		} catch {
			// What creedify may not follow is shared with nobody.
			return place;
		}
	};
	const key = placeOf(path);
	return TARGETS.map(({ id, skillsDir }) => ({
		target: id,
		place: join(ctx.expand(skillsDir), basename(path)),
	})).filter(({ place }) => placeOf(place) === key);
}

// What a part supplies: what its CLI wrote, one folder per target, then what it declares.
function skillsOf(world, part) {
	const staged = world.bundles.get(part.id)?.skills ?? [];
	const bundled = [...staged].flatMap(([target, skills]) =>
		[...skills].map(([name, from]) => ({
			name,
			source: "bundle",
			targets: [target],
			from,
		})),
	);
	const declared = part.skills.map(({ name, from, targets }) => {
		const base = from === "corpus" ? world.corpus.dir : part.dir;
		return { name, source: from, targets, from: join(base, "skills", name) };
	});
	return [...bundled, ...declared];
}

// Also asked of a part that has failed, which may be in no state to say.
export function skillNames(world, part) {
	try {
		return new Set(skillsOf(world, part).map((skill) => skill.name));
	} catch {
		return new Set();
	}
}

// Where each skill of these parts goes, and which part supplies it: a later one in the list wins.
export function skillSources(world, parts, targets) {
	const { ctx } = world;
	const places = new Map();
	const failures = new Map();
	const listed = [...parts].sort(
		(a, b) => rank(world, a.id) - rank(world, b.id),
	);
	for (const part of listed) {
		try {
			const own = new Map();
			for (const { name, source, from, targets: of } of skillsOf(world, part)) {
				for (const target of of) {
					if (!targets.includes(target) || !part.targets.includes(target)) {
						continue;
					}
					const { skillsDir } = TARGETS.find((t) => t.id === target);
					const place = join(ctx.expand(skillsDir), name);
					const key = realPlace(ctx, place);
					const found = own.get(key) ?? {
						part,
						name,
						source,
						from,
						places: [],
					};
					if (!found.places.some((known) => known.target === target)) {
						found.places.push({ target, place });
					}
					own.set(key, found);
				}
			}
			for (const [key, found] of own) places.set(key, found);
		} catch (error) {
			failures.set(part.id, reasonOf(error));
		}
	}
	return { places, failures };
}

function recordedSkills(world, key) {
	const { ctx, store } = world;
	return store.data.items.filter((item) => {
		if (item.kind !== "skill") return false;
		try {
			return realPlace(ctx, join(ctx.home, item.location)) === key;
		} catch {
			return false;
		}
	});
}

// Parts that are not loaded, such as an extra one left off this run, count as last.
export const rank = (world, id) => {
	const at = world.parts.findIndex((part) => part.id === id);
	return at === -1 ? Infinity : at;
};

// The agents that have a skill at `key` from the part that supplies it: those of the run, and of those that it
// leaves out the ones that the part is on. One that only shares the folder is none of them.
export function receivers(world, key, { part, source, places }) {
	const { ctx, store, bundles } = world;
	const staged = bundles.get(part.id)?.skills;
	// By the record of the part and not by its items, of which an earlier version gave some to such an agent.
	const agents = store.data.parts[part.id]?.targets ?? [];
	const others = agentsAt(ctx, key).filter(({ target, place }) => {
		if (places.some((known) => known.target === target)) return false;
		const location = homeRelative(ctx, place);
		const item = { kind: "skill", target, location, source };
		return (
			findItem(store, item)?.part === part.id ||
			(agents.includes(target) && declares(ctx, part, item, staged))
		);
	});
	return [...places, ...others];
}

export function proposeSkill(world, out, key, supply) {
	const { part, name, source, from, places } = supply;
	const { ctx, store } = world;
	if (world.handled?.has(key)) return;
	const recorded = recordedSkills(world, key);
	if (recorded.some((item) => rank(world, item.part) > rank(world, part.id))) {
		return;
	}
	// A change that was cut off comes first: its item alone says what the folder can hold because of it.
	const cutOff = recorded.filter((item) => item.status === "pending");
	const primary = itemOfFolder(ctx, cutOff.length ? cutOff : recorded);
	if (!statSync(from, { throwIfNoEntry: false })?.isDirectory()) {
		throw new PlanError(`there is no skill ${name} to copy`);
	}
	const { hash, guarded } = readSource(ctx, from);
	const itemFor = (target, location) => ({
		kind: "skill",
		target,
		location,
		part: part.id,
		source,
		value: hash,
		guarded,
	});
	const items = receivers(world, key, supply).map(({ target, place }) =>
		itemFor(target, homeRelative(ctx, place)),
	);
	const leaving = recorded.filter(
		(old) => !items.some((item) => sameItem(item, old)),
	);

	const [{ place }] = places;
	const change = {
		part: part.id,
		target: items[0].target,
		item: items[0],
		also: items.slice(1),
		leaving,
		where: ctx.tilde(place),
		at: {
			place,
			from,
			recorded: primary && { guarded: primary.guarded },
		},
	};
	change.seen = readState(ctx, change);
	let action = decide(change, primary, holder(ctx, change));
	const isRecorded = items.every((item) => {
		const own = findItem(store, item);
		return own?.part === item.part && own.value === item.value;
	});
	if (action === "none" && (!isRecorded || leaving.length)) action = "adopt";

	for (const item of items) {
		const own = findItem(store, item);
		item.origin = action === "adopt" ? "already-there" : "added";
		// The other agent's record of this folder says what was there before creedify, and what creedify has
		// there until this change is made.
		if (!own && primary) {
			item.origin = primary.origin;
			item.prior = primary.prior;
			const last = lastOf(primary);
			if (last !== undefined) item.last = last;
		}
	}

	const replaces = action === "update" || action === "differs";
	if (replaces && change.seen.link === undefined) {
		const ships = new Set([...guarded, ...(primary?.guarded ?? [])]);
		try {
			refuseCredentials(ctx, place, (path) => ships.has(path));
		} catch (error) {
			if (!(error instanceof ProtectedFileError)) throw error;
			skip(
				out,
				change,
				`${error.message}; move that file or the folder away by hand to get creedify's copy`,
			);
			return;
		}
	}
	propose(world, out, change, primary, action);
}

// The skills of a part whose CLI was installed by this run. They were not in the preview and
// nobody is asked any more, so what would be a question is left alone.
export function planBundle(ctx, store, sources, id, staged) {
	const { parts, corpus, targets } = sources;
	const bundles = new Map([...sources.bundles, [id, { skills: staged }]]);
	const world = { ctx, store, parts, corpus, bundles };
	const part = parts.find((other) => other.id === id);
	// A later part of this run still wins over it.
	const others = parts.filter(
		(other) =>
			sources.inRun.includes(other.id) &&
			rank(world, other.id) > rank(world, id),
	);
	const { places, failures } = skillSources(world, [part, ...others], targets);
	if (failures.has(id)) throw new PlanError(failures.get(id));

	const out = emptyOut();
	const supplied = [];
	for (const [key, source] of places) {
		if (source.part !== part || source.source !== "bundle") continue;
		proposeSkill(world, out, key, source);
		supplied.push(key);
	}
	const unasked = out.questions.map(({ change }) => ({
		part: id,
		what: whatOf(change),
		why: laterReason,
	}));
	return {
		changes: out.changes,
		skipped: [...out.skipped, ...unasked],
		supplied,
	};
}
