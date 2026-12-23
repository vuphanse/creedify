import assert from "node:assert/strict";
import {
	chmodSync,
	existsSync,
	linkSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
	createBackup,
	FileError,
	guardPath,
	homeRelative,
	ProtectedFileError,
	readManaged,
	writeManaged,
} from "../src/files.mjs";
import { openRecord } from "../src/record.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

const asRoot = process.getuid?.() === 0 && "file modes do not bind root";
const SETTINGS = ".claude/settings.json";
const SECRETS = [
	".claude.json",
	".codex/auth.json",
	".claude/.credentials.json",
];

function box(overrides) {
	const s = sandbox();
	const ctx = s.context(overrides);
	const store = openRecord(ctx);
	const backup = createBackup(ctx);
	let links = 0;
	return {
		s,
		ctx,
		store,
		backup,
		write: (path, text) => writeManaged(ctx, store, backup, path, text),
		// The link's name says nothing, so only where it leads can give it away.
		linkTo(target, name = `links/${links++}.json`) {
			const link = s.path(name);
			mkdirSync(dirname(link), { recursive: true });
			symlinkSync(target.startsWith("/") ? target : s.path(target), link);
			return link;
		},
		kept: (rel) => readFileSync(join(backup.dir, rel), "utf8"),
	};
}

const modeOf = (path) => statSync(path).mode & 0o777;

test("backup exists even when the write fails", { skip: asRoot }, () => {
	const { s, write, kept } = box();
	const file = s.write(SETTINGS, "{}");
	chmodSync(s.path(".claude"), 0o500);
	try {
		assert.throws(
			() => write(file, '{"a":1}'),
			(error) =>
				error instanceof FileError &&
				error.code === "EACCES" &&
				error.message.includes(`~/${SETTINGS}`) &&
				!error.message.includes(s.home),
		);
		assert.equal(kept(SETTINGS), "{}");
		assert.equal(s.read(SETTINGS), "{}");
		assert.deepEqual(readdirSync(s.path(".claude")), ["settings.json"]);
	} finally {
		chmodSync(s.path(".claude"), 0o700);
	}
});

test("only the first write of a run is backed up", () => {
	const { s, write, kept, backup } = box();
	const file = s.write(SETTINGS, "original");
	write(file, "one");
	const first = backup.file(file);
	write(file, "two");
	assert.equal(backup.file(file), first);
	assert.equal(kept(SETTINGS), "original");
	assert.equal(s.read(SETTINGS), "two");
	assert.equal(readdirSync(s.path(".creedify/backups")).length, 1);
});

test("a file made by this run is never backed up as the original", () => {
	const { s, write, backup } = box();
	const file = s.path(SETTINGS);
	assert.equal(backup.file(file), null);
	write(file, "one");
	write(file, "two");
	assert.equal(backup.dir, null);
});

test("two names for one file both keep its original", () => {
	const { s, write, kept, linkTo } = box();
	s.write(".codex/AGENTS.md", "original");
	const link = linkTo(".codex/AGENTS.md", ".claude/CLAUDE.md");
	write(link, "one");
	write(s.path(".codex/AGENTS.md"), "two");
	assert.equal(kept(".claude/CLAUDE.md"), "original");
	assert.equal(kept(".codex/AGENTS.md"), "original");
});

test("two names for one folder both keep its original", () => {
	const { s, backup, linkTo } = box();
	s.write(".claude/skills/own/SKILL.md", "original");
	linkTo(".claude/skills", ".codex/skills");
	backup.folder(s.path(".claude/skills/own"));
	writeFileSync(s.path(".claude/skills/own/SKILL.md"), "creedify's");
	const second = backup.folder(s.path(".codex/skills/own"));
	assert.equal(second, join(backup.dir, ".codex/skills/own"));
	assert.equal(readFileSync(join(second, "SKILL.md"), "utf8"), "original");
});

test("backups sit under the run's time, and a second run in the same millisecond gets its own", () => {
	const now = () => new Date("2026-01-02T03:04:05.006Z");
	const { s, ctx, backup } = box({ now });
	const file = s.write(SETTINGS, "a");
	const second = createBackup(ctx);
	assert.equal(backup.dir, null);
	assert.ok(!existsSync(s.path(".creedify")));
	assert.equal(backup.file(file), join(backup.dir, SETTINGS));
	second.file(file);
	const stamp = "2026-01-02T03-04-05.006Z";
	assert.equal(backup.dir, s.path(".creedify/backups", stamp));
	assert.equal(second.dir, s.path(".creedify/backups", `${stamp}-1`));
	assert.equal(modeOf(s.path(".creedify")), 0o700);
	assert.equal(modeOf(backup.dir), 0o700);
});

