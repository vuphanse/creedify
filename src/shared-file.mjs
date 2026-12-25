// Instruction files that agents share by a link, and the recorded blocks that stand in one of them.
import { lstatSync } from "node:fs";
import { join, relative } from "node:path";
import { guardPath, homeRelative } from "./files.mjs";
import { placeOf, readState, sameItem } from "./plan-item.mjs";
import { TARGETS } from "./targets.mjs";

export const isBlock = (item) => item?.kind === "block";

// The recorded blocks that stand in the file at `place`, for whichever agent.
export const recordedAt = (ctx, { data }, place) =>
	data.items.filter((item) => isBlock(item) && placeOf(ctx, item) === place);

// Those that went off the record and stayed in that file.
export const leftAt = (ctx, { data }, place) =>
	place === null
		? []
		: data.left.filter((item) => placeOf(ctx, item) === place);

const isLink = (path) =>
	lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;

// The item whose own path the file at `place` has, or undefined when each of them is a link.
function ownerOf(ctx, items, place) {
	const home = guardPath(ctx, ctx.home);
	return (
		items.find(({ location }) => join(home, location) === place) ??
		// Below a folder that is a link, no path is that of the file.
		items.find(({ location }) => !isLink(join(ctx.home, location)))
	);
}

// The hash of the block in the file, or undefined when it has none that can be read.
function heldIn(ctx, place) {
	try {
		return readState(ctx, { item: { kind: "block" }, at: { file: place } })
			.value;
	} catch {
		// What is wrong with the file is said where it is to be changed.
		return undefined;
	}
}

// The blocks that the agents' files hold now, each with its file and its hash.
export function blocksNow(ctx) {
	const paths = TARGETS.map(({ instructions }) => ctx.expand(instructions));
	const places = paths.map((path) =>
		placeOf(ctx, { location: homeRelative(ctx, path) }),
	);
	return [...new Set(places)]
		.filter((place) => place !== null)
		.map((place) => ({ place, value: heldIn(ctx, place) }))
		.filter(({ value }) => value !== undefined);
}

// Whether the block with this hash stood there before creedify wrote its first one.
export const isFromBefore = ({ data: { blocksBefore } }, value) =>
	blocksBefore === null || blocksBefore.includes(value);

// The files with a block that creedify cannot account for, by their paths below the home folder.
export function unknownFiles(ctx, store) {
	const home = guardPath(ctx, ctx.home);
	const isKnown = (place) =>
		recordedAt(ctx, store, place).length || leftAt(ctx, store, place).length;
	return blocksNow(ctx)
		.filter(({ value }) => !isFromBefore(store, value))
		.filter(({ place }) => !isKnown(place))
		.map(({ place }) => relative(home, place));
}

// Whether a block with this hash is as creedify left the one of `item`. A run that was cut off before
// it wrote has the new value on record already, and what it was free to replace is still there.
export const isAsLeft = ({ value, status, before }, held) =>
	held === value || (status !== "done" && before?.value === held);

// Whether the block with this hash is one that creedify wrote, in whatever file. That says nothing of
// the line breaks above it, which can be the user's.
export const isOwnText = ({ data }, value) =>
	[...data.items, ...data.left]
		.filter(isBlock)
		.some((item) => item.value === value);

// The file that a block stood in, or an answer was about, when that was put on record, by whatever
// link its path leads somewhere now.
const notedPlace = (ctx, { file, location }) =>
	placeOf(ctx, { location: file ?? location });

// Whether an answer "keep yours" is on record about the block of the file at `place`, whatever the
// block held then and whichever agent it was for. The file can have been moved since, with a link to
// it, or the link be gone by which the agent read it.
export const isRefused = (ctx, { data }, place) =>
	data.kept
		.filter(isBlock)
		.some((answer) =>
			[placeOf(ctx, answer), notedPlace(ctx, answer)].includes(place),
		);

// Puts on record which file a block stands in, or an answer is about, when the agent's own path leads
// there by a link, because the block stays there when the link goes.
export function noteFile(ctx, item) {
	const place = placeOf(ctx, item);
	if (place === null) return;
	const home = guardPath(ctx, ctx.home);
	if (place === join(home, item.location)) delete item.file;
	else item.file = relative(home, place);
}

// An answer about a block, given for the agent of `item`, which reads the same file by its own path.
export function answerFor(ctx, answer, { target, location }) {
	const next = { ...answer, target, location };
	if (isBlock(next)) noteFile(ctx, next);
	return next;
}

