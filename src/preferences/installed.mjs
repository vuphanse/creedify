// Writes the rules block again where creedify installed it, after the preferences changed.
import {
	createBackup,
	guardPath,
	readManaged,
	writeManaged,
} from "../files.mjs";
import { blockText } from "../plan-block.mjs";
import { withBlockAgents } from "../record.mjs";
import { readState, sha } from "../plan-item.mjs";
import { changeFor } from "../plan-removal.mjs";
import { blockEdited, blockMissing } from "../report.mjs";
import { writeBlock } from "./block.mjs";

// Instruction files that are one file, by a link, hold one block for several agents.
function blocksByFile(ctx, store) {
	const files = new Map();
	for (const item of store.data.items.filter(({ kind }) => kind === "block")) {
		const change = changeFor(ctx, item);
		const key = guardPath(ctx, change.at.file);
		if (!files.has(key)) files.set(key, []);
		files.get(key).push(change);
	}
	return [...files.values()];
}

// Whether the block is still as creedify left it, or as it was before a change that was cut off.
const isOurs = ({ seen }, { status, value, before }) =>
	seen.value === value ||
	(status !== "done" && before?.present && seen.value === before.value);

// Returns the agents whose block was written. `localFile` is where the user's own rules are,
// when not in the usual place.
export function renderInstalled(ctx, store, { localFile } = {}) {
	const backup = createBackup(ctx);
	const rendered = [];
	for (const changes of blocksByFile(ctx, store)) {
		const [first] = changes;
		const agents = changes.map(({ target }) => target);
		const { file } = first.at;
		first.seen = readState(ctx, first);
		const body = blockText(
			ctx,
			{
				order: store.data.knownParts,
				records: withBlockAgents(store.data),
				localFile,
			},
			agents,
		);
		const value = sha(body);
		const { seen } = first;
		const current = seen.present && seen.value === value;
		if (!current && !changes.some(({ item }) => isOurs(first, item))) {
			const why = seen.present ? blockEdited : blockMissing;
			ctx.out(why(ctx.tilde(file)));
			continue;
		}
		const items = changes.map(({ item }) => ({ ...item, value }));
		if (current && changes.every(({ item }) => item.value === value)) continue;
		for (const item of items) store.begin({ ...item, before: seen });
		if (!current) {
			const { text } = writeBlock(readManaged(ctx, file), body);
			writeManaged(ctx, store, backup, file, text);
			rendered.push(...agents);
		}
		for (const item of items) store.finish(item);
	}
	return rendered;
}