test("a folder backup keeps bytes, modes and links, and follows none", () => {
	const { s, backup, linkTo } = box();
	const skill = ".claude/skills/own";
	const bytes = Buffer.from([0, 255, 10, 13]);
	s.write(`${skill}/deep/data.bin`, bytes);
	chmodSync(s.path(skill, "deep"), 0o750);
	s.write(`${skill}/run.sh`, "#!/bin/sh\n");
	chmodSync(s.path(skill, "run.sh"), 0o751);
	s.write(`${skill}/references/design-tokens.md`, "colours");
	s.write("elsewhere/inner", "not part of the skill");
	linkTo("elsewhere", `${skill}/out`);
	symlinkSync("run.sh", s.path(skill, "near"));
	symlinkSync("gone", s.path(skill, "dangling"));

	const copy = backup.folder(s.path(skill));
	assert.equal(copy, join(backup.dir, skill));
	assert.deepEqual(readFileSync(join(copy, "deep/data.bin")), bytes);
	assert.equal(modeOf(join(copy, "run.sh")), 0o751);
	assert.equal(modeOf(join(copy, "deep")), 0o750);
	for (const name of ["out", "near", "dangling"]) {
		assert.ok(lstatSync(join(copy, name)).isSymbolicLink(), name);
		assert.equal(
			readlinkSync(join(copy, name)),
			readlinkSync(s.path(skill, name)),
		);
	}
	writeFileSync(s.path(skill, "run.sh"), "changed");
	assert.equal(backup.folder(s.path(skill)), copy);
	assert.equal(readFileSync(join(copy, "run.sh"), "utf8"), "#!/bin/sh\n");
	assert.equal(backup.folder(s.path(".claude/skills/absent")), null);
});

test("a folder that is itself a link is kept as a link", () => {
	const { s, backup, linkTo } = box();
	s.write("elsewhere/SKILL.md", "theirs");
	const link = linkTo("elsewhere", ".claude/skills/linked");
	const copy = backup.folder(link);
	assert.equal(readlinkSync(copy), s.path("elsewhere"));
});

test("a folder holding a credential file is not copied at all", () => {
	const secondNameOf = (secret) => (s) => {
		s.write(secret, "marker");
		linkSync(s.path(secret), s.path(".claude/skills/own/x.md"));
	};
	for (const plant of [
		(s) => s.write(".claude/skills/own/auth.json", "marker"),
		(s) => s.write(".claude/skills/own/deep/.Credentials.JSON", "marker"),
		secondNameOf(".claude.json"),
		secondNameOf(".netrc"),
	]) {
		const { s, backup } = box();
		s.write(".claude/skills/own/SKILL.md", "text");
		plant(s);
		assert.throws(
			() => backup.folder(s.path(".claude/skills/own")),
			ProtectedFileError,
		);
		assert.equal(backup.dir, null);
		assert.ok(!existsSync(s.path(".creedify")));
	}
});

test("a folder holding what may be a token is not copied at all", () => {
	for (const inside of [
		"credentials.json",
		"token.json",
		"client_secret.json",
		"deep/OAuth.yaml",
		"secrets/key.json",
		"deep/Secrets/notes.md",
		"token.txt",
		"credentials.txt",
		"deep/Client_Secret.TXT",
		".env",
		"deep/.ENV.Production",
		".env.md",
		"server.pem",
		"deep/Server.KEY",
		"client.p12",
		"client.pfx",
		"id_rsa",
		"id_dsa",
		"id_ecdsa",
		"deep/ID_ED25519",
		".npmrc",
		".netrc",
		".pgpass",
	]) {
		const { s, backup } = box();
		s.write(".claude/skills/own/SKILL.md", "text");
		s.write(`.claude/skills/own/${inside}`, "marker");
		assert.throws(
			() => backup.folder(s.path(".claude/skills/own")),
			(error) =>
				error instanceof ProtectedFileError &&
				error.message.startsWith(`~/.claude/skills/own/${inside} `) &&
				!error.message.includes(s.home),
			inside,
		);
		assert.equal(backup.dir, null);
		assert.ok(!existsSync(s.path(".creedify")));
	}
});

