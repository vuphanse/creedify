import assert from "node:assert/strict";
import {
	chmodSync,
	existsSync,
	readdirSync,
	readFileSync,
	renameSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join, sep } from "node:path";
import { test } from "node:test";
import { scratchRepo, withVars } from "./helpers/git-env.mjs";
import { moduleUrl, startModule } from "./helpers/module-child.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

const CLIS = ["claude", "npm", "bun", "whisper", "ai-cortex", "shakespii"];
const GENERAL = [
	"shaping-product-goals",
	"shaping-specs",
	"diagnosing-bugs",
	"writing-implementation-plans",
	"anti-slop-comments",
	"repo-docs-maker",
	"mobile-design",
];
const BUNDLE = [
	"ai-whisper-ralph",
	"ai-whisper-sdd",
	"ai-whisper-workflow",
	"writing-implementation-plans",
];

const inside = (path, folder) =>
	path === folder || path.startsWith(folder + sep);

const run = (s, ...argv) => s.context().run(argv);

test("a sandbox is a home with the chosen agents and no real command in reach", () => {
	const s = sandbox();
	assert.deepEqual(readdirSync(s.home).sort(), [".claude", ".codex"]);
	const all = sandbox({ targets: ["claude", "codex", "antigravity"] });
	assert.ok(all.exists(".gemini/config"));
	assert.deepEqual(readdirSync(sandbox({ targets: [] }).home), []);

	for (const [box, present] of [
		[s, CLIS],
		[sandbox({ clis: [] }), []],
		[sandbox({ clis: ["npm"] }), ["npm"]],
	]) {
		const ctx = box.context();
		assert.equal(ctx.env.PATH, box.bin);
		for (const name of [...CLIS, "codex"]) {
			assert.equal(
				ctx.which(name),
				present.includes(name) ? join(box.bin, name) : null,
				name,
			);
		}
		// One at a time: the sh of Debian and Ubuntu looks at the first name only.
		const look = `for cmd in ${CLIS.join(" ")} codex; do command -v "$cmd"; done`;
		const found = ctx.run(["sh", "-c", look]);
		assert.deepEqual(
			found.stdout.split("\n").filter(Boolean),
			present.map((name) => join(box.bin, name)),
		);
	}
});

test("snapshot sees a changed byte, mode, inode and change time", () => {
	const s = sandbox();
	const rel = ".claude/a";
	const file = s.write(rel, "one");
	const then = new Date("2020-01-01T00:00:00Z");
	utimesSync(file, then, then);
	const changes = {
		byte: () => {
			writeFileSync(file, "two");
			utimesSync(file, then, then);
		},
		mode: () => chmodSync(file, 0o755),
		inode: () => {
			writeFileSync(`${file}.new`, "two", { mode: 0o755 });
			utimesSync(`${file}.new`, then, then);
			renameSync(`${file}.new`, file);
		},
		"change time": () => chmodSync(file, statSync(file).mode),
	};
	// Any change moves the change time, so each is checked in the field that must show it.
	const fields = { byte: 5, mode: 1, inode: 2, "change time": 3 };
	const entry = () => s.snapshot()[rel].split(" ");
	let last = entry();
	assert.deepEqual(entry(), last);
	for (const [what, change] of Object.entries(changes)) {
		change();
		const next = entry();
		assert.notEqual(next[fields[what]], last[fields[what]], what);
		last = next;
	}
	assert.equal(last[0], "file");
	assert.equal(last[4], String(BigInt(then.getTime()) * 1_000_000n));
});

test("snapshot can be narrowed to folders and reads past a closed file", () => {
	const s = sandbox();
	s.write(".claude/skills/kept/SKILL.md", "k");
	s.write(".claude/skills/other/SKILL.md", "o");
	s.write(".codex/auth.json", "{}");
	chmodSync(s.path(".codex/auth.json"), 0o000);
	assert.deepEqual(Object.keys(s.snapshot(["kept"])), [
		".claude/skills/kept",
		".claude/skills/kept/SKILL.md",
	]);
	assert.ok(s.snapshot()[".codex/auth.json"].startsWith("file "));
	assert.ok("." in s.snapshot());
});

