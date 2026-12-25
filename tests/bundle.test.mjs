// Skills that a CLI's own command writes, into an empty folder that is not anyone's home.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import { test } from "node:test";
import { BundleError, stageBundle } from "../src/bundle.mjs";
import { loadParts } from "../src/definitions.mjs";
import { bundleCases, isInside, skillTrees } from "./helpers/bundle-cases.mjs";
import { items, questions, skillId, STATE } from "./helpers/install.mjs";
import { SKILL_FOLDERS } from "./helpers/lived-in.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { STAND_INS } from "./helpers/stubs/box.mjs";

const cliBox = (options) => sandbox({ parts: "fixture-cli", ...options });
const noWhisper = () =>
	cliBox({ clis: STAND_INS.filter((cmd) => cmd !== "whisper") });
const skill = (name) => `.claude/skills/${name}/SKILL.md`;
const BUNDLE = ["--parts", "fx-bundle", "--targets", "claude"];
const BOTH = ["--parts", "fx-plain,fx-bundle", "--targets", "claude"];
const CLI = "cli:-:whisper";

bundleCases({ parts: "fixture-cli", id: "fx-bundle" });

test("a bundle with no skills is a failure", async () => {
	const s = cliBox();
	s.whisper.emptyBundle = true;
	const r = await s.run([...BOTH, "--yes"]);
	assert.equal(r.code, 1, r.out);
	assert.match(r.out, /fx-bundle: .*no skill/);
	assert.ok(s.exists(skill("shaping-specs")));
	assert.equal(s.json(STATE).parts["fx-bundle"], undefined);
});

test("a skill written elsewhere under HOME fails with the folder it belongs in", () => {
	const s = cliBox();
	const write = `
		const { mkdirSync, writeFileSync } = require("node:fs");
		const folder = process.env.HOME + "/skills/x";
		mkdirSync(folder, { recursive: true });
		writeFileSync(folder + "/SKILL.md", "x");
	`;
	s.editPart("fx-bundle", (part) => {
		delete part.cli;
		part.skillCommand.run = ["node", "-e", write, "{target}"];
	});
	const ctx = s.context();
	const part = loadParts(ctx, []).find(({ id }) => id === "fx-bundle");
	for (const [target, folder] of Object.entries(SKILL_FOLDERS)) {
		assert.throws(
			() => stageBundle(ctx, part, [target]),
			(error) =>
				error instanceof BundleError &&
				error.message.endsWith(
					` wrote no skill to ${folder}/<name>/SKILL.md under its HOME`,
				),
		);
	}
	ctx.cleanup();
});

test("bundle skills come from the CLI, not the corpus", async () => {
	const s = cliBox();
	const r = await s.run([...BUNDLE, "--yes"]);
	assert.equal(r.code, 0, r.out);
	const text = s.read(skill("ai-whisper-sdd"));
	assert.match(text, /bundled with ai-whisper 0\.24\.0/);
	assert.doesNotMatch(text, /corpus mirror/);
	assert.match(
		s.read(".claude/skills/ai-whisper-workflow/references/phases.md"),
		/bundled/,
	);
	assert.deepEqual(
		items(s, "skill").map((item) => item.source),
		["bundle", "bundle", "bundle", "bundle"],
	);
});

test("bundle conflicts found after an in-run install wait for the next run", async () => {
	const s = noWhisper();
	s.write(skill("ai-whisper-sdd"), "mine\n");
	const before = s.snapshot(["ai-whisper-sdd"]);
	const r = await s.run(BUNDLE, { [CLI]: "yes" });
	assert.equal(r.code, 0, r.out);
	assert.match(r.asked.at(-1).shown, /only after the install/);
	assert.deepEqual(
		questions(r).map((q) => q.type),
		["cli"],
	);
	assert.deepEqual(s.snapshot(["ai-whisper-sdd"]), before);
	assert.match(r.out, /ai-whisper-sdd: .*run \.\/install\.sh again to answer/);
	assert.match(s.read(skill("ai-whisper-ralph")), /bundled/);

	const next = await s.run(BUNDLE, { [skillId("ai-whisper-sdd")]: "replace" });
	assert.equal(next.code, 0, next.out);
	assert.deepEqual(
		questions(next).map((q) => q.id),
		[skillId("ai-whisper-sdd")],
	);
	assert.match(s.read(skill("ai-whisper-sdd")), /bundled/);
});

test("a bundle that fails after an in-run install is not used", async () => {
	const s = noWhisper();
	s.whisper.failAfterWrite = true;
	const r = await s.run([...BOTH, "--yes", "--install-clis"]);
	assert.equal(r.code, 1, r.out);
	assert.match(r.out, /fx-bundle: .*skill install.*failed/);
	const { claude, ...others } = skillTrees(s);
	assert.ok(claude[skill("shaping-specs")]);
	assert.ok(!Object.keys(claude).some((rel) => rel.includes("ai-whisper-")));
	for (const [agent, tree] of Object.entries(others)) {
		assert.deepEqual(tree, {}, agent);
	}
	assert.equal(s.json(STATE).commands.length, 1);
	assert.equal(s.json(STATE).parts["fx-bundle"], undefined);
});