test("a link under a secrets folder stops the copy, and one named for a token does not", () => {
	const { s, backup } = box();
	s.write(".claude/skills/a/SKILL.md", "text");
	symlinkSync("gone", s.path(".claude/skills/a/token.json"));
	assert.ok(backup.folder(s.path(".claude/skills/a")));
	mkdirSync(s.path(".claude/skills/b/secrets"), { recursive: true });
	symlinkSync("gone", s.path(".claude/skills/b/secrets/k"));
	assert.throws(
		() => backup.folder(s.path(".claude/skills/b")),
		ProtectedFileError,
	);
});

function assertCopied(names) {
	const { s, backup } = box();
	for (const name of names) s.write(`.claude/skills/own/${name}`, "text");
	const copy = backup.folder(s.path(".claude/skills/own"));
	assert.deepEqual(readdirSync(copy).sort(), names.sort());
}

test("documents, styles and code are copied whatever their names say", () => {
	const names = "md mdx css scss html js mjs cjs ts tsx jsx py sh rb go rs"
		.split(" ")
		.map((extension) => `token.${extension}`);
	assertCopied([...names, "design-tokens.md", "token_utils.py", "OAUTH.MD"]);
});

test("example environment files, public keys and near names are copied", () => {
	assertCopied([
		"notes.txt",
		".env.example",
		".env.sample",
		".Env.Template",
		".environment",
		"monkey",
		"id_rsa.pub",
		"npmrc.md",
	]);
});

const SHIPPED_ENV = "evals/fixtures/envconf/.env";

// A skill that itself ships files which the name rules refuse.
function skillBox() {
	const { s, backup } = box();
	const files = ["SKILL.md", SHIPPED_ENV, "secrets/sample.json"];
	for (const name of files) s.write(`.claude/skills/own/${name}`, name);
	return {
		s,
		backup,
		files,
		skill: s.path(".claude/skills/own"),
		ships: (path) => files.includes(path),
	};
}

test("files that a skill ships are copied whatever their names say", () => {
	const { backup, files, skill, ships } = skillBox();
	assert.throws(() => backup.folder(skill), ProtectedFileError);
	const copy = backup.folder(skill, { ships });
	for (const name of files) {
		assert.equal(readFileSync(join(copy, name), "utf8"), name);
	}
	assert.equal(backup.folder(skill), copy);
	assert.equal(backup.folder(skill, { ships: () => false }), copy);
});

test("a file that a skill does not ship is refused beside those it does", () => {
	for (const extra of [
		".env",
		"evals/fixtures/.env",
		`${SHIPPED_ENV}.local`,
		"secrets/mine.json",
	]) {
		const { s, backup, skill, ships } = skillBox();
		s.write(`.claude/skills/own/${extra}`, "marker");
		assert.throws(
			() => backup.folder(skill, { ships }),
			(error) =>
				error instanceof ProtectedFileError &&
				error.message.startsWith(`~/.claude/skills/own/${extra} `),
			extra,
		);
		assert.equal(backup.dir, null);
	}
});

test("a shipped path that leads to a known credential file is refused", () => {
	for (const link of [linkSync, symlinkSync]) {
		for (const secret of [".claude.json", ".netrc"]) {
			const { s, backup, skill, ships } = skillBox();
			s.write(secret, "marker");
			rmSync(join(skill, SHIPPED_ENV));
			link(s.path(secret), join(skill, SHIPPED_ENV));
			assert.throws(
				() => backup.folder(skill, { ships }),
				(error) =>
					error instanceof ProtectedFileError &&
					error.message.startsWith(`~/.claude/skills/own/${SHIPPED_ENV} `),
				`${link.name} ${secret}`,
			);
			assert.equal(backup.dir, null);
		}
	}
});

test("the folder's own path is never taken for a shipped file", () => {
	const { s, backup } = box();
	const path = s.write(".claude/skills/token", "marker");
	assert.throws(
		() => backup.folder(path, { ships: () => true }),
		ProtectedFileError,
	);
});