// What the record says of the block of `item`, said of an agent that reads the file at `place` on a
// path of its own. `value` is the hash of the block that the file holds.
function handOver(ctx, data, item, { place, value }) {
	const readers = TARGETS.map(({ id, instructions }) => ({
		...structuredClone(item),
		target: id,
		location: homeRelative(ctx, ctx.expand(instructions)),
	})).filter((other) => placeOf(ctx, other) === place);
	const next = ownerOf(ctx, readers, place) ?? readers[0];
	if (!next) return false;
	// Where a run was cut off before it changed the block, that is still to be done. What stands there
	// can be an edit, so it is not put on record as creedify's.
	if (item.before?.value !== value) {
		next.status = "done";
		delete next.before;
	}
	noteFile(ctx, next);

	const { location } = next;
	const answers = data.kept
		.filter((answer) => sameItem(answer, item))
		.map((answer) => answerFor(ctx, answer, next));
	const { created = false } = data.files[item.location] ?? {};
	data.files[location] = {
		containers: [],
		...data.files[location],
		created,
	};
	data.kept = [
		...data.kept.filter((answer) => !sameItem(answer, next)),
		...answers,
	];
	data.left = [...data.left.filter((other) => !sameItem(other, next)), next];
	return true;
}

// The link can be gone by which an agent had the block of another file. That block is still there,
// so what is known of it goes to an agent that reads the file.
export function followLinks(ctx, data) {
	const home = guardPath(ctx, ctx.home);
	const gone = [];
	for (const item of [...data.items, ...data.left].filter(isBlock)) {
		const place = typeof item.file === "string" ? join(home, item.file) : null;
		if (place !== null && place !== placeOf(ctx, item)) {
			const value = heldIn(ctx, place);
			const isKnown =
				recordedAt(ctx, { data }, place).length ||
				leftAt(ctx, { data }, place).length;
			if (value === undefined) continue;
			if (!isKnown && !handOver(ctx, data, item, { place, value })) continue;
			if (heldIn(ctx, placeOf(ctx, item)) === undefined) gone.push(item);
		}
		noteFile(ctx, item);
	}
	// An item on record stays, as after a deletion by hand, because its part is still installed there.
	const stays = (item) => !gone.includes(item);
	const forgotten = data.left.filter((item) => !stays(item));
	data.left = data.left.filter(stays);
	data.kept = data.kept.filter(
		(answer) => !forgotten.some((item) => sameItem(answer, item)),
	);
}

// Gives the last answer about an edited block to every agent that has or had it in the file, because
// any of them can be the only one to read the file later. Where the block is as creedify left it, an
// answer can be about the file that its agent had before a link.
export function shareAnswers(ctx, data) {
	const blocks = [...data.items, ...data.left].filter(isBlock);
	const files = Map.groupBy(blocks, (item) => placeOf(ctx, item));
	files.delete(null);
	for (const [place, items] of files) {
		const isAbout = (answer) => items.some((item) => sameItem(answer, item));
		const last = data.kept.findLast(isAbout);
		if (!last) continue;
		const value = heldIn(ctx, place);
		if (items.some((item) => isAsLeft(item, value))) continue;
		data.kept = [
			...data.kept.filter((answer) => !isAbout(answer)),
			...items.map((item) => answerFor(ctx, last, item)),
		];
	}
}

// Files that were two when the block went into each can be one now, by a link. What is on record
// of the other file is then of one that is gone, and would pass this one's block for edited, or
// leave it with a line break too many. The block that the file holds speaks for all, and where the
// blocks are alike, or none of them is there, the item whose own path it is.
export function agreeOnShared(ctx, data) {
	const blocks = [...data.items, ...data.left].filter(isBlock);
	const files = Map.groupBy(blocks, (item) => placeOf(ctx, item));
	files.delete(null);
	for (const [place, items] of files) {
		if (items.length < 2) continue;
		const value = heldIn(ctx, place);
		const holds = items.filter((item) => item.value === value);
		const owner = ownerOf(ctx, items, place);
		const speaker = holds.includes(owner) ? owner : (holds[0] ?? owner);
		if (!speaker) continue;
		const created = data.files[speaker.location]?.created ?? false;
		for (const item of items.filter((other) => other !== speaker)) {
			item.separator = speaker.separator;
			if (holds.length) item.value = value;
			const file = data.files[item.location];
			data.files[item.location] = { containers: [], ...file, created };
		}
	}
}
