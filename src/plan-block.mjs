// The rules block: what it holds and which instruction files take it. Writes nothing.
import { existsSync } from "node:fs";
import { guardPath, homeRelative, isSameFile, readManaged } from "./files.mjs";
import { PlanError, proposeItem, sha } from "./plan-item.mjs";
import { readBlock } from "./preferences/block.mjs";
import {
	loadLayers,
	localPreferencesPath,
	renderBody,
} from "./preferences/layers.mjs";
import { TARGETS } from "./targets.mjs";

// The records as they are once each part of `drop` is gone from the agents it gives, or from all
// for null.
export function recordsWithout(records, drop) {
	const left = { ...records };
	for (const [id, targets] of Object.entries(drop)) {
		if (!left[id]) continue;
		const kept = targets
			? left[id].targets.filter((target) => !targets.includes(target))
			: [];
		left[id] = { ...left[id], targets: kept };
	}
	return left;
}

// The rules that these parts gave a block which these agents read.
export const rulesOf = (records, parts, targets) =>
	parts.flatMap((id) =>
		targets.some((target) => records[id]?.targets.includes(target))
			? records[id].rules
			: [],
	);

// The block for agents that read one instruction file, from the rules of the parts whose records
// name one of them: in the order of the list, then those no longer listed.
export function blockText(ctx, { order, records, localFile: given }, targets) {
	const ids = [...new Set([...order, ...Object.keys(records)])];
	const partRules = ids.flatMap((id) =>
		targets.some((target) => records[id]?.targets.includes(target))
			? records[id].rules
			: [],
	);
	const localFile = localPreferencesPath(ctx.home, given);
	try {
		return renderBody(
			// The local file's choice of profile is for the standalone render script only.
			loadLayers({
				repoRoot: ctx.repoRoot,
				localFile,
				profile: "personal",
				partRules,
			}),
		);
	} catch (error) {
		if (!existsSync(localFile)) throw error;
		// The parser's message can quote what the file holds.
		const why =
			error.name === "SyntaxError" ? "is not valid JSON" : error.message;
		throw new PlanError(`${ctx.tilde(localFile)}: ${why}`);
	}
}

export function proposeBlock(world, out, part, targets, records) {
	const { ctx, parts, store } = world;
	// Parts that are not loaded come after, as they do when the block is written without them.
	const order = [
		...new Set([...parts.map(({ id }) => id), ...store.data.knownParts]),
	];
	// Instruction files that are one file, by a link, take one block.
	const places = new Map();
	for (const target of targets) {
		const { instructions } = TARGETS.find((t) => t.id === target);
		const file = ctx.expand(instructions);
		const key = guardPath(ctx, file);
		if (!places.has(key)) places.set(key, []);
		places.get(key).push({ target, file });
	}
	for (const [first, ...others] of places.values()) {
		const body = blockText(
			ctx,
			{ order, records, localFile: world.localFile },
			[first, ...others].map((p) => p.target),
		);
		const location = homeRelative(ctx, first.file);
		const before = out.changes.length + out.questions.length;
		proposeItem(world, out, {
			part,
			kind: "block",
			target: first.target,
			location,
			value: sha(body),
			at: { file: first.file, body },
		});
		if (before === out.changes.length + out.questions.length) continue;
		const change =
			out.changes.at(-1)?.item.location === location
				? out.changes.at(-1)
				: out.questions.at(-1).change;
		change.also = others.map(({ target, file }) => ({
			...change.item,
			target,
			location: homeRelative(ctx, file),
		}));
	}
}

// An older renderer wrote to this file, which Codex does not read.
export function legacyNote(ctx) {
	const file = ctx.expand("~/.codex/instructions.md");
	try {
		// Through a link it can be a file that an agent does read, and whose block is the live one.
		const live = TARGETS.some(({ instructions }) =>
			isSameFile(file, ctx.expand(instructions)),
		);
		if (live || !readBlock(readManaged(ctx, file) ?? "")) return [];
	} catch {
		return [];
	}
	return [
		`${ctx.tilde(file)} still holds an old rules block, which creedify leaves alone; delete it by hand.`,
	];
}
