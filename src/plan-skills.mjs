// Which skills go where, and which part supplies each. Writes nothing.
import { statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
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
	PlanError,
	propose,
	readState,
	reasonOf,
	skip,
} from "./plan-item.mjs";
import { laterReason, whatOf } from "./report.mjs";
import { readSource } from "./skills.mjs";
import { TARGETS } from "./targets.mjs";

// Two agents' folders can be one, by a link.
export const realPlace = (ctx, place) =>
	join(guardPath(ctx, dirname(place)), basename(place));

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

export function proposeSkill(
	world,
	out,
	key,
	{ part, name, source, from, places },
) {
	const { ctx, store } = world;
	if (world.handled?.has(key)) return;
	const recorded = recordedSkills(world, key);
	const primary =
		recorded.find((item) => places.some((p) => p.target === item.target)) ??
		recorded[0];
	if (primary && rank(world, primary.part) > rank(world, part.id)) return;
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
	const items = places.map(({ target, place }) =>
		itemFor(target, homeRelative(ctx, place)),
	);
	for (const { target, location } of recorded) {
		if (!items.some((item) => item.target === target)) {
			items.push(itemFor(target, location));
		}
	}

	const [{ place }] = places;
	const change = {
		part: part.id,
		target: items[0].target,
		item: items[0],
		also: items.slice(1),
		where: ctx.tilde(place),
		at: {
			place,
			from,
			recorded: primary && { guarded: primary.guarded },
		},
	};
	change.seen = readState(ctx, change);
	let action = decide(change, primary, holder(ctx, change));
	const unrecorded = items.filter((item) => !findItem(store, item));
	if (action === "none" && unrecorded.length) action = "adopt";

	for (const item of items) {
		const own = findItem(store, item);
		item.origin = action === "adopt" ? "already-there" : "added";
		// The other agent's record of this folder says what was there before creedify.
		if (!own && primary) {
			item.origin = primary.origin;
			item.prior = primary.prior;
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