test("a dry run stages the bundle and writes nothing", async () => {
	const s = cliBox();
	const before = s.snapshot();
	const r = await s.run([...BUNDLE, "--dry-run", "--yes"]);
	assert.equal(r.code, 0, r.out);
	assert.match(r.out, /ai-whisper-sdd: copy the skill/);
	assert.equal(s.whisper.runs().length, 1);
	assert.deepEqual(s.snapshot(), before);
});

test("the skill command is given no way back to the home", async () => {
	const s = cliBox({ targets: ["claude", "codex", "antigravity"] });
	Object.assign(s.env, {
		CLAUDE_CONFIG_DIR: s.path(".claude"),
		CODEX_HOME: s.path(".codex"),
		GEMINI_CLI_HOME: s.home,
		XDG_CONFIG_HOME: `${s.root}/elsewhere`,
		XDG_DATA_HOME: s.path(".local/share"),
		SOME_AGENT_FOLDER: s.path(".codex"),
		PWD: s.home,
		UNRELATED: "kept",
	});
	const r = await s.run(["--parts", "fx-bundle", "--yes"]);
	assert.equal(r.code, 0, r.out);
	const runs = s.whisper.runs();
	assert.deepEqual(
		s.calls("whisper").flatMap((c) => (c.args[0] === "skill" ? c.args[3] : [])),
		["claude", "codex", "agy"],
	);
	// Each agent has an empty home of its own, in the one folder that goes with the run.
	assert.equal(new Set(runs.map(({ home }) => home)).size, 3);
	assert.equal(new Set(runs.map(({ home }) => dirname(home))).size, 1);
	assert.ok(!existsSync(dirname(runs[0].home)));
	for (const { home, cwd, env, held } of runs) {
		assert.deepEqual(held, []);
		assert.equal(cwd, home);
		assert.ok(!isInside(home, s.home));
		assert.equal(env.HOME, home);
		const leading = Object.entries(env).filter(
			([name, value]) => name !== "PATH" && value.includes(s.home),
		);
		assert.deepEqual(leading, []);
		assert.equal(env.XDG_CONFIG_HOME, undefined);
		assert.equal(env.UNRELATED, "kept");
	}
	for (const target of [".claude", ".codex", ".gemini/config"]) {
		assert.ok(s.exists(`${target}/skills/ai-whisper-sdd/SKILL.md`));
	}
});

test("every staging starts from an empty folder, also after one failed", () => {
	const s = cliBox();
	s.editPart("fx-plain", () => {});
	const ctx = s.context();
	const part = loadParts(ctx, []).find(({ id }) => id === "fx-bundle");
	s.whisper.failAfterWrite = true;
	assert.throws(() => stageBundle(ctx, part, ["claude"]), BundleError);
	s.whisper.failAfterWrite = false;
	const staged = stageBundle(ctx, part, ["claude"]);
	assert.deepEqual(
		[...staged.get("claude").keys()].sort(),
		[...s.whisper.skills].sort(),
	);
	const [first, second] = s.whisper.runs();
	assert.notEqual(second.home, first.home);
	assert.deepEqual(second.held, []);
	ctx.cleanup();
});

test("a staged skill that is a link is refused", async () => {
	const s = cliBox();
	s.whisper.linkedSkill = true;
	const r = await s.run([...BUNDLE, "--yes"]);
	assert.equal(r.code, 1, r.out);
	assert.match(r.out, /fx-bundle: .*linked/);
	assert.ok(!s.exists(".claude/skills"));
});

test("an upgrade in the run updates unedited skills and leaves edited ones", async () => {
	const s = cliBox();
	await s.run([...BUNDLE, "--yes"]);
	s.write(skill("ai-whisper-sdd"), "edited by hand\n");
	const before = s.snapshot(["ai-whisper-sdd"]);
	// The release forgets what is installed, so the old version is named after it.
	s.whisper.release("0.25.0");
	s.setVersion("whisper", "0.23.0");
	const r = await s.run([...BUNDLE, "--yes", "--install-clis"]);
	assert.equal(r.code, 0, r.out);
	assert.deepEqual(s.snapshot(["ai-whisper-sdd"]), before);
	assert.deepEqual(s.backupCopiesOf("ai-whisper-sdd"), []);
	assert.match(r.out, /ai-whisper-sdd: .*run \.\/install\.sh again to answer/);
	assert.match(s.read(skill("ai-whisper-ralph")), /0\.25\.0/);
});
