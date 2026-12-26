import {
	existsSync,
	linkSync,
	lstatSync,
	readFileSync,
	rmSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { onProcessEnd } from "./context.mjs";
import {
	attempt,
	guardPath,
	makeOwnFolder,
	ownFolder,
	ProtectedFileError,
	replaceFile,
	utf8Text,
} from "./files.mjs";
import {
	fileOf,
	heirOf,
	isAnswerAt,
	isAnswerTo,
	itemOfFolder,
	lastOf,
	sameItem,
} from "./plan-item.mjs";
import {
	blocksNow,
	isBlock,
	leftAt,
	mayHold,
	noteFile,
	recordedAt,
} from "./shared-file.mjs";
import { folderNow } from "./skill-folders.mjs";

const VERSION = 1;
const SHOWN_STATE = "~/.creedify/state.json";
const LOCK_RETRY = 50;

export class RecordError extends Error {
	name = "RecordError";
}

export class RecordChangedError extends Error {
	name = "RecordChangedError";
}

// `removes` says that the run which holds the lock removes something.
export class LockError extends Error {
	name = "LockError";

	constructor(message, { removes = false } = {}) {
		super(message);
		this.removes = removes;
	}
}

const emptyRecord = () => ({
	version: VERSION,
	corpusCommit: null,
	knownParts: [],
	// By agent, the order of the parts in which the last run that covered it wrote their rules.
	ruleOrders: {},
	link: null,
	parts: {},
	files: {},
	items: [],
	// The blocks that stayed in their file when their part left the agent, each as it was on record.
	left: [],
	// The hashes of the blocks that stood in the agents' files when creedify wrote its first one, or
	// null as long as it has written none.
	blocksBefore: null,
	kept: [],
	commands: [],
	// The parts that were chosen and are not done yet, each with the agents still to reach.
	chosen: {},
});

// Adds to what is chosen and not done, then takes from it. `drop` gives the agents for each
// part, or null for all.
export function updateChosen(data, { add = {}, drop = {} }) {
	for (const [id, targets] of Object.entries(add)) {
		data.chosen[id] = [...new Set([...(data.chosen[id] ?? []), ...targets])];
	}
	for (const [id, targets] of Object.entries(drop)) {
		if (!data.chosen[id]) continue;
		const left = targets
			? data.chosen[id].filter((target) => !targets.includes(target))
			: [];
		if (left.length) data.chosen[id] = left;
		else delete data.chosen[id];
	}
}

// Every part the record says anything of.
export const recordedIds = ({ data }) => [
	...new Set([
		...Object.keys(data.parts),
		...data.items.flatMap((item) => (item?.part ? [item.part] : [])),
	]),
];

// The agents a part is installed on: those it was done on, and those it has items for, which a
// part that failed half way can have without the other.
export const installedAgents = ({ parts, items }, id) => [
	...new Set([
		...(parts[id]?.targets ?? []),
		...items.flatMap((item) => (item?.part === id ? [item.target] : [])),
	]),
];

// The agents that any part is installed on.
export const agentsInUse = (store) =>
	new Set(recordedIds(store).flatMap((id) => installedAgents(store.data, id)));

// The part records with every agent on which a part's own block stands. A run that failed for
// one agent leaves the part unrecorded on the others too.
export function withBlockAgents({ parts, items }) {
	const records = { ...parts };
	for (const { kind, part, target } of items.filter(Boolean)) {
		const record = records[part];
		if (kind !== "block" || !record || record.targets.includes(target)) {
			continue;
		}
		records[part] = { ...record, targets: [...record.targets, target] };
	}
	return records;
}

const stateFile = (ctx) => join(ownFolder(ctx), "state.json");

export const hasRecord = (ctx) => existsSync(stateFile(ctx));

function readOptional(path) {
	try {
		return readFileSync(path);
	} catch (error) {
		if (error.code === "ENOENT") return null;
		throw error;
	}
}

const readState = (ctx) =>
	attempt(ctx, "read", stateFile(ctx), () =>
		readOptional(guardPath(ctx, stateFile(ctx))),
	);

const kindOf = (value) => (Array.isArray(value) ? "array" : typeof value);

function parseRecord(bytes) {
	const fail = (problem) => {
		throw new RecordError(
			`${SHOWN_STATE} ${problem}; creedify has changed nothing`,
		);
	};
	const text = utf8Text(bytes);
	if (text === null) fail("is not UTF-8 text");
	let data;
	try {
		data = JSON.parse(text);
	} catch {
		// The parser's message quotes the file, which may hold a token.
		fail("is not valid JSON");
	}
	if (data?.version !== VERSION) {
		fail(`is not a version ${VERSION} record`);
	}
	// Absent from a record of a version that did not keep them yet.
	data.chosen ??= {};
	data.left ??= [];
	data.ruleOrders ??= {};
	for (const [key, empty] of Object.entries(emptyRecord())) {
		if (empty !== null && kindOf(data[key]) !== kindOf(empty)) {
			fail(`is damaged at "${key}"`);
		}
	}
	if (!Object.values(data.ruleOrders).every(Array.isArray)) {
		fail('is damaged at "ruleOrders"');
	}
	// What is no block or no answer says nothing of one, and must not stop a removal.
	data.left = data.left.filter(isBlock);
	data.kept = data.kept.filter((answer) => answer !== null);
	// An earlier version kept no such list. Where it wrote a block, any other can be the user's.
	const hasWritten = [...data.items, ...data.left].some(isBlock);
	data.blocksBefore ??= hasWritten ? [] : null;
	if (data.blocksBefore !== null && !Array.isArray(data.blocksBefore)) {
		fail('is damaged at "blocksBefore"');
	}
	return data;
}

function endChange(item, { keepBefore = false } = {}) {
	item.status = "done";
	delete item.last;
	delete item.refused;
	delete item.makes;
	if (!keepBefore) delete item.before;
}

// Puts on record as creedify's what the change of an item made around its value, which is there now.
function ownContainers({ files }, { makes }) {
	const entry = files[makes?.file];
	if (!entry) return;
	const known = Array.isArray(entry.containers) ? entry.containers : [];
	const added = makes.containers.filter(
		(path) => !known.some((other) => isDeepStrictEqual(other, path)),
	);
	entry.containers = [...known, ...added];
}

// Marks the change of an item as made. `keepBefore` is for one that alone holds something of the user's.
export function settleItem({ data }, item, options) {
	ownContainers(data, item);
	endChange(item, options);
}

// What each store last saw on disk.
const seen = new WeakMap();

function createStore(ctx, bytes) {
	const data = bytes === null ? emptyRecord() : parseRecord(bytes);

	// A damaged record can hold what is no item, which must not stop the others being removed.
	const indexOf = ({ kind, target, location }) =>
		data.items.findIndex(
			(item) =>
				item?.kind === kind &&
				item.target === target &&
				item.location === location,
		);
	const placeFor = (item) => fileOf(ctx, data.items[indexOf(item)] ?? item);
	// The answers that stay once creedify has written these items or taken them out. For a block those are
	// the ones about other files, for whichever agent.
	const answersBeside = (items) =>
		data.kept.filter(
			(answer) =>
				!items.some((item) =>
					isBlock(item)
						? isAnswerAt(ctx, answer, placeFor(item))
						: isAnswerTo(ctx, answer, item),
				),
		);
	// Those that were left in a file say nothing more of it once creedify has written the block there or
	// taken it out, for whichever agent.
	const dropLeft = (item) => {
		const gone = isBlock(item) ? leftAt(ctx, { data }, placeFor(item)) : [];
		data.left = data.left.filter((other) => !gone.includes(other));
	};
	const recorded = (item) => {
		const found =
			data.items[indexOf(item)] ??
			data.left.find((other) => sameItem(other, item));
		if (!found) {
			throw new RecordError(
				`${item.kind} ${item.location} is not in the record`,
			);
		}
		return found;
	};

	// The skills folder can be there only once the skill is, so this is asked again when a change is made.
	const noteFolder = (item) => {
		const folder = item.kind === "skill" && folderNow(ctx, item);
		if (folder) item.folder = folder;
	};

	const store = {
		data,
		get exists() {
			return seen.get(store) !== null;
		},
		begin(item) {
			if (isBlock(item)) {
				data.blocksBefore ??= blocksNow(ctx).map(({ value }) => value);
			}
			const next = { ...structuredClone(item), status: "pending" };
			noteFolder(next);
			const at = indexOf(item);
			if (at === -1) {
				data.items.push(next);
			} else {
				const earlier = { ...data.items[at] };
				const { prior, origin } = earlier;
				const last = lastOf(earlier);
				endChange(earlier);
				data.items[at] = { ...earlier, ...next, prior, origin, last };
			}
			if (isBlock(item)) noteFile(ctx, data.items[indexOf(item)]);
			data.left = data.left.filter((other) => !sameItem(other, item));
			store.save();
		},
		finish(item) {
			const found = recorded(item);
			settleItem(store, found);
			noteFolder(found);
			dropLeft(item);
			store.save();
		},
		// Gives a skill whose new copy is in place to the items of its part, and takes those that are `leaving`
		// off the record. In one step, because agents that share a folder must not have it from two parts, and
		// what was there before creedify must always be on record.
		handOver(items, leaving) {
			const known = [...items, ...leaving].flatMap(
				(item) => data.items[indexOf(item)] ?? [],
			);
			const speaker = itemOfFolder(ctx, known) ?? recorded(items[0]);
			const { prior, origin } = speaker;
			const isLeaving = leaving.some((item) => sameItem(item, speaker));
			for (const item of items) {
				const { kind, target, location, part, source, value, guarded } = item;
				const next = { kind, target, location, part, source, value, guarded };
				if (indexOf(item) === -1) data.items.push({ ...next, prior, origin });
				const found = Object.assign(recorded(item), next);
				if (isLeaving) Object.assign(found, { prior, origin });
				settleItem(store, found);
				noteFolder(found);
			}
			data.items = data.items.filter(
				(item) => !leaving.some((gone) => item && sameItem(gone, item)),
			);
			store.save();
		},
		// Ends the changes of these items that were cut off, because the user said no to them since.
		refuse(items) {
			for (const item of items) {
				const found = data.items[indexOf(item)];
				if (found?.status === "pending") found.refused = true;
			}
		},
		startRemoval(item) {
			const found = recorded(item);
			// Only a value that is there is taken out, also when the run that put it there was cut off.
			ownContainers(data, found);
			found.status = "removing";
			store.save();
		},
		// Takes the answers about an item along. The `heirs` stay for the skill folder that the item spoke for.
		drop(item, heirs = []) {
			dropLeft(item);
			data.kept = answersBeside([item]);
			for (const heir of heirs.map(recorded)) {
				Object.assign(heir, heirOf(recorded(item), heir));
			}
			const at = indexOf(item);
			if (at !== -1) data.items.splice(at, 1);
			store.save();
		},
		// Takes a block off the record that stays in its file, and with it a yes to replace an edit there.
		// Where the user has deleted it by hand, nothing is kept of it or its file.
		leave(item) {
			const at = indexOf(item);
			if (at === -1) return;
			const { file, location } = data.items[at];
			const place = placeFor(item);
			if (mayHold(ctx, place)) {
				store.refuse([item]);
				data.left.push(...data.items.splice(at, 1));
			} else {
				store.drop(item);
				const isUsed = recordedAt(ctx, store, place).length > 0;
				if (!isUsed) delete data.files[file ?? location];
			}
			store.save();
		},
		// An answer about a value is no longer of use once ours is in its place.
		forgetAnswers(items) {
			const kept = answersBeside(items);
			if (kept.length === data.kept.length) return;
			data.kept = kept;
			store.save();
		},
		command(part, argv) {
			data.commands.push({
				at: ctx.now().toISOString(),
				part,
				argv: [...argv],
			});
			store.save();
		},
		save() {
			const text = `${JSON.stringify(data, null, "\t")}\n`;
			makeOwnFolder(ctx);
			attempt(ctx, "write", stateFile(ctx), () =>
				replaceFile(stateFile(ctx), text, 0o600),
			);
			seen.set(store, Buffer.from(text));
		},
		// Deletes the record, so that the next install starts fresh.
		discard() {
			attempt(ctx, "delete", stateFile(ctx), () =>
				rmSync(stateFile(ctx), { force: true }),
			);
			seen.set(store, null);
		},
	};
	seen.set(store, bytes);
	return store;
}

export const openRecord = (ctx) => createStore(ctx, readState(ctx));

// For use under the lock: the record again, provided it is still the one `planned` was read from.
export function reopenRecord(ctx, planned) {
	const bytes = readState(ctx);
	const then = seen.get(planned);
	const same =
		then === null ? bytes === null : bytes !== null && then.equals(bytes);
	if (!same) {
		throw new RecordChangedError(
			`${SHOWN_STATE} changed since the changes were worked out; run creedify again`,
		);
	}
	return createStore(ctx, bytes);
}

function isAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code === "EPERM";
	}
}