test("write, read, json and exists work below home", () => {
	const s = sandbox();
	assert.equal(s.exists("a/b.json"), false);
	s.write("a/b.json", `{"x":1}`);
	assert.equal(s.read("a/b.json"), `{"x":1}`);
	assert.deepEqual(s.json("a/b.json"), { x: 1 });
	assert.equal(s.path("a", "b.json"), join(s.home, "a/b.json"));
	assert.ok(s.exists("a/b.json"));
});

test("stand-ins report versions and log their arguments and HOME", () => {
	const s = sandbox();
	assert.equal(run(s, "whisper", "--version").stdout, "0.24.0\n");
	assert.equal(run(s, "ai-cortex", "--version").stdout, "ai-cortex 0.20.0\n");
	assert.equal(run(s, "shakespii", "--version").stdout, "0.3.2\n");
	s.context().run(["shakespii", "--version"], { env: { HOME: s.root } });
	assert.deepEqual(s.calls("shakespii"), [
		{ cmd: "shakespii", args: ["--version"], home: s.home },
		{ cmd: "shakespii", args: ["--version"], home: s.root },
	]);
	assert.equal(s.calls().length, 4);
	assert.equal(sandbox().calls().length, 0);
	s.clearCalls();
	assert.deepEqual(s.calls(), []);

	const unknown = run(s, "ai-cortex", "memory", "list");
	assert.equal(unknown.code, 1);
	assert.match(unknown.stderr, /stand-in/);
});

test("the git stand-in logs and runs the real git", () => {
	const s = sandbox();
	const r = run(s, "git", "-C", s.corpus.dir, "rev-parse", "HEAD");
	assert.equal(r.stdout.trim(), s.corpus.head());
	assert.deepEqual(s.calls("git")[0].args.slice(2), ["rev-parse", "HEAD"]);
});

test("npm and bun install create the stand-in, at the newest release", () => {
	const s = sandbox({ clis: ["npm", "bun"] });
	s.setVersion("whisper", "0.23.0");
	for (const [argv, command, version] of [
		[["npm", "install", "-g", "ai-whisper"], "whisper", "0.24.0\n"],
		[["npm", "install", "-g", "ai-cortex"], "ai-cortex", "ai-cortex 0.20.0\n"],
		[["bun", "add", "-g", "shakespii"], "shakespii", "0.3.2\n"],
	]) {
		assert.equal(s.context().which(command), null);
		assert.equal(run(s, ...argv).code, 0);
		assert.equal(run(s, command, "--version").stdout, version);
	}
	s.setVersion("ai-cortex", "0.19.0");
	assert.equal(run(s, "ai-cortex", "--version").stdout, "ai-cortex 0.19.0\n");
	assert.equal(run(s, "npm", "install", "-g", "left-pad").code, 1);

	const root = run(s, "npm", "root", "-g").stdout.trim();
	assert.ok(inside(root, s.root) && !inside(root, s.home), root);
	assert.ok(existsSync(root));
});

const entries = (s) => s.json(".claude.json").mcpServers;

test("the claude stand-in refuses a duplicate name and a missing one", () => {
	const s = sandbox();
	s.write(".claude.json", `{"account":"kept","mcpServers":{"other":{}}}`);
	const add = (name, json, input) =>
		s
			.context()
			.run(["claude", "mcp", "add-json", "-s", "user", name, json], { input });
	const remove = (name) =>
		run(s, "claude", "mcp", "remove", "-s", "user", name);

	assert.equal(add("fx", `{"command":"fx"}`).code, 0);
	assert.deepEqual(entries(s), { other: {}, fx: { command: "fx", args: [] } });
	assert.equal(s.json(".claude.json").account, "kept");

	const again = add("fx", `{"command":"changed"}`);
	assert.equal(again.code, 1);
	assert.match(again.stderr, /already exists/);
	assert.equal(entries(s).fx.command, "fx");

	assert.equal(remove("fx").code, 0);
	assert.deepEqual(entries(s), { other: {} });
	const missing = remove("fx");
	assert.equal(missing.code, 1);
	assert.match(missing.stderr, /No MCP server named "fx"/);

	assert.equal(add("fx", "-", `{"command":"from-input"}`).code, 0);
	assert.equal(entries(s).fx.command, "from-input");
	s.env.CLAUDECODE = "1";
	const refused = add("in", "-", `{"command":"x"}`);
	assert.equal(refused.code, 1);
	assert.match(refused.stderr, /inside a Claude Code session/);
	assert.ok(!("in" in entries(s)));
});