test("a symlinked settings file stays a link and its target is updated", () => {
	const { s, write, kept, linkTo } = box();
	s.write("dotfiles/settings.json", "old");
	chmodSync(s.path("dotfiles/settings.json"), 0o640);
	const link = linkTo("dotfiles/settings.json", SETTINGS);
	write(link, "new");
	assert.ok(lstatSync(link).isSymbolicLink());
	assert.equal(s.read("dotfiles/settings.json"), "new");
	assert.equal(modeOf(link), 0o640);
	assert.equal(kept(SETTINGS), "old");
	assert.deepEqual(readdirSync(s.path("dotfiles")), ["settings.json"]);
});

test("a new file is marked created and keeps mode 0600 under .claude and .codex", () => {
	const { s, ctx, write } = box();
	s.write("open.json", "{}");
	const mask = process.umask(0o022);
	try {
		for (const rel of [
			SETTINGS,
			".codex/deep/er/config.toml",
			".creedify/rules/own.json",
		]) {
			write(s.path(rel), "x");
			assert.equal(modeOf(s.path(rel)), 0o600, rel);
			assert.deepEqual(openRecord(ctx).data.files[rel], {
				created: true,
				containers: [],
			});
		}
		write(s.path(".gemini/AGENTS.md"), "x");
		assert.equal(modeOf(s.path(".gemini/AGENTS.md")), 0o644);
		write(s.path("open.json"), "x");
		assert.equal(openRecord(ctx).data.files["open.json"].created, false);
	} finally {
		process.umask(mask);
	}
	assert.equal(modeOf(s.path(".creedify")), 0o700);
});

test("a file stays marked created over later writes", () => {
	const { s, ctx, store, write } = box();
	const file = s.path(SETTINGS);
	write(file, "one");
	store.data.files[SETTINGS].containers.push(["hooks"]);
	store.save();
	write(file, "two");
	assert.deepEqual(openRecord(ctx).data.files[SETTINGS], {
		created: true,
		containers: [["hooks"]],
	});
});

test("a file is marked created before it is written", { skip: asRoot }, () => {
	const { s, ctx, write } = box();
	chmodSync(s.path(".claude"), 0o500);
	try {
		assert.throws(() => write(s.path(SETTINGS), "x"), FileError);
		assert.equal(openRecord(ctx).data.files[SETTINGS].created, true);
	} finally {
		chmodSync(s.path(".claude"), 0o700);
	}
});

test("deleting removes the file, keeps a copy, and never removes the user's link", () => {
	const { s, ctx, write, kept, linkTo, backup } = box();
	write(s.path(".claude/made.json"), "made");
	write(s.path(".claude/made.json"), null);
	assert.ok(!existsSync(s.path(".claude/made.json")));
	assert.deepEqual(openRecord(ctx).data.files, {});

	s.write("dotfiles/settings.json", "old");
	const link = linkTo("dotfiles/settings.json", SETTINGS);
	write(link, null);
	assert.ok(lstatSync(link).isSymbolicLink());
	assert.ok(!existsSync(s.path("dotfiles/settings.json")));
	assert.equal(kept(SETTINGS), "old");

	const dir = backup.dir;
	write(s.path(".claude/never.json"), null);
	assert.equal(backup.dir, dir);
});

test("protected files are refused through links, before any read", () => {
	const { s, ctx, store, backup, linkTo } = box();
	for (const secret of SECRETS) {
		s.write(secret, "marker");
		chmodSync(s.path(secret), 0o000); // opening it would give EACCES, not ProtectedFileError
		const link = linkTo(secret);
		for (const path of [s.path(secret), link, linkTo(link)])
			for (const act of [
				readManaged,
				(c, f) => backup.file(f),
				(c, f) => writeManaged(c, store, backup, f, "x"),
				(c, f) => writeManaged(c, store, backup, f, null),
			])
				assert.throws(() => act(ctx, path), ProtectedFileError);
		assert.ok(existsSync(s.path(secret)));
	}
	assert.equal(backup.dir, null);
	assert.ok(!existsSync(s.path(".creedify")));
	s.write("dotfiles/settings.json", "{}");
	assert.equal(
		readManaged(ctx, linkTo("dotfiles/settings.json", "links/ordinary.json")),
		"{}",
	);
});

