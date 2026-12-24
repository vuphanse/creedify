// The real parts: what gets ticked, fetched and installed, one choice of parts at a time.
import assert from "node:assert/strict";
import {
	existsSync,
	lstatSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { previewText } from "../src/report.mjs";
import { isInside } from "./helpers/bundle-cases.mjs";
import { STATE } from "./helpers/install.mjs";
import {
	AGENTS,
	corpusFetch,
	livedInHome,
	realSandbox,
	SEVEN,
	SKILL_FOLDERS,
} from "./helpers/lived-in.mjs";
import { repoRoot } from "./helpers/test-paths.mjs";

const PARTS = [
	"general-skills",
	"shakespii",
	"ai-whisper",
	"ai-cortex",
	"phingoo",
	"working-setup",
];
const PART_CLIS = ["whisper", "ai-cortex", "shakespii"];
// Without the parts' own CLIs, so that a run has to install them.
const MANAGERS = ["claude", "npm", "bun"];

// Every file of a folder by its path in it, with what a copy must keep.
const filesIn = (folder) =>
	Object.fromEntries(
		readdirSync(folder, { recursive: true })
			.filter((name) => !lstatSync(join(folder, name)).isDirectory())
			.sort()
			.map((name) => {
				const file = join(folder, name);
				const runnable = (lstatSync(file).mode & 0o100) !== 0;
				return [name, [readFileSync(file, "utf8"), runnable]];
			}),
	);

const isInstall = ({ cmd, args }) =>
	(cmd === "npm" && args[0] === "install") ||
	(cmd === "bun" && args[0] === "add");

test("first run ticks all six parts", async () => {
	const s = realSandbox();
	const r = await s.run([], { confirm: false });
	assert.deepEqual(
		r.asked[1].items.map((i) => [i.id, i.ticked]),
		PARTS.map((id) => [id, true]),
	);
});

test("scripted general install never prompts", async () => {
	const s = realSandbox();
	const r = await s.run([
		...["--parts", "general-skills"],
		...["--targets", "claude", "--yes"],
	]);
	assert.equal(r.code, 0, r.out);
	assert.deepEqual(r.asked, []);
	assert.ok(s.exists(".claude/skills/shaping-specs/SKILL.md"));
});

test("dry run of every part leaves the home folder untouched", async () => {
	for (const [clis, flags] of [
		[undefined, []],
		[MANAGERS, ["--install-clis"]],
	]) {
		const s = livedInHome(realSandbox(clis && { clis }));
		// The commands that are only asked something are often Node's too.
		s.env.NODE_COMPILE_CACHE = s.path(".cache", "node");
		const before = s.snapshot();
		const r = await s.run(["--dry-run", "--yes", ...flags]);
		assert.equal(r.code, 0, r.out);
		assert.deepEqual(s.snapshot(), before);
		assert.match(r.out, /^Changes:$/m);
		for (const id of PARTS)
			assert.match(r.out, new RegExp(`\\(${id}\\)$`, "m"));
		assert.deepEqual(s.calls().filter(isInstall), []);
		assert.deepEqual(s.calls("claude"), []);
	}
});

test("general-skills copies all seven to both agents", async () => {
	const s = realSandbox();
	const r = await s.run([
		...["--parts", "general-skills"],
		...["--targets", "claude,codex", "--yes"],
	]);
	assert.equal(r.code, 0, r.out);
	for (const dir of [".claude/skills", ".codex/skills"]) {
		assert.deepEqual(readdirSync(s.path(dir)).sort(), [...SEVEN].sort());
		for (const name of SEVEN) {
			assert.deepEqual(
				filesIn(s.path(dir, name)),
				filesIn(s.corpus.path("skills", name)),
			);
		}
	}
});

test("unticked ai-whisper installs none of its skills", async () => {
	const s = realSandbox();
	const others = PARTS.filter((id) => id !== "ai-whisper");
	const r = await s.run(["--parts", others.join(), "--yes"]);
	assert.equal(r.code, 0, r.out);
	for (const agent of AGENTS) {
		const names = readdirSync(s.path(SKILL_FOLDERS[agent]));
		assert.ok(names.includes("shaping-specs"));
		assert.deepEqual(
			names.filter((name) => name.startsWith("ai-whisper-")),
			[],
		);
		assert.deepEqual(
			filesIn(s.path(SKILL_FOLDERS[agent], "writing-implementation-plans")),
			filesIn(s.corpus.path("skills", "writing-implementation-plans")),
		);
	}
	assert.deepEqual(s.calls("whisper"), []);
});

test("declining the shakespii CLI skips the whole part", async () => {
	const s = realSandbox({ clis: MANAGERS });
	const r = await s.run(["--parts", "shakespii", "--targets", "claude"], {
		"cli:-:shakespii": "no",
	});
	assert.equal(r.code, 0, r.out);
	assert.deepEqual(
		r.asked.map(({ type, location }) => [type, location]),
		[["cli", "shakespii"]],
	);
	assert.deepEqual(s.calls("bun"), []);
	for (const name of ["authoring-skills", "using-shakespii"]) {
		assert.ok(!s.exists(`.claude/skills/${name}`), name);
	}
	assert.match(r.out, /^ {2}shakespii: it needs shakespii/m);
});

test("built-in install commands", async () => {
	const s = realSandbox({ clis: MANAGERS });
	const r = await s.run(["--yes", "--install-clis"]);
	assert.equal(r.code, 0, r.out);
	assert.deepEqual(
		s
			.calls()
			.filter(isInstall)
			.map(({ cmd, args }) => [cmd, ...args].join(" ")),
		[
			// First, because what it supplies is known only once it is installed.
			"npm install -g ai-whisper",
			"bun add -g shakespii",
			"npm install -g ai-cortex",
		],
	);
	const { parts } = s.json(STATE);
	assert.deepEqual(
		["shakespii", "ai-whisper", "ai-cortex"].map((id) =>
			parts[id].uninstall.join(" "),
		),
		[
			"bun remove -g shakespii",
			"npm uninstall -g ai-whisper",
			"npm uninstall -g ai-cortex",
		],
	);
	for (const cli of PART_CLIS) {
		s.clearCalls();
		await s.run(["--yes", "--dry-run"]);
		assert.ok(
			s.calls(cli).some(({ args }) => args.join(" ") === "--version"),
			cli,
		);
	}
});

test("phingoo part shows the notice and fetches nothing but the corpus", async () => {
	for (const appIsThere of [true, false]) {
		const s = realSandbox();
		if (appIsThere) {
			s.write("Applications/Phingoo.app/Contents/Info.plist", "");
			s.write("Library/Application Support/Phingoo/mcp-port", "1");
		}
		const r = await s.run(["--parts", "phingoo", "--yes"]);
		assert.equal(r.code, 0, r.out);
		assert.match(previewText(r.plan), /phingoo\.app/);
		const isCorpusFetch = corpusFetch(s);
		assert.deepEqual(
			s.calls().filter((c) => !isCorpusFetch(c)),
			[],
		);
		assert.equal(s.json(STATE).corpusCommit, s.corpus.head());
		assert.ok(!r.plan.changes.some((c) => c.item?.kind === "mcp"));
		for (const agent of AGENTS) {
			assert.deepEqual(readdirSync(s.path(SKILL_FOLDERS[agent])).sort(), [
				"phingoo-fix-review",
				"phingoo-session-status",
			]);
		}
		assert.ok(!existsSync(s.path(".claude.json")));
	}
});

test("phingoo part says which agents the app registers its server with", async () => {
	const s = realSandbox();
	const registers = /registers its own MCP entry with Claude Code and Codex/;
	const lacksIt = /not.*with Antigravity.*no server/;
	for (const target of AGENTS) {
		const r = await s.run([
			...["--parts", "phingoo", "--targets", target],
			...["--dry-run", "--yes"],
		]);
		const notes = r.plan.notes.join("\n");
		assert.match(notes, registers);
		assert.equal(lacksIt.test(notes), target === "antigravity", notes);
	}
});

test("the repo link points at the clone", async () => {
	const s = realSandbox();
	const r = await s.run(["--parts", "working-setup", "--yes"]);
	assert.equal(r.code, 0, r.out);
	assert.equal(
		realpathSync(readlinkSync(s.path(".creedify/repo"))),
		realpathSync(repoRoot),
	);
	assert.ok(!isInside(realpathSync(s.path(".creedify/repo")), s.home));
});