const install = (s, target, env) =>
	s.context().run(["whisper", "skill", "install", "--target", target], { env });

test("the whisper stand-in writes its bundle under its own HOME, over what is there", () => {
	const s = sandbox();
	const staging = s.context().tmp();
	for (const [target, folder] of [
		["claude", ".claude/skills"],
		["codex", ".codex/skills"],
		["agy", ".gemini/config/skills"],
	]) {
		assert.equal(install(s, target, { HOME: staging }).code, 0);
		const skills = join(staging, folder);
		assert.deepEqual(readdirSync(skills).sort(), BUNDLE);
		const file = join(skills, "ai-whisper-sdd", "SKILL.md");
		assert.match(readFileSync(file, "utf8"), /0\.24\.0/);
		writeFileSync(file, "older");
		install(s, target, { HOME: staging });
		assert.match(readFileSync(file, "utf8"), /0\.24\.0/);
	}
	assert.deepEqual([...s.whisper.skills].sort(), BUNDLE);

	s.whisper.release("0.25.0");
	s.whisper.failAfterWrite = true;
	assert.equal(run(s, "whisper", "--version").stdout, "0.25.0\n");
	const failed = install(s, "claude", { HOME: staging });
	assert.equal(failed.code, 1);
	for (const name of BUNDLE) {
		const file = join(staging, ".claude/skills", name, "SKILL.md");
		assert.match(readFileSync(file, "utf8"), /0\.25\.0/);
	}
	s.assertClean();
});

test("a whisper run against the home being set up marks the sandbox", () => {
	const s = sandbox();
	const r = install(s, "claude");
	assert.notEqual(r.code, 0);
	assert.ok(!s.exists(".claude/skills"));
	assert.throws(() => s.assertClean(), /HOME/);
	// Cleared so that the mark this test provoked does not fail the file.
	s.forgiveViolation();
});

test("a mark left in a sandbox fails the test file", async () => {
	const child = startModule(`
import { sandbox } from ${JSON.stringify(moduleUrl("tests/helpers/sandbox.mjs"))};
const s = sandbox();
s.context().run(["whisper", "skill", "install", "--target", "claude"]);
`);
	const result = await child.done;
	assert.equal(result.code, 1, result.stderr);
	assert.match(result.stderr, /HOME/);
});

test("the corpus is a local repo with every kind of skill", () => {
	const s = sandbox();
	const names = readdirSync(s.corpus.path("skills")).sort();
	assert.deepEqual(
		names.filter((name) => name.startsWith("ai-14all-")).length,
		2,
	);
	assert.deepEqual(
		names.filter((name) => !name.startsWith("ai-14all-")),
		[
			...GENERAL,
			"authoring-skills",
			"using-shakespii",
			"ai-whisper-workflow",
			"ai-whisper-sdd",
		].sort(),
	);
	const nested = GENERAL.filter((name) =>
		readdirSync(s.corpus.path("skills", name), { withFileTypes: true }).some(
			(entry) => entry.isDirectory(),
		),
	);
	assert.ok(nested.length >= 2, `${nested}`);
	const script = s.corpus.path("skills/diagnosing-bugs/scripts/repro.sh");
	assert.equal(statSync(script).mode & 0o111, 0o111);

	const staging = s.context().tmp();
	install(s, "claude", { HOME: staging });
	for (const name of ["ai-whisper-workflow", "ai-whisper-sdd"]) {
		assert.notEqual(
			readFileSync(s.corpus.path("skills", name, "SKILL.md"), "utf8"),
			readFileSync(join(staging, ".claude/skills", name, "SKILL.md"), "utf8"),
		);
	}
	assert.equal(s.env.CREEDIFY_SKILLS_REPO, s.corpus.url);
});