test("a protected name in the middle of a chain of links is refused", () => {
	const { s, ctx, write, linkTo } = box();
	for (const [from, middle, end] of [
		["a.json", ".gemini/oauth_creds.json", "dotfiles/g.json"],
		["b.json", "secrets/k.json", "vault/k.json"],
		["config.toml", ".codex/auth.json", "dotfiles/codex-login"],
	]) {
		linkTo(end, middle);
		const path = linkTo(middle, `.claude/${from}`);
		assert.throws(() => readManaged(ctx, path), ProtectedFileError, middle);
		assert.throws(() => write(path, "x"), ProtectedFileError, middle);
		assert.ok(!existsSync(s.path(end)), middle);
	}
});

test("a second name of any known credential file is refused", () => {
	const { s, ctx } = box();
	for (const [i, secret] of [
		".claude.json",
		".claude/.credentials.json",
		".codex/auth.json",
		".codex/.credentials.json",
		".codex/secrets/gateway_oauth.json",
		".gemini/oauth_creds.json",
		".gemini/mcp-oauth-tokens.json",
		".gemini/a2a-oauth-tokens.json",
		".gemini/gemini-credentials.json",
		".npmrc",
		".netrc",
		".pgpass",
		".ssh/id_rsa",
		".ssh/id_dsa",
		".ssh/id_ecdsa",
		".ssh/id_ed25519",
	].entries()) {
		s.write(secret, "marker");
		const other = s.path(`second-${i}.json`);
		linkSync(s.path(secret), other);
		assert.throws(() => readManaged(ctx, other), ProtectedFileError, secret);
	}
});

test("protected files are refused through folders, dangling links and second names", () => {
	const { s, ctx, linkTo } = box();
	const refused = (path) =>
		assert.throws(
			() => readManaged(ctx, path),
			(error) =>
				error instanceof ProtectedFileError && !error.message.includes(s.home),
			path,
		);

	// Nothing is there yet, so only the name can tell.
	refused(linkTo(".codex/auth.json"));
	refused(linkTo(linkTo(".codex/auth.json")));
	symlinkSync("../.codex/auth.json", s.path(".claude/relative.json"));
	refused(s.path(".claude/relative.json"));

	s.write(".codex/auth.json", "marker");
	const folder = linkTo(".codex", "linked-folder");
	refused(join(folder, "auth.json"));
	refused(linkTo(join(folder, "auth.json")));

	linkSync(s.path(".codex/auth.json"), s.path("second-name.json"));
	refused(s.path("second-name.json"));

	s.write("dotfiles/claude.json", "marker");
	linkTo("dotfiles/claude.json", ".claude.json");
	refused(s.path("dotfiles/claude.json"));
});

test("a loop of links is reported, not followed for ever", () => {
	const { s, ctx, linkTo } = box();
	symlinkSync(s.path("b.json"), s.path("a.json"));
	linkTo("a.json", "b.json");
	assert.throws(
		() => guardPath(ctx, s.path("a.json")),
		(error) =>
			error instanceof FileError &&
			/~\/a\.json.*links/.test(error.message) &&
			!error.message.includes(s.home),
	);
});

test("guardPath gives where a path leads", () => {
	const { s, ctx, linkTo } = box();
	const real = guardPath(ctx, s.path("dotfiles/settings.json"));
	s.write("dotfiles/settings.json", "{}");
	assert.equal(guardPath(ctx, linkTo(linkTo("dotfiles/settings.json"))), real);
	assert.equal(
		guardPath(ctx, join(linkTo("dotfiles", "d"), "new/file.json")),
		join(dirname(real), "new/file.json"),
	);
});

test("a file that is not UTF-8 text is refused by name", () => {
	const { s, ctx } = box();
	const file = s.write(SETTINGS, Buffer.from([0x7b, 0xff, 0x7d]));
	assert.throws(
		() => readManaged(ctx, file),
		(error) =>
			error instanceof FileError &&
			error.message === `~/${SETTINGS}: not UTF-8 text`,
	);
	assert.equal(readManaged(ctx, s.path("absent.json")), null);
	s.write("bom.json", "\uFEFF{}");
	assert.equal(readManaged(ctx, s.path("bom.json")), "\uFEFF{}");
});

test("a path is made relative to home, and one outside home is refused", () => {
	const { s, ctx } = box();
	assert.equal(homeRelative(ctx, s.path(SETTINGS)), SETTINGS);
	assert.throws(() => homeRelative(ctx, s.root), FileError);
});
