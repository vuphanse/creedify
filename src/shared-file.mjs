// Instruction files that agents share by a link, and the recorded blocks that stand in one of them.
import { lstatSync } from "node:fs";
import { join, relative } from "node:path";
import { guardPath, homeRelative } from "./files.mjs";
import {
	isAnswerAt,
	isAnswerTo,
	notedPlace,
	placeOf,
	readState,
	sameItem,
} from "./plan-item.mjs";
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

// Whether an answer "keep yours" is on record about the block of the file at `place`, whatever the
// block held then and whichever agent it was for. Also one for an agent that reads this file now and had
// another then, because this can be a copy of that.
export const isRefused = (ctx, { data }, place) =>
	data.kept
		.filter(isBlock)
		.some(
			(answer) =>
				placeOf(ctx, answer) === place || isAnswerAt(ctx, answer, place),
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
	// One that names no file is about this one too, as far as anyone knows.
	const answers = data.kept
		.filter((answer) => sameItem(answer, item))
		.filter((answer) => !answer.file || isAnswerAt(ctx, answer, place))
		.map((answer) => answerFor(ctx, answer, next));
	const { created = false } = data.files[item.location] ?? {};
	data.files[location] = {
		containers: [],
		...data.files[location],
		created,
	};
	data.kept = [
		...data.kept.filter((answer) => !isAnswerTo(ctx, answer, next)),
		...answers,
	];
	data.left = [...data.left.filter((other) => !sameItem(other, next)), next];
	return true;
}

// What the record says of the file that a block stands in: the line breaks that creedify added above
// it, and whether it made the file.
const factsOf = (data, { separator, location }) => ({
	separator,
	created: data.files[location]?.created ?? false,
});

function setFacts(data, item, { separator, created = false }) {
	item.separator = separator;
	const file = data.files[item.location];
	data.files[item.location] = { containers: [], ...file, created };
}

// The link can be gone by which an agent had the block of another file. That block is still there, so
// what is known of it goes to an agent that reads the file, and says nothing of a file that this one
// has in its place. Where no agent reads the file, it is set aside for when one is linked to it again.
// Gives the items whose agents have come to another file.
export function followLinks(ctx, data) {
	const gone = [];
	const arrived = new Set();
	for (const item of [...data.items, ...data.left].filter(isBlock)) {
		const { file, aside } = item;
		const now = placeOf(ctx, item);
		const isBack = now !== null && aside && notedPlace(ctx, aside) === now;
		if (isBack || (aside && aside.file === file)) {
			setFacts(data, item, aside);
			delete item.aside;
		}
		const place = notedPlace(ctx, item);
		// The file itself can have been moved to where its agent reads it.
		if (file !== undefined && place === null) continue;
		if (place !== null && place !== now) {
			const value = heldIn(ctx, place);
			const isTaken =
				value !== undefined &&
				(recordedAt(ctx, { data }, place).length ||
					leftAt(ctx, { data }, place).length ||
					handOver(ctx, data, item, { place, value }));
			if (!isTaken) item.aside = { file, ...factsOf(data, item) };
			setFacts(data, item, {});
			if (!isTaken) continue;
			if (heldIn(ctx, now) === undefined) gone.push(item);
		}
		noteFile(ctx, item);
		if (item.file !== file) arrived.add(item);
	}
	// An item on record stays, as after a deletion by hand, because its part is still installed there.
	const stays = (item) => !gone.includes(item);
	const forgotten = data.left.filter((item) => !stays(item));
	data.left = data.left.filter(stays);
	data.kept = data.kept.filter(
		(answer) => !forgotten.some((item) => isAnswerTo(ctx, answer, item)),
	);
	return arrived;
}

// Gives the last answer about an edited block to every agent that has or had it in the file, because
// any of them can be the only one to read the file later. Where the block is as creedify left it, an
// answer can be about the file that its agent had before a link.
export function shareAnswers(ctx, data) {
	const blocks = [...data.items, ...data.left].filter(isBlock);
	const files = Map.groupBy(blocks, (item) => placeOf(ctx, item));
	files.delete(null);
	for (const [place, items] of files) {
		const isAbout = (answer) =>
			items.some((item) => isAnswerTo(ctx, answer, item));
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
// blocks are alike, or none of them is there, the item whose own path it is. Without one, an item that
// has been in this file knows more of it than those that have just `arrived`.
export function agreeOnShared(ctx, data, arrived) {
	const blocks = [...data.items, ...data.left].filter(isBlock);
	const files = Map.groupBy(blocks, (item) => placeOf(ctx, item));
	files.delete(null);
	for (const [place, items] of files) {
		if (items.length < 2) continue;
		const value = heldIn(ctx, place);
		const holds = items.filter((item) => item.value === value);
		const owner = ownerOf(ctx, items, place);
		const known = holds.find(
			(item) => item.separator !== undefined && !arrived.has(item),
		);
		const speaker = holds.includes(owner)
			? owner
			: (known ?? holds[0] ?? owner);
		if (!speaker) continue;
		for (const item of items.filter((other) => other !== speaker)) {
			setFacts(data, item, factsOf(data, speaker));
			if (holds.length) item.value = value;
		}
	}
}