test("a corpus commit moves the head and stays in its own sandbox", () => {
	const s = sandbox();
	const other = sandbox();
	const before = s.corpus.head();
	const next = s.corpus.commit("shaping-specs", {
		"SKILL.md": "changed\n",
		"notes/new.md": "new\n",
	});
	assert.notEqual(next, before);
	assert.equal(s.corpus.head(), next);
	s.corpus.commit("shaping-specs", { "notes/new.md": null });
	assert.ok(!existsSync(s.corpus.path("skills/shaping-specs/notes/new.md")));
	assert.equal(other.corpus.head(), before);

	const clone = join(s.context().tmp(), "clone");
	const r = run(s, "git", "clone", "--depth", "1", s.corpus.url, clone);
	assert.equal(r.code, 0, r.stderr);
	assert.equal(r.stderr.includes("warning"), false, r.stderr);
	assert.equal(
		readFileSync(join(clone, "skills/shaping-specs/SKILL.md"), "utf8"),
		"changed\n",
	);
	const email = run(s, "git", "-C", s.corpus.dir, "log", "-1", "--format=%ae");
	assert.match(email.stdout, /@example\.com$/m);
});

test("git variables from a hook do not turn the corpus on the repo they name", async () => {
	const repo = scratchRepo();
	const before = repo.contents();
	// A process of its own, so that the corpus is first built with the variables set.
	const child = withVars(repo.hookVars, () =>
		startModule(`
import { sandbox } from ${JSON.stringify(moduleUrl("tests/helpers/sandbox.mjs"))};
const s = sandbox();
const first = s.corpus.head();
s.corpus.commit("shaping-specs", { "SKILL.md": "changed" });
process.stdout.write(String(first !== s.corpus.head()) + "\\n");
`),
	);
	const result = await child.done;
	assert.deepEqual(repo.contents(), before);
	assert.equal(result.code, 0, result.stderr);
	assert.equal(result.stdout, "true\n");
});

test("run calls main in-process and returns what it printed", async () => {
	const s = sandbox();
	const r = await s.run(["remove", "--yes"]);
	assert.equal(r.code, 0);
	assert.match(r.out, /Nothing is installed/);
	assert.deepEqual(r.asked, []);
	assert.equal(r.plan, null);
});

test("the scripted prompter answers what it was told and no more", async () => {
	const s = sandbox();
	const items = [
		{ id: "a", label: "A", ticked: true },
		{ id: "b", label: "B", ticked: false },
	];
	const list = { name: "parts", title: "Parts", items };
	const q = { id: "key:claude:x", type: "key", options: [] };

	const plain = s.prompter();
	assert.deepEqual(await plain.checklist(list), ["a"]);
	assert.equal(await plain.confirm("Apply?"), true);
	await assert.rejects(plain.choose(q), /key:claude:x/);
	assert.deepEqual(
		plain.asked.map((entry) => entry.type),
		["checklist", "confirm", "key"],
	);
	assert.deepEqual(plain.asked[0].items, items);

	const told = s.prompter([], {
		parts: ["b"],
		confirm: false,
		"key:claude:x": "ours",
	});
	assert.deepEqual(await told.checklist(list), ["b"]);
	assert.equal(await told.confirm("Apply?"), false);
	assert.equal(await told.choose(q), "ours");

	const yes = s.prompter(["--yes"], { "key:claude:x": "ours" });
	await assert.rejects(yes.checklist(list), /--yes/);
	await assert.rejects(yes.confirm("Apply?"), /--yes/);
	await assert.rejects(yes.choose(q), /--yes/);
	// A test must see the prompt even when the code under test swallows the error.
	assert.deepEqual(
		yes.asked.map((entry) => entry.type),
		["checklist", "confirm", "key"],
	);
	assert.match(yes.failure.message, /--yes/);
});

test("parts are copied for the sandbox and can be edited between runs", () => {
	const s = sandbox({ parts: "real" });
	const made = s.write("src/fx/part.json", `{"id":"fx","label":"old"}`);
	assert.ok(existsSync(made));
	s.partsSource = s.path("src");
	s.editPart("fx", (part) => (part.label = "new"));
	assert.ok(inside(s.partsDir, s.root) && !inside(s.partsDir, s.home));
	assert.equal(
		JSON.parse(readFileSync(join(s.partsDir, "fx/part.json"), "utf8")).label,
		"new",
	);
	assert.equal(s.json("src/fx/part.json").label, "old");
	assert.throws(() => sandbox({ parts: "nope" }), /nope/);
});
