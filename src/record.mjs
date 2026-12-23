import {
	linkSync,
	readFileSync,
	rmSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { onProcessEnd } from "./context.mjs";
import {
	attempt,
	makeOwnFolder,
	ownFolder,
	replaceFile,
	utf8Text,
} from "./files.mjs";

const VERSION = 1;
const SHOWN_STATE = "~/.creedify/state.json";

export class RecordError extends Error {
	name = "RecordError";
}

export class RecordChangedError extends Error {
	name = "RecordChangedError";
}

export class LockError extends Error {
	name = "LockError";
}

const emptyRecord = () => ({
	version: VERSION,
	corpusCommit: null,
	knownParts: [],
	link: null,
	parts: {},
	files: {},
	items: [],
	kept: [],
	commands: [],
});

const stateFile = (ctx) => join(ownFolder(ctx), "state.json");

function readOptional(path) {
	try {
		return readFileSync(path);
	} catch (error) {
		if (error.code === "ENOENT") return null;
		throw error;
	}
}

const readState = (ctx) =>
	attempt(ctx, "read", stateFile(ctx), () => readOptional(stateFile(ctx)));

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
	for (const [key, empty] of Object.entries(emptyRecord())) {
		if (empty !== null && kindOf(data[key]) !== kindOf(empty)) {
			fail(`is damaged at "${key}"`);
		}
	}
	return data;
}

// What each store last saw on disk.
const seen = new WeakMap();

function createStore(ctx, bytes) {
	const data = bytes === null ? emptyRecord() : parseRecord(bytes);

	const indexOf = ({ kind, target, location }) =>
		data.items.findIndex(
			(item) =>
				item.kind === kind &&
				item.target === target &&
				item.location === location,
		);
	const recorded = (item) => {
		const found = data.items[indexOf(item)];
		if (!found) {
			throw new RecordError(
				`${item.kind} ${item.location} is not in the record`,
			);
		}
		return found;
	};

	const store = {
		data,
		get exists() {
			return seen.get(store) !== null;
		},
		begin(item) {
			const next = { ...structuredClone(item), status: "pending" };
			const at = indexOf(item);
			if (at === -1) {
				data.items.push(next);
			} else {
				const earlier = { ...data.items[at] };
				const { prior, origin } = earlier;
				delete earlier.before;
				data.items[at] = { ...earlier, ...next, prior, origin };
			}
			store.save();
		},
		finish(item) {
			const found = recorded(item);
			found.status = "done";
			delete found.before;
			store.save();
		},
		startRemoval(item) {
			recorded(item).status = "removing";
			store.save();
		},
		drop(item) {
			const at = indexOf(item);
			if (at === -1) return;
			data.items.splice(at, 1);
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

// The process id in the file, or null when it holds none.
function holderOf(path) {
	const text = readOptional(path)?.toString("utf8") ?? "";
	return /^[1-9]\d*$/.test(text) ? Number(text) : null;
}

function isAlive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return error.code === "EPERM";
	}
}

// Linking a finished file means that no one ever sees a lock without its holder.
function create(path) {
	const temp = `${path}.${process.pid}`;
	// One left by a killed run may be a second name of the lock, which writing into it would change.
	rmSync(temp, { force: true });
	writeFileSync(temp, String(process.pid), { mode: 0o600 });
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

function release(path) {
	if (holderOf(path) === process.pid) unlinkSync(path);
}

function refuseIfAlive(path, shownPath) {
	const holder = holderOf(path);
	if (holder !== null && isAlive(holder)) {
		throw new LockError(
			`another creedify run (process ${holder}) holds ${shownPath}; if there is none, delete that file`,
		);
	}
}

// Takes the lock, or takes it over from a process that is gone, and returns its release.
function takeLock(ctx) {
	const path = join(makeOwnFolder(ctx), "lock");
	const guard = `${path}.takeover`;
	while (!create(path)) {
		refuseIfAlive(path, ctx.tilde(path));
		// Only the guard's holder removes a stale lock, or two runs could each remove the other's new one.
		if (!create(guard)) {
			refuseIfAlive(guard, ctx.tilde(guard));
			rmSync(guard, { force: true });
			continue;
		}
		try {
			refuseIfAlive(path, ctx.tilde(path));
			if (readOptional(path) !== null) unlinkSync(path);
		} finally {
			release(guard);
		}
	}
	const withdraw = onProcessEnd(() => release(path));
	return () => {
		withdraw();
		release(path);
	};
}

export async function withLock(ctx, fn) {
	const unlock = attempt(ctx, "lock", ownFolder(ctx), () => takeLock(ctx));
	try {
		return await fn();
	} finally {
		unlock();
	}
}
