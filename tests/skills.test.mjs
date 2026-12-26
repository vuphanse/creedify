import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs, {
	chmodSync,
	existsSync,
	linkSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { dirname, join } from "node:path";
import { mock, test } from "node:test";
import {
	createBackup,
	FileError,
	homeRelative,
	ProtectedFileError,
} from "../src/files.mjs";
import {
	backupSkill,
	hashFolder,
	installSkill,
	readSkill,
	readSource,
	removeSkill,
} from "../src/skills.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

const asRoot = process.getuid?.() === 0 && "file modes do not bind root";
const SKILL = ".claude/skills/demo";
const ENV_TEXT = "FIXTURE=1\n";

// Writes `files` below `folder`; a text value is a file, { link } a symbolic link.
function build(folder, files) {
	for (const [name, value] of Object.entries(files)) {
		const path = join(folder, name);
		mkdirSync(dirname(path), { recursive: true });
		if (typeof value === "string") writeFileSync(path, value);
		else symlinkSync(value.link, path);
	}
	return folder;
}

const VERSION_1 = {
	"SKILL.md": "one\n",
	"references/notes.md": "notes\n",
	"scripts/run.sh": "#!/bin/sh\n",
};

function box() {
	const s = sandbox();
	const ctx = s.context();
	let sources = 0;
	const source = (files = VERSION_1) => {
		const folder = build(join(s.root, "src", `${sources++}`), files);
		if (files["scripts/run.sh"])
			chmodSync(join(folder, "scripts/run.sh"), 0o755);
		return folder;
	};
	const to = s.path(SKILL);
	return {
		s,
		ctx,
		to,
		source,
		backup: createBackup(ctx),
		siblings: () => readdirSync(dirname(to)),
		// Bytes, modes and link texts of everything in a folder.
		contents: (folder) =>
			Object.fromEntries(
				readdirSync(folder, { recursive: true })
					.sort()
					.map((name) => {
						const path = join(folder, name);
						const stat = lstatSync(path);
						const content = stat.isSymbolicLink()
							? `link ${readlinkSync(path)}`
							: stat.isFile()
								? readFileSync(path, "base64")
								: "folder";
						return [name, `${(stat.mode & 0o777).toString(8)} ${content}`];
					}),
			),
	};
}

function withFs(name, replacement, work) {
	const real = fs[name];
	mock.method(fs, name, (...args) => replacement(real, ...args));
	syncBuiltinESMExports();
	try {
		return work();
	} finally {
		mock.restoreAll();
		syncBuiltinESMExports();
	}
}

test("hashFolder sees every kind of edit", () => {
	const { source } = box();
	const changes = [
		() => {},
		(dir) => writeFileSync(join(dir, "references/notes.md"), "edited\n"),
		(dir) => writeFileSync(join(dir, "references/more.md"), "more\n"),
		(dir) => rmSync(join(dir, "references/notes.md")),
		(dir) =>
			renameSync(
				join(dir, "references/notes.md"),
				join(dir, "references/other.md"),
			),
		(dir) => chmodSync(join(dir, "references/notes.md"), 0o755),
	];
	const hashes = changes.map((change) => {
		const dir = source();
		change(dir);
		return hashFolder(dir);
	});
	assert.equal(new Set(hashes).size, changes.length);

	const dir = source();
	writeFileSync(join(dir, ".DS_Store"), "finder");
	writeFileSync(join(dir, "references/.DS_Store"), "finder");
	mkdirSync(join(dir, "empty"));
	assert.equal(hashFolder(dir), hashes[0]);
});

test("hashFolder keeps names, bytes and kinds apart", () => {
	const { source } = box();
	const hash = (files) => hashFolder(source(files));
	assert.notEqual(hash({ a: "bc" }), hash({ ab: "c" }));
	assert.notEqual(hash({ a: "", b: "" }), hash({ a: "b" }));
	assert.notEqual(hash({ a: "target" }), hash({ a: { link: "target" } }));
	assert.equal(hash({ a: "1", b: "2" }), hash({ b: "2", a: "1" }));
});

test("readSkill tells absent, link and folder apart", () => {
	const { s, ctx, to } = box();
	assert.deepEqual(readSkill(ctx, to), { state: "absent" });
	mkdirSync(dirname(to), { recursive: true });
	symlinkSync("../nowhere", to);
	assert.deepEqual(readSkill(ctx, to), { state: "link", to: "../nowhere" });
	rmSync(to);
	build(to, VERSION_1);
	assert.deepEqual(readSkill(ctx, to), {
		state: "folder",
		hash: hashFolder(to),
	});
	for (const make of [
		(path) => writeFileSync(path, "x"),
		(path) => execFileSync("mkfifo", [path]),
	]) {
		rmSync(to, { recursive: true });
		make(to);
		assert.throws(
			() => readSkill(ctx, to),
			(error) =>
				error instanceof FileError &&
				error.message.includes(`~/${SKILL}`) &&
				!error.message.includes(s.home),
		);
	}
});

test("installSkill copies the whole folder, bytes and modes", () => {
	const { ctx, to, source, backup, siblings, contents } = box();
	const from = source();
	chmodSync(join(from, "SKILL.md"), 0o600);
	chmodSync(join(from, "references/notes.md"), 0o666);
	writeFileSync(join(from, ".DS_Store"), "finder");
	installSkill(ctx, backup, from, to);

	assert.equal(hashFolder(to), hashFolder(from));
	assert.deepEqual(readdirSync(to).sort(), [
		"SKILL.md",
		"references",
		"scripts",
	]);
	const plain = 0o666 & ~process.umask();
	const modes = (name) => statSync(join(to, name)).mode & 0o777;
	assert.equal(modes("SKILL.md"), plain);
	assert.equal(modes("references/notes.md"), plain);
	assert.equal(modes("scripts/run.sh"), 0o777 & ~process.umask());
	assert.equal(
		contents(to)["scripts/run.sh"].split(" ")[1],
		readFileSync(join(from, "scripts/run.sh"), "base64"),
	);
	assert.deepEqual(siblings(), ["demo"]);
	assert.equal(backup.dir, null);
});

test("replacing a folder backs it up and removes files the new copy lacks", () => {
	const { ctx, to, source, backup, siblings, contents } = box();
	build(to, { ...VERSION_1, "old.md": "old\n" });
	const before = contents(to);
	installSkill(ctx, backup, source(), to);

	assert.ok(!existsSync(join(to, "old.md")));
	assert.deepEqual(contents(join(backup.dir, SKILL)), before);
	assert.deepEqual(siblings(), ["demo"]);
});

test("a copy that is not the skill that was shown is not put in place", () => {
	const { ctx, to, source, backup, siblings } = box();
	const shown = readSource(ctx, source()).hash;
	const other = source({ ...VERSION_1, "SKILL.md": "two\n" });
	const refused = () =>
		assert.throws(
			() => installSkill(ctx, backup, other, to, { value: shown }),
			(error) =>
				error instanceof FileError &&
				/changed after the preview/.test(error.message),
		);
	refused();
	assert.deepEqual(siblings(), []);

	// The folder that is there can be what the source came to hold.
	installSkill(ctx, backup, other, to);
	const before = readSkill(ctx, to);
	refused();
	assert.deepEqual(readSkill(ctx, to), before);
	assert.deepEqual(siblings(), ["demo"]);
	installSkill(ctx, backup, source(), to, { value: shown });
	assert.equal(readSkill(ctx, to).hash, shown);
});

test("an identical folder is left as it is", () => {
	const { s, ctx, to, source, backup } = box();
	const from = source();
	installSkill(ctx, backup, from, to);
	const before = s.snapshot();
	installSkill(ctx, backup, from, to);
	assert.deepEqual(s.snapshot(), before);
	assert.equal(backup.dir, null);
});

test("replacing a link swaps the link and never writes into its target", () => {
	const { s, ctx, to, source, backup } = box();
	const from = source();
	const linkedFolder = build(s.path("dotfiles/linked"), VERSION_1);
	writeFileSync(join(linkedFolder, "SKILL.md"), "mine\n");
	mkdirSync(dirname(to), { recursive: true });
	symlinkSync(linkedFolder, to);

	const before = s.snapshot(["linked"]);
	installSkill(ctx, backup, from, to);
	assert.ok(!lstatSync(to).isSymbolicLink());
	assert.deepEqual(s.snapshot(["linked"]), before);
	removeSkill(ctx, to, { present: true, link: linkedFolder });
	assert.equal(readlinkSync(to), linkedFolder);
	assert.deepEqual(s.snapshot(["linked"]), before);
	removeSkill(ctx, to, { present: false });
	assert.ok(!lstatSync(to, { throwIfNoEntry: false }));
	assert.deepEqual(s.snapshot(["linked"]), before);
});

test("a symlink inside a source skill is refused", () => {
	const { s, ctx, to, source, backup } = box();
	build(to, VERSION_1);
	const linked = source();
	symlinkSync(linked, join(s.root, "source-link"));
	const bad = [
		source({ "SKILL.md": "x", "references/out": { link: "/etc/hosts" } }),
		source({ "notes.md": "no skill file" }),
		source({ "SKILL.md/inner": "a folder of that name" }),
		join(s.root, "source-link"),
		join(linked, "SKILL.md"),
		join(s.root, "missing"),
	];
	const before = s.snapshot();
	for (const from of bad) {
		assert.throws(() => installSkill(ctx, backup, from, to), FileError);
	}
	assert.deepEqual(s.snapshot(), before);
});

test("links inside a skill folder are never followed", () => {
	const { s, ctx, to, source, backup } = box();
	const secret = s.write(".codex/auth.json", "{}");
	build(to, { ...VERSION_1, key: { link: secret } });
	chmodSync(secret, 0o000);
	try {
		const first = hashFolder(to);
		rmSync(join(to, "key"));
		symlinkSync("elsewhere", join(to, "key"));
		assert.notEqual(hashFolder(to), first);
		rmSync(join(to, "key"));
		symlinkSync(secret, join(to, "key"));
		assert.equal(hashFolder(to), first);

		installSkill(ctx, backup, source(), to);
		assert.equal(readlinkSync(join(backup.dir, SKILL, "key")), secret);
		assert.ok(!existsSync(join(to, "key")));
	} finally {
		chmodSync(secret, 0o600);
	}
});

test("a skill shipping an .env file can be updated", () => {
	const { ctx, to, source, backup } = box();
	const files = { ...VERSION_1, "evals/.env": ENV_TEXT };
	installSkill(ctx, backup, source(files), to);
	installSkill(ctx, backup, source({ ...files, "SKILL.md": "two\n" }), to);
	assert.equal(readFileSync(join(to, "SKILL.md"), "utf8"), "two\n");
	assert.equal(
		readFileSync(join(backup.dir, SKILL, "evals/.env"), "utf8"),
		ENV_TEXT,
	);
});

test("an .env file the new copy drops is kept only when the record names it", () => {
	const { s, ctx, to, source, backup } = box();
	build(to, WITH_ENV);
	const from = source();
	const before = s.snapshot(["skills"]);
	assert.throws(
		() =>
			installSkill(ctx, backup, from, to, {
				recorded: { hash: hashFolder(to), guarded: [] },
			}),
		ProtectedFileError,
	);
	assert.deepEqual(s.snapshot(["skills"]), before);
	assert.equal(backup.dir, null);

	installSkill(ctx, backup, from, to, {
		recorded: { hash: "other", guarded: ["evals/.env"] },
	});
	assert.ok(!existsSync(join(to, "evals")));
	assert.ok(existsSync(join(backup.dir, SKILL, "evals/.env")));
});

const WITH_ENV = { ...VERSION_1, "evals/.env": ENV_TEXT };

// Runs `work` and gives every path it opened to read.
function opened(work) {
	const paths = [];
	const note = (real, path, ...rest) => {
		paths.push(String(path));
		return real(path, ...rest);
	};
	withFs("readFileSync", note, () => withFs("openSync", note, work));
	return paths;
}

test("a shipped .env file reads as unedited, also once the new copy drops it", () => {
	const { ctx, to, source, backup } = box();
	const first = source(WITH_ENV);
	const recorded = readSource(ctx, first);
	assert.deepEqual(recorded, {
		hash: hashFolder(first),
		guarded: ["evals/.env"],
	});
	installSkill(ctx, backup, first, to);
	const second = source({ ...VERSION_1, "SKILL.md": "two\n" });
	for (const known of [
		{ from: first },
		{ from: first, recorded },
		{ from: second, recorded },
		{ recorded },
	]) {
		assert.equal(readSkill(ctx, to, known).hash, recorded.hash);
	}

	// Replacing an edited skill still keeps the file that was shipped to it.
	writeFileSync(join(to, "SKILL.md"), "mine\n");
	installSkill(ctx, backup, second, to, { recorded });
	assert.equal(hashFolder(to), hashFolder(second));
	assert.ok(existsSync(join(backup.dir, SKILL, "evals/.env")));
});

test("an edit to a shipped .env file is noticed", () => {
	const { ctx, to, source, backup } = box();
	const first = source(WITH_ENV);
	const recorded = readSource(ctx, first);
	installSkill(ctx, backup, first, to);
	writeFileSync(join(to, "evals/.env"), "FIXTURE=2\n");
	for (const from of [first, source()]) {
		assert.notEqual(readSkill(ctx, to, { from, recorded }).hash, recorded.hash);
	}
});

test(
	"a credential file of the user's is never opened and counts as an edit",
	{ skip: asRoot },
	() => {
		const { s, ctx, to, source, backup } = box();
		const auth = s.write(".codex/auth.json", "{}");
		const cases = {
			".env": (path) => writeFileSync(path, "OWN=1\n"),
			"auth.json": (path) => writeFileSync(path, "{}"),
			"plain.txt": (path) => linkSync(auth, path),
			// The record lets a shipped name past, never the file that the name leads to.
			"evals/.env": (path) => {
				rmSync(path);
				linkSync(auth, path);
			},
		};
		const from = source(WITH_ENV);
		const recorded = readSource(ctx, from);
		for (const [name, make] of Object.entries(cases)) {
			rmSync(to, { recursive: true, force: true });
			installSkill(ctx, backup, from, to);
			const file = join(to, name);
			make(file);
			chmodSync(file, 0o000);
			try {
				const paths = opened(() => {
					const found = readSkill(ctx, to, { from, recorded });
					assert.notEqual(found.hash, recorded.hash, name);
					assert.throws(
						() => installSkill(ctx, backup, from, to, { recorded }),
						ProtectedFileError,
						name,
					);
				});
				assert.ok(paths.includes(join(to, "SKILL.md")), name);
				assert.ok(!paths.includes(file), name);
				assert.ok(!paths.includes(auth), name);
			} finally {
				chmodSync(file, 0o600);
			}
		}
	},
);

test("backupSkill returns the copy that installSkill then relies on", () => {
	const { ctx, to, source, backup } = box();
	const from = source({ ...VERSION_1, "evals/.env": ENV_TEXT });
	assert.equal(backupSkill(ctx, backup, from, to), null);
	build(to, { "SKILL.md": "mine\n", "evals/.env": ENV_TEXT });
	const kept = backupSkill(ctx, backup, from, to);
	assert.equal(kept, join(backup.dir, SKILL));
	installSkill(ctx, backup, from, to);
	removeSkill(ctx, to, { present: true, backup: homeRelative(ctx, kept) });
	assert.equal(readFileSync(join(to, "SKILL.md"), "utf8"), "mine\n");
});

test("removeSkill puts a backed-up folder back and keeps the backup", () => {
	const { s, ctx, to, source, backup, siblings, contents } = box();
	build(to, { ...VERSION_1, "own.md": "own\n", way: { link: "own.md" } });
	chmodSync(join(to, "own.md"), 0o700);
	const before = contents(to);
	installSkill(ctx, backup, source(), to);
	const kept = homeRelative(ctx, join(backup.dir, SKILL));

	removeSkill(ctx, to, { present: true, backup: kept });
	assert.deepEqual(contents(to), before);
	assert.deepEqual(contents(s.path(kept)), before);
	assert.deepEqual(siblings(), ["demo"]);
});

test("a folder that is put back is as private as it was", () => {
	const { ctx, to, source, backup } = box();
	build(to, { "SKILL.md": "mine\n", "notes/a.md": "mine\n" });
	chmodSync(join(to, "notes"), 0o750);
	chmodSync(to, 0o700);
	const kept = backupSkill(ctx, backup, source(), to);
	installSkill(ctx, backup, source(), to);
	removeSkill(ctx, to, { present: true, backup: homeRelative(ctx, kept) });
	const modeOf = (path) => (statSync(path).mode & 0o777).toString(8);
	assert.deepEqual([to, join(to, "notes")].map(modeOf), ["700", "750"]);
});

test("removeSkill deletes only the skill's own folder", () => {
	const { ctx, to, source, backup, siblings } = box();
	installSkill(ctx, backup, source(), to);
	removeSkill(ctx, to, { present: false });
	assert.deepEqual(siblings(), []);
	removeSkill(ctx, to, { present: false });
});

test("a missing backup or an empty prior leaves the skill in place", () => {
	const { s, ctx, to } = box();
	build(to, VERSION_1);
	s.write("kept-file", "x");
	const before = s.snapshot();
	for (const prior of [
		{ present: true, backup: ".creedify/backups/gone/demo" },
		{ present: true, backup: "kept-file" },
		{ present: true },
		{},
		undefined,
	]) {
		assert.throws(() => removeSkill(ctx, to, prior), FileError);
	}
	assert.deepEqual(s.snapshot(), before);
});

test("a path that is not a folder inside home's folders is refused", () => {
	const { s, ctx, source, backup } = box();
	const from = source();
	build(s.path("demo"), VERSION_1);
	const before = s.snapshot();
	for (const to of [
		s.home,
		s.path("demo"),
		s.path(".claude/.."),
		join(s.root, "outside/demo"),
	]) {
		assert.throws(() => installSkill(ctx, backup, from, to), FileError);
		assert.throws(() => removeSkill(ctx, to, { present: false }), FileError);
	}
	assert.deepEqual(s.snapshot(), before);
	assert.ok(!existsSync(join(s.root, "outside")));
});

test(
	"an install into a read-only folder leaves the old skill whole",
	{ skip: asRoot },
	() => {
		const { s, ctx, to, source, backup, siblings, contents } = box();
		build(to, { "SKILL.md": "mine\n" });
		const before = contents(to);
		chmodSync(dirname(to), 0o500);
		try {
			assert.throws(
				() => installSkill(ctx, backup, source(), to),
				(error) =>
					error instanceof FileError &&
					error.code === "EACCES" &&
					error.message.includes(`~/${SKILL}`) &&
					!error.message.includes(s.home),
			);
			assert.deepEqual(contents(to), before);
			assert.deepEqual(siblings(), ["demo"]);
		} finally {
			chmodSync(dirname(to), 0o700);
		}
	},
);

test(
	"a copy that fails half way leaves the old skill and no sibling",
	{ skip: asRoot },
	() => {
		const { ctx, to, source, backup, siblings, contents } = box();
		build(to, { "SKILL.md": "mine\n" });
		const before = contents(to);
		const from = source();
		const blocked = join(from, "scripts/run.sh");
		// The source turns unreadable after it has been checked and the old folder backed up.
		const blocking = {
			folder(...args) {
				const kept = backup.folder(...args);
				chmodSync(blocked, 0o000);
				return kept;
			},
		};
		try {
			assert.throws(() => installSkill(ctx, blocking, from, to), FileError);
		} finally {
			chmodSync(blocked, 0o755);
		}
		assert.deepEqual(contents(to), before);
		assert.deepEqual(siblings(), ["demo"]);
	},
);

test("a failed swap puts the old skill back", () => {
	const { ctx, to, source, backup, siblings, contents } = box();
	build(to, { "SKILL.md": "mine\n" });
	const before = contents(to);
	const from = source();
	let renames = 0;
	const failSecond = (real, ...args) => {
		if (++renames === 2) {
			throw Object.assign(new Error("EIO: i/o error, rename"), { code: "EIO" });
		}
		return real(...args);
	};
	assert.throws(
		() =>
			withFs("renameSync", failSecond, () =>
				installSkill(ctx, backup, from, to),
			),
		FileError,
	);
	assert.deepEqual(contents(to), before);
	assert.deepEqual(siblings(), ["demo"]);
});

test(
	"an old copy that cannot be deleted does not fail a finished install",
	{ skip: asRoot },
	() => {
		const { s, to, source, siblings } = box();
		const lines = [];
		const ctx = s.context({ out: (line) => lines.push(line) });
		build(to, { "SKILL.md": "mine\n", "held/file": "x" });
		chmodSync(join(to, "held"), 0o500);
		const from = source();
		const backup = createBackup(ctx);
		try {
			installSkill(ctx, backup, from, to);
			assert.equal(hashFolder(to), hashFolder(from));
			const [left, ...others] = siblings().filter((name) => name !== "demo");
			assert.match(left, /^\.creedify-[0-9a-f]{12}$/);
			assert.deepEqual(others, []);
			assert.match(lines.join("\n"), new RegExp(`~/.claude/skills/${left}`));
		} finally {
			for (const name of readdirSync(dirname(to))) {
				const held = join(dirname(to), name, "held");
				if (existsSync(held)) chmodSync(held, 0o700);
			}
			const kept = backup.dir && join(backup.dir, SKILL, "held");
			if (kept && existsSync(kept)) chmodSync(kept, 0o700);
		}
	},
);
