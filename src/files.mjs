import { isUtf8 } from "node:buffer";
import { randomBytes } from "node:crypto";
import {
	chmodSync,
	closeSync,
	constants,
	copyFileSync,
	cpSync,
	fchmodSync,
	fsyncSync,
	lstatSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	renameSync,
	rmSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	relative,
	resolve,
	sep,
	parse,
} from "node:path";
import { realPath } from "./context.mjs";
import {
	CLAUDE_FILE,
	CREDENTIAL_FILES,
	isProtectedPath,
	mayHoldCredential,
} from "./protected.mjs";

// Folders whose new files may come to hold a token.
const PRIVATE_FOLDERS = [".claude", ".codex", ".creedify"];
const MAX_LINKS = 40;

export class ProtectedFileError extends Error {
	name = "ProtectedFileError";
}

export class FileError extends Error {
	name = "FileError";

	constructor(message, options) {
		super(message, options);
		this.code = options?.cause?.code;
	}
}

function underHome(ctx, path) {
	// A resolved path leads through the real home, which may differ from the one given.
	for (const home of [ctx.home, realPath(ctx.home)]) {
		const rel = relative(home, path);
		if (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)) {
			return rel;
		}
	}
	return null;
}

export const shown = (ctx, path) => {
	const rel = underHome(ctx, path);
	return rel === null ? path : join("~", rel);
};

// The form in which the record and the backups name a file.
export function homeRelative(ctx, path) {
	const rel = underHome(ctx, resolve(path));
	if (!rel) {
		throw new FileError(`${path}: not a file in the home folder`);
	}
	return rel;
}

// Node's own messages carry the absolute path.
export function attempt(ctx, action, path, work) {
	try {
		return work();
	} catch (error) {
		if (!error.code || error instanceof FileError) throw error;
		const reason = error.message.split(", ")[0];
		throw new FileError(`cannot ${action} ${shown(ctx, path)}: ${reason}`, {
			cause: error,
		});
	}
}

export const ownFolder = (ctx) => join(ctx.home, ".creedify");

export function makeOwnFolder(ctx) {
	const folder = ownFolder(ctx);
	attempt(ctx, "create", folder, () => {
		mkdirSync(folder, { recursive: true, mode: 0o700 });
		chmodSync(folder, 0o700);
	});
	return folder;
}

// Null for bytes that decoding would replace, so that writing them back cannot lose any.
export const utf8Text = (bytes) =>
	isUtf8(bytes) ? bytes.toString("utf8") : null;

// Puts the new content in place in one step. Without a mode the umask decides.
export function replaceFile(path, text, mode) {
	const temp = join(
		dirname(path),
		`.creedify-${randomBytes(6).toString("hex")}.tmp`,
	);
	const file = openSync(temp, "wx", mode ?? 0o666);
	try {
		try {
			writeFileSync(file, text);
			if (mode !== undefined) fchmodSync(file, mode);
			fsyncSync(file);
		} finally {
			closeSync(file);
		}
		renameSync(temp, path);
	} catch (error) {
		rmSync(temp, { force: true });
		throw error;
	}
}

function linkTarget(path) {
	try {
		return lstatSync(path).isSymbolicLink() ? readlinkSync(path) : null;
	} catch (error) {
		if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
		throw error;
	}
}

// realpath() gives up on a dangling link, and writing through one creates its target.
// `onLink` is given the path still to be walked each time a link is expanded.
function follow(ctx, path, onLink = () => {}) {
	const names = (from) => from.split(sep).filter(Boolean);
	const queue = names(path);
	let at = sep;
	let links = 0;
	while (queue.length) {
		const name = queue.shift();
		if (name === ".") continue;
		if (name === "..") {
			at = dirname(at);
			continue;
		}
		const next = join(at, name);
		const link = linkTarget(next);
		if (link === null) {
			at = next;
			continue;
		}
		if (++links > MAX_LINKS) {
			throw new FileError(`${shown(ctx, path)}: too many levels of links`);
		}
		if (isAbsolute(link)) at = sep;
		queue.unshift(...names(link));
		onLink(join(at, ...queue));
	}
	return at;
}

