// Instruction files that agents share by a link, and the recorded blocks that stand in one of them.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { guardPath } from "./files.mjs";
import { placeOf, readState } from "./plan-item.mjs";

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
