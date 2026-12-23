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
	findItem,
	holder,
	PlanError,
	propose,
	readState,
	reasonOf,
	skip,
} from "./plan-item.mjs";
import { readSource } from "./skills.mjs";
import { TARGETS } from "./targets.mjs";

// Two agents' folders can be one, by a link.
const realPlace = (ctx, place) =>
	join(guardPath(ctx, dirname(place)), basename(place));

// Where each skill of the chosen parts goes, and which part supplies it: a later one wins.
export function skillSources(world, parts, targets) {
	const { ctx, corpus } = world;
	const places = new Map();
	const failures = new Map();
	for (const part of parts) {
		try {
			const own = new Map();
			for (const skill of part.skills) {
				const base = skill.from === "corpus" ? corpus.dir : join(part.dir);
				const from = join(base, "skills", skill.name);
				for (const target of skill.targets) {
					if (!targets.includes(target) || !part.targets.includes(target)) {
						continue;
					}
					const { skillsDir } = TARGETS.find((t) => t.id === target);
					const place = join(ctx.expand(skillsDir), skill.name);
					const key = realPlace(ctx, place);
					const found = own.get(key) ?? {
						part,
						name: skill.name,
						source: skill.from,
						from,
						places: [],
					};
					found.places.push({ target, place });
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
const rank = (world, id) => {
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
