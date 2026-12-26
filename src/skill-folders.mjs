// Which skills folder each skill on record stands for. What was there before creedify belongs to the folder
// that it was found in, and an agent's path can lead to another one later.
import { lstatSync, statSync } from "node:fs";
import { basename, dirname, join, normalize, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { recordName } from "./files.mjs";
import { isOwn, lastOf, sameItem } from "./plan-item.mjs";
import { readSkill } from "./skills.mjs";
import { TARGETS } from "./targets.mjs";

// A record that is damaged can name any path, and not say what was there before. What is wrong with an item is
// for the plan to say.
const isSkill = (item) =>
	item?.kind === "skill" &&
	typeof item.prior?.present === "boolean" &&
	typeof item.location === "string" &&
	normalize(item.location) === item.location &&
	TARGETS.some(
		({ id, skillsDir }) =>
			id === item.target && skillsDir === `~/${dirname(item.location)}`,
	);
const nameOf = ({ location }) => basename(location);

// The skill items that stand for another folder than the one that their agent reads by now.
export const strayed = ({ elsewhere }) =>
	Array.isArray(elsewhere) ? elsewhere.filter(isSkill) : [];

export function keepStrayed(data, items) {
	if (items.length) data.elsewhere = items;
	else delete data.elsewhere;
}

// A skills folder by its real path and by what stays the same when it is moved. An inode can be given out
// again, so it counts only with the time at which it was made, which not every file system knows.
export function folderAt(ctx, folder) {
	const path = recordName(ctx, folder);
	const stat = statSync(resolve(ctx.home, path), {
		bigint: true,
		throwIfNoEntry: false,
	});
	const isKnown = stat?.isDirectory() && stat.birthtimeNs > 0n;
	return isKnown ? { path, id: `${stat.ino}:${stat.birthtimeNs}` } : { path };
}

// The folder that the agent of an item reads now, or null for one that creedify does not follow.
export function folderNow(ctx, { location }) {
	try {
		return folderAt(ctx, dirname(join(ctx.home, location)));
	} catch {
		// The plan meets what is wrong with the path too, and says it.
		return null;
	}
}

// The folder that an item stands for. One of a record from before folders were noted can only be taken to
// stand for the path of its agent, while that is a folder itself.
function folderOf(ctx, item) {
	if (typeof item.folder?.path === "string") return item.folder;
	const path = dirname(item.location);
	return folderNow(ctx, item)?.path === path ? { path } : null;
}

const hasId = (folder, now) => folder?.id !== undefined && folder.id === now.id;
const isAtPath = (folder, now) => folder?.path === now.path;

// Whether there is still a folder at the path of this one, also one that was put there from a backup.
function isInPlace(ctx, { folder }) {
	if (typeof folder?.path !== "string") return false;
	const path = resolve(ctx.home, folder.path);
	try {
		return (
			isAtPath(folder, folderAt(ctx, path)) && statSync(path).isDirectory()
		);
	} catch {
		return false;
	}
}

const foldersRead = (ctx) =>
	TARGETS.flatMap(({ skillsDir }) => {
		const location = `${skillsDir.slice("~/".length)}/any`;
		return folderNow(ctx, { location }) ?? [];
	});

// Whether an agent reads this folder by now at another path than that of `now`. What is at its old path is
// another one then, whatever that path says.
const isReadElsewhere = (ctx, folder, now) =>
	foldersRead(ctx).some(
		(other) => !isAtPath(other, now) && hasId(folder, other),
	);

// The copy that stays in the folder that an item kept aside stands for: its path, and whether an agent reads it,
// which is one that has no item for the skill. Null where there is none, or where it cannot be told.
export function copyLeft(ctx, { data }, item) {
	const read = foldersRead(ctx);
	const now = read.find((other) => hasId(item.folder, other));
	if (now) {
		const place = resolve(ctx.home, now.path, nameOf(item));
		const hasItem = data.items.some(
			(other) =>
				isSkill(other) &&
				nameOf(other) === nameOf(item) &&
				isAtPath(folderNow(ctx, other), now),
		);
		const isOurs = !hasItem && ownerOf(ctx, place, [item]);
		return isOurs ? { place, isRead: true } : null;
	}
	if (!isInPlace(ctx, item)) return null;
	if (read.some((other) => isAtPath(item.folder, other))) return null;
	const place = resolve(ctx.home, item.folder.path, nameOf(item));
	const isThere = lstatSync(place, { throwIfNoEntry: false }) !== undefined;
	return isThere ? { place, isRead: false } : null;
}

// What was there before creedify, to compare: a skill by its hash, and one that cannot be read by itself.
function earlierOf(ctx, item) {
	const { prior, guarded } = item;
	if (!prior.present) return "none";
	if (prior.link !== undefined) return `link ${prior.link}`;
	// Found with the bytes of creedify's copy and never replaced since.
	if (!prior.backup) return lastOf(item) ?? item.value;
	try {
		const kept = join(ctx.home, prior.backup);
		return readSkill(ctx, kept, { recorded: { guarded } }).hash ?? item;
	} catch {
		return item;
	}
}

const saySame = (ctx, [first, ...others]) =>
	others.every(
		(item) =>
			isDeepStrictEqual(item.prior, first.prior) ||
			earlierOf(ctx, item) === earlierOf(ctx, first),
	);

// Of items that say the same, what one says from which the user's skill can be put back.
function historyOf(items) {
	const hasCopy = ({ prior }) => prior.backup ?? prior.link;
	const { prior, origin } = items.find(hasCopy) ?? items[0];
	return { prior, origin };
}

// The one of these items whose copy is at `place`, with the hash of that.
function ownerOf(ctx, place, items) {
	for (const item of items) {
		const { guarded } = item;
		let found;
		try {
			found = readSkill(ctx, place, { recorded: { guarded } });
		} catch {
			return undefined;
		}
		const { hash } = found;
		if (hash && isOwn(item, (value) => value === hash)) {
			return { hash, guarded };
		}
	}
	return undefined;
}

// What is known of a skill at `place`, in the folder `now` that the agents of the items `here` read, from
// `all` items of its name. `history` is what was there before creedify, or null for a folder that creedify
// did not install it in. `known` are the items that stand for this folder, and `isUnclear` says that it can
// be the folder of either of some that say different things.
function tellOf(ctx, { place, now, here, all }) {
	const folders = new Map(all.map((item) => [item, folderOf(ctx, item)]));
	const byId = all.filter((item) => hasId(folders.get(item), now));
	const byPath = all.filter((item) => {
		const folder = folders.get(item);
		return isAtPath(folder, now) && !isReadElsewhere(ctx, folder, now);
	});
	const exact = byId.filter((item) => byPath.includes(item));
	const known = exact.length ? exact : [...byId, ...byPath];
	if (!known.length) {
		const isElsewhere = (item) =>
			isInPlace(ctx, item) || isReadElsewhere(ctx, item.folder, now);
		if (here.every(isElsewhere)) return { history: null };
		const isNoted = here.every(({ folder }) => folder !== undefined);
		if (isNoted && !ownerOf(ctx, place, all)) return { history: null };
	}
	const tellers = known.length ? known : all;
	if (saySame(ctx, tellers)) return { known, history: historyOf(tellers) };
	// No skill of the user's may go into a folder that it did not come from.
	const history = { prior: { present: false }, origin: "added" };
	return { known, history, isUnclear: true };
}

// What the record says of the folder that the agent of this item reads, where the agent has no item for it.
export function toldElsewhere(ctx, { data }, item) {
	const now = folderNow(ctx, item);
	if (!now) return undefined;
	const all = [...data.items, ...strayed(data)].filter(
		(other) => isSkill(other) && nameOf(other) === nameOf(item),
	);
	const place = join(ctx.home, item.location);
	const { known = [], history } = tellOf(ctx, { place, now, here: [], all });
	return known.length ? { ...known[0], ...history } : undefined;
}

// Takes the items back whose agent reads their folder again.
function takeBack(ctx, data) {
	const left = strayed(data).filter((item) => {
		const now = folderNow(ctx, item);
		const isBack =
			now &&
			(hasId(item.folder, now) || isAtPath(item.folder, now)) &&
			!data.items.some((other) => other && sameItem(other, item));
		if (isBack) data.items.push(item);
		return !isBack;
	});
	keepStrayed(data, left);
}

// Works out what is known of each skill in each folder that its agents read now.
function tellAll(ctx, data) {
	const all = [...data.items, ...strayed(data)].filter(isSkill);
	return [...Map.groupBy(all, nameOf).values()].flatMap((named) => {
		const read = named
			.filter((item) => data.items.includes(item))
			.map((item) => ({ item, now: folderNow(ctx, item) }))
			.filter(({ now }) => now);
		return [...Map.groupBy(read, ({ now }) => now.path).values()].map(
			(group) => {
				const [{ now }] = group;
				const here = group.map(({ item }) => item);
				const place = join(ctx.home, here[0].location);
				const told = tellOf(ctx, { place, now, here, all: named });
				const { known, history, isUnclear } = told;
				const isOther = (item) =>
					isUnclear ||
					(known?.length &&
						!known.includes(item) &&
						(!isAtPath(item.folder, now) ||
							isReadElsewhere(ctx, item.folder, now)));
				const moved = history ? here.filter(isOther) : here;
				// Where not every item was written to this very folder, what is there may be the copy of any.
				const isSettled = here.every((item) =>
					isDeepStrictEqual(item.folder, now),
				);
				const owner = isSettled ? null : ownerOf(ctx, place, named);
				return { now, here, history, moved, isSettled, owner };
			},
		);
	});
}

function settleItem(item, { now, history, moved, isSettled, owner }) {
	// What its own folder was known by stays until the skill is written again: the path tells it as well.
	const isNoted = isAtPath(item.folder, now) && item.folder.id !== undefined;
	if (!isNoted || moved.includes(item)) item.folder = now;
	if (isSettled) return;
	Object.assign(item, history);
	if (!owner || isOwn(item, (value) => value === owner.hash)) return;
	item.last = owner.hash;
	const { guarded = [] } = item;
	item.guarded = [...new Set([...guarded, ...(owner.guarded ?? [])])];
}

// Makes every item for a skill say what is known of the folder that its agent reads now. What one says of
// another folder is kept aside, for when that one is read again or to name it. Works on the record in
// memory, so that it is saved with the next changes.
export function settleFolders(ctx, { data }) {
	takeBack(ctx, data);
	const told = tellAll(ctx, data);
	const aside = strayed(data);
	for (const { moved } of told) {
		for (const item of moved) {
			const folder = item.folder ?? { path: dirname(item.location) };
			aside.push({ ...structuredClone(item), folder });
		}
	}
	// Only now, because an item can stand for the folder that another agent reads.
	for (const place of told) {
		if (place.history) for (const item of place.here) settleItem(item, place);
		else data.items = data.items.filter((item) => !place.here.includes(item));
	}
	const isSaid = (item) =>
		data.items.some(
			(other) =>
				isSkill(other) &&
				nameOf(other) === nameOf(item) &&
				(isDeepStrictEqual(other.folder, item.folder) ||
					// The same folder at another path by now, unless it gets nothing back.
					(hasId(other.folder, item.folder) && saySame(ctx, [other, item]))),
		);
	keepStrayed(
		data,
		aside.filter((item) => !isSaid(item)),
	);
}