function fileId(path) {
	try {
		const { dev, ino } = statSync(path, { bigint: true });
		return `${dev}:${ino}`;
	} catch (error) {
		if (["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code)) return null;
		throw error;
	}
}

// Whether two names lead to one file, which is there.
export function isSameFile(a, b) {
	const id = fileId(a);
	return id !== null && id === fileId(b);
}

// The credential file that `path` is under another name than `except`, or undefined.
function sameAsCredential(ctx, path, except) {
	const id = fileId(path);
	if (id === null) return undefined;
	return CREDENTIAL_FILES.find(
		(rel) => rel !== except && fileId(join(ctx.home, rel)) === id,
	);
}

const NEVER = "creedify never reads or writes";

// Throws when `path` is a credential file under another name, whatever that name says. `given` is
// what the message calls it.
export function refuseSecondName(ctx, path, { given = path, except } = {}) {
	const credential = sameAsCredential(ctx, path, except);
	if (!credential) return;
	throw new ProtectedFileError(
		`${shown(ctx, given)} is the same file as ~/${credential}, which ${NEVER}`,
	);
}

// `except` is the one protected file, from home, that may be opened by its own name. `below` is a
// folder that the user chose, whose own path does not count.
function pathBehind(ctx, path, { except, below } = {}) {
	const given = resolve(path);
	const refuse = (problem) => {
		throw new ProtectedFileError(`${shown(ctx, given)} ${problem}`);
	};
	const isExcepted = (path) =>
		except !== undefined && underHome(ctx, path) === except;
	const isProtected = (path) =>
		isProtectedPath(ctx, path, below) && !isExcepted(path);
	if (isProtected(given)) refuse(`is a file that ${NEVER}`);
	// A link may be named for what it holds and still lead on to an ordinary name.
	const check = (path) => {
		if (isProtected(path)) {
			refuse(`leads to ${shown(ctx, path)}, a file that ${NEVER}`);
		}
	};
	// Links on the way to the chosen folder are part of the user's choice.
	const start = below
		? join(realPath(below), relative(resolve(below), given))
		: given;
	return attempt(ctx, "follow", given, () => {
		const real = follow(ctx, start, check);
		check(real);
		refuseSecondName(ctx, real, { given, except });
		return real;
	});
}

// Gives the path that `path` leads to. Nothing is opened to decide.
export const guardPath = (ctx, path) => pathBehind(ctx, path);

// The same for a file in `folder`, the clone or a folder that the user named. It may stand
// anywhere, so names count only below it, and in full once a link leads out of it.
export const guardBelow = (ctx, folder, path) =>
	pathBehind(ctx, path, { below: folder });

export const readManaged = (ctx, path) =>
	readText(ctx, path, guardPath(ctx, path));

// The text of ~/.claude.json, which holds account data beside the MCP entries. It alone may be
// read of the protected files, and may be a link to an ordinary file but to no other protected one.
export function readClaudeFile(ctx) {
	const path = join(ctx.home, CLAUDE_FILE);
	return readText(ctx, path, pathBehind(ctx, path, { except: CLAUDE_FILE }));
}

function readText(ctx, path, real) {
	const bytes = attempt(ctx, "read", path, () => {
		try {
			return readFileSync(real);
		} catch (error) {
			if (error.code === "ENOENT") return null;
			throw error;
		}
	});
	if (bytes === null) return null;
	const text = utf8Text(bytes);
	if (text === null) {
		throw new FileError(`${shown(ctx, path)}: not UTF-8 text`);
	}
	return text;
}

// Whether an entry of a skill folder may hold a credential, so that it is neither copied nor
// opened. `parts` is as for mayHoldCredential; `shipped` says the skill itself has this file.
export function mayBeCredential(ctx, path, parts, { link, shipped }) {
	return Boolean(
		(!shipped && mayHoldCredential(parts, { link })) ||
		// A shipped path is let past by name only, so where it leads still counts, a link included.
		((shipped || !link) && sameAsCredential(ctx, path)),
	);
}

// Throws when a skill folder holds what a backup of it may not copy. Nothing is opened to decide.
export function refuseCredentials(ctx, path, ships, parts = [basename(path)]) {
	const stat = lstatSync(path);
	if (stat.isDirectory()) {
		for (const name of readdirSync(path)) {
			refuseCredentials(ctx, join(path, name), ships, [...parts, name]);
		}
		return;
	}
	const link = stat.isSymbolicLink();
	const inside = parts.slice(1).join("/");
	const shipped = inside !== "" && ships(inside);
	if (mayBeCredential(ctx, path, parts, { link, shipped })) {
		throw new ProtectedFileError(
			`${shown(ctx, path)} may hold a credential, which creedify never copies`,
		);
	}
}

// Copies a folder of the user's with its modes, and its links as links.
export const copyFolder = (from, to) =>
	cpSync(from, to, {
		recursive: true,
		verbatimSymlinks: true,
		// Without a filter, Node 22 gives every folder of the copy the default mode.
		filter: () => true,
	});

export function createBackup(ctx) {
	let dir = null;
	// By the name asked for, and by the file it leads to, so that a second name gets the original too.
	const byName = new Map();
	const byTarget = new Map();

	function makeDir() {
		const backups = join(makeOwnFolder(ctx), "backups");
		mkdirSync(backups, { recursive: true, mode: 0o700 });
		const stamp = ctx.now().toISOString().replaceAll(":", "-");
		for (let count = 0; ; count++) {
			const candidate = join(backups, count ? `${stamp}-${count}` : stamp);
			try {
				mkdirSync(candidate, { mode: 0o700 });
				return candidate;
			} catch (error) {
				if (error.code !== "EEXIST") throw error;
			}
		}
	}

	// `source` is what to copy, or null when there is nothing there to keep.
	function keep(path, target, source, copy) {
		const rel = homeRelative(ctx, path);
		if (byName.has(rel)) return byName.get(rel);
		const earlier = byTarget.get(target);
		const from = earlier === undefined ? source() : earlier;
		let kept = null;
		if (from !== null) {
			dir ??= makeDir();
			kept = join(dir, rel);
			mkdirSync(dirname(kept), { recursive: true, mode: 0o700 });
			try {
				copy(from, kept);
			} catch (error) {
				rmSync(kept, { recursive: true, force: true });
				throw error;
			}
		}
		byName.set(rel, kept);
		byTarget.set(target, kept);
		return kept;
	}

	const present = (path) =>
		lstatSync(path, { throwIfNoEntry: false }) ? path : null;

	return {
		get dir() {
			return dir;
		},
		// A new file of creedify's own among the copies, for what no file can be copied for.
		write(rel, text) {
			const backups = join(ownFolder(ctx), "backups");
			return attempt(ctx, "write a backup under", backups, () => {
				dir ??= makeDir();
				const { name, ext, dir: under } = parse(join(dir, rel));
				mkdirSync(under, { recursive: true, mode: 0o700 });
				// Two different things can go by one name in a run.
				for (let count = 1; ; count++) {
					const suffix = count > 1 ? `-${count}` : "";
					const path = join(under, `${name}${suffix}${ext}`);
					try {
						writeFileSync(path, text, { mode: 0o600, flag: "wx" });
						return path;
					} catch (error) {
						if (error.code !== "EEXIST") throw error;
					}
				}
			});
		},
		file(path) {
			const real = guardPath(ctx, path);
			return attempt(ctx, "back up", path, () =>
				keep(
					path,
					real,
					() => present(real),
					(from, to) => copyFileSync(from, to, constants.COPYFILE_EXCL),
				),
			);
		},
		// `ships` says whether the skill itself has a file at a path, given from the folder with
		// forward slashes. The name of such a file is no reason to refuse it.
		folder(path, { ships = () => false } = {}) {
			const given = resolve(path);
			return attempt(ctx, "back up", path, () =>
				keep(
					path,
					// Linked parents give one folder two names; the last one is not followed.
					join(follow(ctx, dirname(given)), basename(given)),
					() => {
						if (!present(given)) return null;
						refuseCredentials(ctx, given, ships);
						return given;
					},
					copyFolder,
				),
			);
		},
	};
}

function newFileMode(ctx, ...paths) {
	const top = paths.map((path) => underHome(ctx, path)?.split(sep)[0]);
	return top.some((name) => PRIVATE_FOLDERS.includes(name)) ? 0o600 : undefined;
}

// The name on record of the file that `path` leads to, which is the same for every path to it.
export function recordName(ctx, path) {
	const real = guardPath(ctx, path);
	return underHome(ctx, real) ?? real;
}

export const fileOnRecord = (ctx, { data }, path) =>
	data.files[recordName(ctx, path)];

// What a change is about to add to a file around its value, for the item's `makes`. It counts as
// creedify's only once the change is known to be made: until then the user can make the same by hand.
export const containersFor = (ctx, path, containers = []) =>
	containers.length ? { file: recordName(ctx, path), containers } : undefined;

export function writeManaged(ctx, store, backup, path, text) {
	const real = guardPath(ctx, path);
	const name = recordName(ctx, path);
	const stat = attempt(ctx, "read", path, () =>
		statSync(real, { throwIfNoEntry: false }),
	);
	if (text === null && !stat) return;
	backup.file(path);

	if (text === null) {
		attempt(ctx, "delete", path, () => unlinkSync(real));
		if (Object.hasOwn(store.data.files, name)) {
			delete store.data.files[name];
			store.save();
		}
		return;
	}

	const known = store.data.files[name];
	const created = !stat || (known?.created ?? false);
	if (known?.created !== created) {
		store.data.files[name] = { containers: [], ...known, created };
		store.save();
	}
	attempt(ctx, "write", path, () => {
		const [folder] = homeRelative(ctx, path).split(sep);
		if (folder === ".creedify") makeOwnFolder(ctx);
		mkdirSync(dirname(real), { recursive: true });
		const mode = stat ? stat.mode & 0o7777 : newFileMode(ctx, path, real);
		replaceFile(real, text, mode);
	});
}
