// Writes the rules block again where creedify installed it, after the preferences changed.
import {
	createBackup,
	FileError,
	guardPath,
	ProtectedFileError,
	readManaged,
	writeManaged,
} from "../files.mjs";
import { blockText } from "../plan-block.mjs";
import { openRecord, withBlockAgents } from "../record.mjs";
import { PlanError, readState, sha } from "../plan-item.mjs";
import { changeFor } from "../plan-removal.mjs";
import {
	blockEdited,
	blockMissing,
	noBlockInstalled,
	removedMeanwhile,
} from "../report.mjs";
import { settleInterrupted } from "../settle.mjs";
import { writeBlock } from "./block.mjs";

// For how many milliseconds a preference script waits for another run.
export const LOCK_WAIT = 5_000;

// Runs `work` for one file, so that what is wrong with it leaves the others to be written.
function apart(problems, work) {
	try {
		work();
	} catch (error) {
		const ofFile = [FileError, PlanError, ProtectedFileError];
		if (!ofFile.some((kind) => error instanceof kind)) throw error;
		problems.push(error.message);
	}
}

// Instruction files that are one file, by a link, hold one block for several agents.
function blocksByFile(ctx, store, problems) {
	const files = new Map();
	for (const item of store.data.items.filter(({ kind }) => kind === "block")) {
		apart(problems, () => {
			const change = changeFor(ctx, item);
			const key = guardPath(ctx, change.at.file);
			if (!files.has(key)) files.set(key, []);
			files.get(key).push(change);
		});
	}
	return [...files.values()];
}

// Whether the block is still as creedify left it, or as it was before a change that was cut off.
const isOurs = ({ seen }, { status, value, before }) =>
	seen.value === value ||
	(status !== "done" && before?.present && seen.value === before.value);

// Whether creedify's own record says which agents have the block.
export const holdsBlock = ({ data }) =>
	data.items.some((item) => item?.kind === "block");

// What both preference scripts do under the lock on a home that had a record when they began.
// `localFile` is where the user's own rules are. Returns what is wrong with each file that could
// not be updated.
export function updateBlocks(ctx, localFile) {
	const problems = [];
	const store = openRecord(ctx);
	if (!store.exists) ctx.out(removedMeanwhile);
	else if (!holdsBlock(store)) ctx.out(noBlockInstalled);
	else {
		settleInterrupted(ctx, store);
		const backup = createBackup(ctx);
		let changed = false;
		for (const changes of blocksByFile(ctx, store, problems)) {
			const agents = changes.map(({ target }) => target);
			// What is wrong with the preferences is wrong for every file.
			const body = blockText(
				ctx,
				{
					order: store.data.knownParts,
					records: withBlockAgents(store.data),
					localFile,
				},
				agents,
			);
			apart(problems, () => {
				if (!writeAgain({ ctx, store, backup }, changes, body)) return;
				changed = true;
				for (const target of agents) {
					ctx.out(`Updated the rules block for ${target}`);
				}
			});
		}
		if (!changed && !problems.length) ctx.out("No rules block was changed.");
	}
	return problems;
}

// Says whether the block had to be written. One that the user edited or deleted is left.
function writeAgain({ ctx, store, backup }, changes, body) {
	const [first] = changes;
	const { file } = first.at;
	const value = sha(body);
	first.seen = readState(ctx, first);
	const { seen } = first;
	const current = seen.present && seen.value === value;
	if (!current && !changes.some(({ item }) => isOurs(first, item))) {
		const why = seen.present ? blockEdited : blockMissing;
		ctx.out(why(ctx.tilde(file)));
		return false;
	}
	const onRecord = changes.every(({ item }) => item.value === value);
	if (current && onRecord) return false;
	const items = changes.map(({ item }) => ({ ...item, value }));
	for (const item of items) store.begin({ ...item, before: seen });
	if (!current) {
		const { text } = writeBlock(readManaged(ctx, file), body);
		writeManaged(ctx, store, backup, file, text);
	}
	for (const item of items) store.finish(item);
	return !current;
}
