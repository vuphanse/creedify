// Writes the rules block again where creedify installed it, after the preferences changed.
import { relative } from "node:path";
import {
	createBackup,
	FileError,
	guardPath,
	ProtectedFileError,
	readManaged,
	writeManaged,
} from "../files.mjs";
import { blockText, orderOn } from "../plan-block.mjs";
import {
	isRemoving,
	openRecord,
	withBlockAgents,
	withLock,
} from "../record.mjs";
import { PlanError, readState, sha } from "../plan-item.mjs";
import { changeFor } from "../plan-removal.mjs";
import {
	blockEdited,
	blockMissing,
	noBlockInstalled,
	removedMeanwhile,
} from "../report.mjs";
import { settleInterrupted } from "../settle.mjs";
import { blocksNow, isBlock, isFromBefore, leftAt } from "../shared-file.mjs";
import { writeBlock } from "./block.mjs";

// For how many milliseconds a preference script waits for another run.
const LOCK_WAIT = 5_000;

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

const isInstalled = ({ data }) => data.items.some(isBlock);

// Whether creedify has written a block since its record began. Another one that is in an agent's file
// can then hold an edit of the user's.
export const hasWritten = ({ data }) => data.blocksBefore !== null;

// The files with a block that creedify cannot account for, by their paths below the home folder.
function unknownFiles(ctx, store) {
	const home = guardPath(ctx, ctx.home);
	return blocksNow(ctx)
		.filter(({ value }) => !isFromBefore(store, value))
		.filter(({ place }) => !leftAt(ctx, store, place).length)
		.map(({ place }) => relative(home, place));
}

// Runs `work` under the lock and tells it whether the blocks are creedify's to write: `onRecord`
// says so, or did when the script began, or a removal was at work since then. A home that a
// removal has just emptied would else pass for one where creedify never installed anything.
export async function withBlocks(ctx, onRecord, work) {
	let installed = isRemoving(ctx) || onRecord();
	return withLock(ctx, () => work(installed || onRecord()), {
		wait: LOCK_WAIT,
		onBusy: ({ removes }) => (installed ||= removes),
	});
}

// What both preference scripts then do where the blocks are creedify's. `localFile` is where the
// user's own rules are. Returns what is wrong with each file that could not be updated.
export function updateBlocks(ctx, localFile) {
	const problems = [];
	const store = openRecord(ctx);
	if (!store.exists) ctx.out(removedMeanwhile);
	else if (!isInstalled(store)) {
		ctx.out(noBlockInstalled(store.data.left, unknownFiles(ctx, store)));
	} else {
		settleInterrupted(ctx, store);
		const backup = createBackup(ctx);
		let changed = false;
		for (const changes of blocksByFile(ctx, store, problems)) {
			const agents = changes.map(({ target }) => target);
			// What is wrong with the preferences is wrong for every file.
			const body = blockText(
				ctx,
				{
					order: orderOn(store.data, agents),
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
	const items = changes.map(({ item }) => ({ ...item, value }));
	if (!current || !onRecord) {
		for (const item of items) store.begin({ ...item, before: seen });
		if (!current) {
			const { text } = writeBlock(readManaged(ctx, file), body);
			writeManaged(ctx, store, backup, file, text);
		}
		for (const item of items) store.finish(item);
	}
	store.forgetAnswers(items);
	return !current;
}