const lockPath = (ctx) => join(ownFolder(ctx), "lock");

// What a lock file says: its holder, and whether that run removes something. Once a removal has
// taken the last block off the record, nothing else tells its home from one without creedify.
const lockText = (removes) => `${process.pid}${removes ? " removing" : ""}`;

function parseLock(bytes) {
	const text = bytes?.toString("utf8") ?? "";
	const found = /^([1-9]\d*)( removing)?$/.exec(text);
	return {
		holder: found && Number(found[1]),
		removes: Boolean(found?.[2]),
	};
}

// Linking a finished file means that no one ever sees a lock without its holder.
function create(path, { removes = false } = {}) {
	const temp = `${path}.${process.pid}`;
	// One left by a killed run may be a second name of the lock, which writing into it would change.
	rmSync(temp, { force: true });
	writeFileSync(temp, lockText(removes), { mode: 0o600 });
	try {
		linkSync(temp, path);
		return true;
	} catch (error) {
		if (error.code === "EEXIST") return false;
		throw error;
	} finally {
		unlinkSync(temp);
	}
}

// Throws for a name that leads to a credential file, which nobody may open, nor take for a lock.
function readLock(ctx, path) {
	guardPath(ctx, path);
	return readOptional(path);
}

function release(ctx, path) {
	try {
		const { holder } = parseLock(readLock(ctx, path));
		if (holder === process.pid) unlinkSync(path);
	} catch (error) {
		// Whatever is there by now, it is not this run's lock.
		if (!(error instanceof ProtectedFileError)) throw error;
	}
}

