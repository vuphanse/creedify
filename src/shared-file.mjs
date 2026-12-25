// Which files the blocks on record stand in. Agents can share one by a link, and a link can change.
import { existsSync } from "node:fs";
import { guardPath, ProtectedFileError, recordName, shown } from "./files.mjs";
import { endOf, fileOf, placeOf, readState } from "./plan-item.mjs";
import { heldReason } from "./report.mjs";
import { TARGETS } from "./targets.mjs";

export const isBlock = (item) => item?.kind === "block";

// The blocks on record for the file at `place`, for whichever agent.
export const recordedAt = (ctx, { data }, place) =>
	data.items.filter((item) => isBlock(item) && fileOf(ctx, item) === place);

// Those that went off the record and stayed in that file.
export const leftAt = (ctx, { data }, place) =>
	data.left.filter((item) => fileOf(ctx, item) === place);

// The file that an agent reads, or null for none that creedify may open.
const placeFor = (ctx, { instructions }) =>
	endOf(ctx, ctx.expand(instructions));

const stateAt = (ctx, place) =>
	readState(ctx, { item: { kind: "block" }, at: { file: place } });

// A file that cannot be read can have a block in it, but a protected one has none of creedify's. Where a
// link has taken the place of the file, that one is gone.
export function mayHold(ctx, place) {
	try {
		return guardPath(ctx, place) === place && stateAt(ctx, place).present;
	} catch (error) {
		return !(error instanceof ProtectedFileError);
	}
}

// Whether the agent of this block reads another file by now than the one that creedify last wrote it to.
export const hasMoved = (ctx, item) =>
	isBlock(item) && placeOf(ctx, item) !== fileOf(ctx, item);

// Such blocks by the two files, of which `now` is null where creedify does not follow the path.
function changedPaths(ctx, items) {
	const pairs = new Map();
	for (const item of items.filter((each) => hasMoved(ctx, each))) {
		const [was, now] = [fileOf(ctx, item), placeOf(ctx, item)];
		const id = JSON.stringify([was, now]);
		if (!pairs.has(id)) pairs.set(id, { id, was, now, items: [] });
		pairs.get(id).items.push(item);
	}
	return [...pairs.values()];
}

// The pairs of files that creedify leaves alone, because what it knows of the one says nothing of the
// other. `agents` are those whose path changed, and those of `targets` or with a block on record that
// read one of the two. A block of `left`, which stayed when its part went, holds back its own agent only,
// while it is still there and no other one has it or gets it now.
export function heldBack(ctx, { data }, { left = [], targets = [] } = {}) {
	const pairs = changedPaths(ctx, data.items);
	const files = pairs.flatMap(({ was, now }) => [was, now]);
	const onRecord = data.items.filter(isBlock).map(({ target }) => target);
	const readers = TARGETS.filter(({ id }) =>
		[...onRecord, ...targets].includes(id),
	).map((target) => ({ id: target.id, place: placeFor(ctx, target) }));
	const readersOf = (...places) =>
		readers
			.filter(({ place }) => place !== null && places.includes(place))
			.map(({ id }) => id);
	const ownOf = ({ items }) => items.map(({ target }) => target);
	const isTaken = (place) =>
		recordedAt(ctx, { data }, place).length > 0 ||
		(!files.includes(place) && readersOf(place).length > 0);
	return [
		...pairs.map((pair) => ({
			...pair,
			agents: [...ownOf(pair), ...readersOf(pair.was, pair.now)],
		})),
		...changedPaths(ctx, left)
			.filter(({ was }) => !isTaken(was) && mayHold(ctx, was))
			.map((pair) => ({ ...pair, agents: ownOf(pair), isLeft: true })),
	];
}

export const isHeld = (pairs, agent) =>
	pairs.some(({ agents }) => agents.includes(agent));

// The line about one pair. `isGone` says that this run takes its blocks off the record.
export function heldEntry(ctx, pair, isGone = false) {
	const { id, was, now, items, agents, isLeft } = pair;
	const [{ part }] = items;
	const isOwn = (target) => items.some((item) => item.target === target.id);
	const readers = TARGETS.filter((target) => agents.includes(target.id));
	const labels = (targets) => targets.map(({ label }) => label);
	const path = items.map(({ location }) => `~/${location}`).join(" and ");
	const why = heldReason({
		path,
		was: shown(ctx, was),
		now: now && shown(ctx, now),
		isThere: now !== null && existsSync(now),
		holds: [was, now]
			.filter((place) => place !== null && mayHold(ctx, place))
			.map((place) => shown(ctx, place)),
		own: labels(readers.filter(isOwn)),
		others: labels(readers.filter((target) => !isOwn(target))),
		...{ part, isLeft, isGone },
	});
	return { part, what: `${path}: the rules block`, why, pair: id };
}

// The blocks that the agents' files hold now, each with its file and its hash.
export function blocksNow(ctx) {
	const places = TARGETS.map((target) => placeFor(ctx, target));
	return [...new Set(places)]
		.filter((place) => place !== null)
		.map((place) => ({ place, value: heldIn(ctx, place) }))
		.filter(({ value }) => value !== undefined);
}

// The hash of the block in the file, or undefined when it has none that can be read.
function heldIn(ctx, place) {
	try {
		return stateAt(ctx, place).value;
	} catch {
		// What is wrong with the file is said where it is to be changed.
		return undefined;
	}
}

// Whether the block with this hash stood there before creedify wrote its first one.
export const isFromBefore = ({ data: { blocksBefore } }, value) =>
	blocksBefore === null || blocksBefore.includes(value);

// The files with a block that creedify cannot account for, by their names on record, but none of `pairs`.
export function unknownFiles(ctx, store, pairs = []) {
	const isKnown = (place) =>
		recordedAt(ctx, store, place).length ||
		leftAt(ctx, store, place).length ||
		pairs.some(({ now }) => now === place);
	return blocksNow(ctx)
		.filter(({ value }) => !isFromBefore(store, value))
		.filter(({ place }) => !isKnown(place))
		.map(({ place }) => recordName(ctx, place));
}

// Whether the block with this hash is one that creedify wrote, in whatever file. That says nothing of
// the line breaks above it, which can be the user's.
export const isOwnText = ({ data }, value) =>
	[...data.items, ...data.left]
		.filter(isBlock)
		.some((item) => item.value === value);

// Whether an answer "keep yours" is on record about the block of the file at `place`, whatever the
// block held then and whichever agent it was for. Also one for an agent that reads this file now and had
// another then, or about a file that is a link to this one now, because this can be a copy of that.
export const isRefused = (ctx, { data }, place) =>
	data.kept
		.filter(isBlock)
		.some((answer) =>
			[placeOf(ctx, answer), endOf(ctx, fileOf(ctx, answer))].includes(place),
		);

// Puts on record which file a block stands in, or an answer is about, when the agent's own path leads
// there by a link.
export function noteFile(ctx, item) {
	const place = placeOf(ctx, item);
	if (place === null) return;
	delete item.file;
	if (fileOf(ctx, item) !== place) item.file = recordName(ctx, place);
}
