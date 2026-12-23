import { createHash, randomBytes } from "node:crypto";
import {
	cpSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { attempt, FileError, homeRelative } from "./files.mjs";

// Finder adds it to any folder it shows.
const IGNORED = ".DS_Store";

// Everything below `folder`, a folder before what it holds. Links are listed, never entered.
function entries(folder, inside = "") {
	return readdirSync(folder)
		.filter((name) => name !== IGNORED)
		.flatMap((name) => {
			const path = join(folder, name);
			const entry = {
				rel: inside ? `${inside}/${name}` : name,
				path,
				stat: lstatSync(path),
			};
			return entry.stat.isDirectory()
				? [entry, ...entries(path, entry.rel)]
				: [entry];
		});
}

const ownerMayRun = (stat) => (stat.mode & 0o100) !== 0;

export function hashFolder(dir) {
	const hash = createHash("sha256");
	// Each field carries its length, so that no two folders can feed in the same bytes.
	const add = (field) => {
		const bytes = Buffer.from(field);
		hash.update(`${bytes.length}:`).update(bytes);
	};
	const held = entries(dir)
		.filter((entry) => !entry.stat.isDirectory())
		.sort((a, b) => (a.rel < b.rel ? -1 : 1));
	for (const { rel, path, stat } of held) {
		add(rel);
		if (stat.isSymbolicLink()) {
			add("link");
			add(readlinkSync(path, { encoding: "buffer" }));
		} else if (stat.isFile()) {
			add(ownerMayRun(stat) ? "program" : "file");
			add(readFileSync(path));
		} else {
			// Opening a pipe would wait for a writer that may never come.
			throw new FileError(`${path}: neither a file, a folder nor a link`);
		}
	}
	return hash.digest("hex");
}

const statOf = (path) => lstatSync(path, { throwIfNoEntry: false });

export function readSkill(ctx, path) {
	return attempt(ctx, "read", path, () => {
		const stat = statOf(path);
		if (!stat) return { state: "absent" };
		if (stat.isSymbolicLink()) {
			return { state: "link", to: readlinkSync(path) };
		}
		if (stat.isDirectory()) {
			return { state: "folder", hash: hashFolder(path) };
		}
		throw new FileError(`${ctx.tilde(path)}: not a skill folder or a link`);
	});
}

// A skill sits in a skills folder inside home, so anything shallower is a mistake.
function skillPlace(ctx, to) {
	const path = resolve(to);
	if (!homeRelative(ctx, path).includes(sep)) {
		throw new FileError(`${ctx.tilde(path)}: not a skill's place`);
	}
	return path;
}

// The files of a skill to be installed. A link could lead out of the corpus, so none may be in it.
function sourceEntries(ctx, from) {
	return attempt(ctx, "read", from, () => {
		const refuse = (problem) => {
			throw new FileError(`${ctx.tilde(from)}: ${problem}`);
		};
		if (!statOf(from)?.isDirectory()) refuse("not a skill folder");
		const found = entries(from);
		for (const { rel, stat } of found) {
			if (!stat.isDirectory() && !stat.isFile()) {
				refuse(`${rel} is not a plain file or folder`);
			}
		}
		if (!found.some(({ rel, stat }) => rel === "SKILL.md" && stat.isFile())) {
			refuse("has no SKILL.md");
		}
		return found;
	});
}

// New files get the default mode, so that odd modes in the corpus do not reach the agents.
function copyEntries(found, to) {
	mkdirSync(to);
	for (const { rel, path, stat } of found) {
		const target = join(to, rel);
		if (stat.isDirectory()) mkdirSync(target);
		else {
			writeFileSync(target, readFileSync(path), {
				flag: "wx",
				mode: ownerMayRun(stat) ? 0o777 : 0o666,
			});
		}
	}
}

const aside = (folder) =>
	join(folder, `.creedify-${randomBytes(6).toString("hex")}`);

// For what is no longer wanted: failing to delete it does not undo what has been done.
function discard(ctx, path) {
	try {
		rmSync(path, { recursive: true, force: true });
	} catch (error) {
		ctx.out(
			`could not delete ${ctx.tilde(path)} (${error.code}); delete it by hand`,
		);
	}
}

// `build` makes the new thing beside `to`, which is then renamed into place, so that nothing
// ever sees half of it.
export function putInPlace(ctx, to, build) {
	const folder = dirname(to);
	mkdirSync(folder, { recursive: true });
	const made = aside(folder);
	let old = null;
	try {
		build(made);
		if (statOf(to)) {
			const moved = aside(folder);
			renameSync(to, moved);
			old = moved;
		}
		renameSync(made, to);
	} catch (error) {
		if (old) renameSync(old, to);
		discard(ctx, made);
		throw error;
	}
	if (old) discard(ctx, old);
}

function keepOld(ctx, backup, found, to, current, recordedHash) {
	const shipped = new Set(
		found.filter(({ stat }) => stat.isFile()).map(({ rel }) => rel),
	);
	// An unedited skill holds only what it was installed with.
	const unedited = current.hash === recordedHash;
	return backup.folder(to, { ships: (path) => unedited || shipped.has(path) });
}

// What installing `from` over `to` starts from.
function compare(ctx, from, to) {
	const place = skillPlace(ctx, to);
	const found = sourceEntries(ctx, from);
	const current = readSkill(ctx, place);
	const same =
		current.state === "folder" &&
		current.hash === attempt(ctx, "read", from, () => hashFolder(from));
	return { place, found, current, same };
}

// Backs up the folder that installing `from` would replace and gives where it went, or null
// when there is none to replace. A caller that has to record that first calls this.
export function backupSkill(ctx, backup, from, to, { recordedHash } = {}) {
	const { place, found, current, same } = compare(ctx, from, to);
	if (current.state !== "folder" || same) return null;
	return keepOld(ctx, backup, found, place, current, recordedHash);
}

export function installSkill(ctx, backup, from, to, { recordedHash } = {}) {
	const { place, found, current, same } = compare(ctx, from, to);
	if (same) return;
	if (current.state === "folder") {
		keepOld(ctx, backup, found, place, current, recordedHash);
	}
	attempt(ctx, "install", place, () =>
		putInPlace(ctx, place, (made) => copyEntries(found, made)),
	);
}

// How to make again what was at a skill's place before creedify.
function restorer(ctx, to, prior) {
	if (typeof prior.link === "string") {
		return (made) => symlinkSync(prior.link, made);
	}
	if (!prior.backup) {
		throw new FileError(
			`${ctx.tilde(to)}: the record does not say what was there before`,
		);
	}
	const kept = join(ctx.home, prior.backup);
	if (!attempt(ctx, "read", kept, () => statOf(kept))?.isDirectory()) {
		throw new FileError(`the backup ${ctx.tilde(kept)} is gone`);
	}
	return (made) =>
		cpSync(kept, made, { recursive: true, verbatimSymlinks: true });
}

export function removeSkill(ctx, to, prior) {
	const place = skillPlace(ctx, to);
	if (typeof prior?.present !== "boolean") {
		throw new FileError(
			`${ctx.tilde(place)}: the record does not say what was there before`,
		);
	}
	const restore = prior.present ? restorer(ctx, place, prior) : null;
	const { state } = readSkill(ctx, place);
	attempt(ctx, "remove", place, () => {
		if (restore) putInPlace(ctx, place, restore);
		else if (state !== "absent") {
			const moved = aside(dirname(place));
			renameSync(place, moved);
			discard(ctx, moved);
		}
	});
}