const isLink = (path) =>
	lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;

// "gone" covers a file that changed while it was being judged: a holder may have released it and
// exited in between. A process that was found gone cannot touch it again, so "stale" stays true.
function judge(ctx, path) {
	const bytes = readLock(ctx, path);
	// No run makes a link, and one that leads nowhere would be found gone for ever.
	if (bytes === null) return { state: isLink(path) ? "stale" : "gone" };
	const { holder, removes } = parseLock(bytes);
	if (holder !== null && isAlive(holder)) {
		return { state: "alive", holder, removes };
	}
	const same = readLock(ctx, path)?.equals(bytes) ?? false;
	return { state: same ? "stale" : "gone" };
}

// Whether a run that removes something holds the lock now.
export function isRemoving(ctx) {
	const path = lockPath(ctx);
	const found = attempt(ctx, "read", path, () => judge(ctx, path));
	return found.state === "alive" && found.removes;
}

function refuseIfAlive({ state, holder, removes }, shownPath) {
	if (state !== "alive") return;
	throw new LockError(
		`another creedify run (process ${holder}) holds ${shownPath}; if there is none, delete that file`,
		{ removes },
	);
}

// Takes the lock, or takes it over from a process that is gone, and returns its release.
function takeLock(ctx, removes) {
	makeOwnFolder(ctx);
	const path = lockPath(ctx);
	const guard = `${path}.takeover`;
	while (!create(path, { removes })) {
		const found = judge(ctx, path);
		refuseIfAlive(found, ctx.tilde(path));
		if (found.state === "gone") continue;
		// Only the guard's holder removes a stale lock, or two runs could each remove the other's new one.
		if (!create(guard)) {
			const other = judge(ctx, guard);
			refuseIfAlive(other, ctx.tilde(guard));
			if (other.state === "stale") {
				throw new LockError(
					`a creedify run stopped while taking over a lock; delete ${ctx.tilde(guard)} and run again`,
				);
			}
			continue;
		}
		try {
			if (judge(ctx, path).state === "stale") rmSync(path, { force: true });
		} finally {
			release(ctx, guard);
		}
	}
	const withdraw = onProcessEnd(() => release(ctx, path));
	return () => {
		withdraw();
		release(ctx, path);
	};
}

async function takeLockWithin(ctx, { wait = 0, removes = false, onBusy }) {
	const until = Date.now() + wait;
	for (;;) {
		try {
			return attempt(ctx, "lock", ownFolder(ctx), () => takeLock(ctx, removes));
		} catch (error) {
			if (!(error instanceof LockError)) throw error;
			onBusy?.(error);
			if (Date.now() >= until) throw error;
		}
		await sleep(LOCK_RETRY);
	}
}

// `wait` is for how many milliseconds a lock that another run holds is tried again; `onBusy` is
// given the error of each try. A run that takes anything off the record says so with `removes`.
export async function withLock(ctx, fn, options = {}) {
	const unlock = await takeLockWithin(ctx, options);
	try {
		return await fn();
	} finally {
		unlock();
	}
}
