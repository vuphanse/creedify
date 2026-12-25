// The steps of a run: what is chosen, fetched, shown, asked and confirmed.
import assert from "node:assert/strict";
import { lstatSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import {
	CONFIG,
	installed,
	items,
	keyId,
	readJson,
	SETTINGS,
	STATE,
} from "./helpers/install.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { repoRoot } from "./helpers/test-paths.mjs";

const isClone = (call) => call.args.includes("clone");
const isInside = (path, folder) =>
	path === folder || path.startsWith(`${folder}/`);
const ORDER = "tests/fixtures/builtin/order.json";

test("first run ticks every detected target and every listed part", async () => {
	const s = sandbox();
	const r = await s.run([], { confirm: false });
	assert.deepEqual(
		r.asked[0].items.map((i) => [i.id, i.ticked]),
		[
			["claude", true],
			["codex", true],
		],
	);
	assert.deepEqual(
		r.asked[1].items.map((i) => [i.id, i.ticked]),
		readJson(ORDER).map((id) => [id, true]),
	);
});

test("every install run fetches the corpus outside home", async () => {
	const s = sandbox();
	// fx-settings takes nothing from the corpus.
	for (const flags of [["--dry-run"], []]) {
		s.clearCalls();
		const r = await s.run([
			...["--parts", "fx-settings", "--targets", "claude", "--yes"],
			...flags,
		]);
		assert.equal(r.code, 0, r.out);
		const clones = s.calls("git").filter(isClone);
		assert.equal(clones.length, 1);
		assert.ok(!isInside(clones[0].args.at(-1), s.home));
	}
	assert.equal(s.json(STATE).corpusCommit, s.corpus.head());
	assert.ok(s.exists(".creedify/cache/ai-skills/skills/shaping-specs"));
});

test("a failed fetch ends the run and changes nothing", async () => {
	const s = sandbox();
	const address = `file://${s.root}/no-such-repo`;
	s.env.CREEDIFY_SKILLS_REPO = address;
	const before = s.snapshot();
	const r = await s.run(["--yes"]);
	assert.equal(r.code, 1);
	assert.ok(r.out.includes(address), r.out);
	assert.match(r.out, /fatal: .*no-such-repo/);
	assert.deepEqual(s.snapshot(), before);
});

test("questions come first and a declined preview writes nothing", async () => {
	const s = sandbox();
	s.write(SETTINGS, `{"effortLevel":"low"}`);
	const before = s.snapshot();
	const r = await s.run([], {
		[keyId("claude", "effortLevel")]: "ours",
		confirm: false,
	});
	assert.deepEqual(
		r.asked.map((entry) => entry.type),
		["checklist", "checklist", "key", "confirm"],
	);
	assert.match(r.asked.at(-1).shown, /effortLevel: "low" → "xhigh"/);
	assert.equal(r.code, 0);
	assert.match(r.out, /Nothing was changed\./);
	assert.deepEqual(s.snapshot(), before);
	assert.deepEqual(s.calls("claude"), []);
});

test("a dry run and an unchanged run write nothing", async () => {
	const fresh = sandbox();
	const before = fresh.snapshot();
	const dry = await fresh.run(["--dry-run", "--yes"]);
	assert.equal(dry.code, 0, dry.out);
	assert.match(dry.out, /shaping-specs/);
	assert.deepEqual(fresh.snapshot(), before);
	assert.deepEqual(fresh.calls("claude"), []);

	const s = await installed(readJson(ORDER).join(), {
		targets: "claude,codex",
	});
	// Another program writing a key of its own is no reason to ask anything.
	s.write(SETTINGS, JSON.stringify({ ...s.json(SETTINGS), theme: "dark" }));
	s.corpus.commit("mobile-design", { "SKILL.md": "not installed here\n" });
	const after = s.snapshot();
	// Without a confirm answer of its own the prompter would say yes.
	const again = await s.run([]);
	assert.equal(again.code, 0, again.out);
	assert.match(again.out, /^Nothing to change\.$/m);
	assert.deepEqual(
		again.asked.map((entry) => entry.type),
		["checklist", "checklist"],
	);
	assert.deepEqual(again.plan.changes, []);
	assert.deepEqual(s.snapshot(), after);
	assert.deepEqual(s.calls("claude"), []);
});

test("preview names skills, files with keys, and commands", async () => {
	const s = sandbox();
	const theirs = { command: "old", env: { API_KEY: "mark-theirs" } };
	s.write(".claude.json", JSON.stringify({ mcpServers: { fx: theirs } }));
	s.write(
		SETTINGS,
		JSON.stringify({ effortLevel: "low", env: { PLAIN: "mark-env" } }),
	);
	s.write(
		CONFIG,
		`model = "old"\napi_token = "mark-token"\nnotify = [\n  "mine", # why\n]\n\n[mcp_servers.fx]\ncommand = "old"\nargs = ["mark-arg"]\n`,
	);
	s.editPart("fx-mcp", (part) => {
		for (const { entry } of part.mcp) entry.env = { OURS: "mark-ours" };
	});
	s.editPart("fx-settings", (part) => {
		const add = (target, file, path, value) =>
			part.settings.push({ target, file, path, value });
		add("claude", "~/.claude/settings.json", ["env", "PLAIN"], "new");
		add("codex", "~/.codex/config.toml", ["api_token"], "t");
		add("codex", "~/.codex/config.toml", ["notify"], ["a".repeat(200)]);
	});
	const answers = {
		[keyId("claude", "effortLevel")]: "ours",
		[keyId("claude", "env", "PLAIN")]: "ours",
		[keyId("codex", "model")]: "ours",
		[keyId("codex", "api_token")]: "ours",
		[keyId("codex", "notify")]: "ours",
		"mcp:claude:fx": "ours",
		"mcp:codex:fx": "ours",
		confirm: false,
	};
	const r = await s.run([], answers);
	for (const text of [
		"~/.claude/skills/shaping-specs: copy the skill",
		"~/.codex/skills/diagnosing-bugs: copy the skill",
		"~/.claude/settings.json",
		`effortLevel: "low" → "xhigh"`,
		`permissions.ask: add "Bash(git tag:*)"`,
		"hooks.SessionStart",
		`model: "old" → "m"`,
		"run: claude mcp remove -s user fx",
		"run: claude mcp add-json -s user fx",
		"differs in: args, command, env",
		"~/.creedify/repo",
		"A higher effort raises usage.",
		"Comments in a value or MCP server of yours",
	]) {
		assert.ok(r.out.includes(text), `${text}\n---\n${r.out}`);
	}
	// What a person reads of a question: its text and the labels of its options.
	const read = questions(r).map(({ text, options }) => [text, options]);
	const shown = r.out + JSON.stringify(read);
	assert.doesNotMatch(shown, /mark-/);
	assert.ok(!r.out.includes("a".repeat(80)), "a long value is shortened");
});

const questions = (run) =>
	run.asked.filter((entry) => !["checklist", "confirm"].includes(entry.type));

test("report lists done, skipped and failed with reasons", async () => {
	const s = sandbox();
	s.write(SETTINGS, `{"effortLevel":"low"}`);
	s.write(CONFIG, `[[mcp_servers.fx]]\ncommand = "a"\n`);
	const r = await s.run([
		...["--parts", "fx-skills,fx-settings,fx-mcp", "--yes"],
		...["--targets", "claude,codex"],
	]);
	assert.equal(r.code, 1);
	const report = r.out.slice(r.out.indexOf("Done:"));
	const [done, rest] = report.split("Skipped:");
	const [skipped, failed] = rest.split("Failed:");
	assert.match(done, /fx-skills: .*shaping-specs/);
	assert.match(done, /fx-settings: .*model/);
	assert.match(skipped, /effortLevel.*kept yours.*asks again/);
	assert.match(failed, /fx-mcp: .*config\.toml.*array of tables/);
});

test("terminal rules", async () => {
	const s = sandbox();
	s.isTTY = false;
	const before = s.snapshot();
	const refused = await s.run(["--parts", "fx-skills"]);
	assert.equal(refused.code, 2);
	assert.match(refused.out, /no terminal.*--yes/);
	assert.deepEqual(refused.asked, []);
	assert.deepEqual(s.snapshot(), before);
	assert.equal((await s.run(["--dry-run"])).code, 2);

	const r = await s.run(["--parts", "fx-skills", "--yes"]);
	assert.equal(r.code, 0, r.out);
	assert.ok(s.exists(".claude/skills/shaping-specs/SKILL.md"));
});

test("selection errors change nothing", async () => {
	for (const [targets, argv, answers, code, message] of [
		[["claude"], ["--parts", "nope", "--yes"], {}, 2, /no part.*nope/],
		[["claude"], ["--targets", "vim", "--yes"], {}, 2, /no target.*vim/],
		[["claude"], ["--targets", "codex", "--yes"], {}, 2, /Codex.*not/],
		[[], ["--yes"], {}, 1, /none of .*Claude Code/i],
		// Said before any list is shown.
		[["claude"], ["--parts", "nope"], {}, 2, /no part.*nope/],
		[["claude"], [], { targets: [] }, 1, /no agent is ticked/i],
		[["claude"], [], { parts: [] }, 1, /no part is ticked/i],
	]) {
		const s = sandbox({ targets });
		const before = s.snapshot();
		const r = await s.run(argv, answers);
		assert.equal(r.code, code, r.out);
		assert.match(r.out, message);
		if (argv.includes("nope")) assert.deepEqual(r.asked, []);
		assert.deepEqual(s.snapshot(), before);
		assert.deepEqual(s.calls("git"), []);
	}
});

test("required parts are ticked too", async () => {
	for (const [argv, answers] of [
		[["--parts", "fx-requires", "--targets", "claude", "--yes"], {}],
		[[], { targets: ["claude"], parts: ["fx-requires"] }],
	]) {
		const s = sandbox();
		const r = await s.run(argv, answers);
		assert.equal(r.code, 0, r.out);
		assert.match(r.out, /fx-skills is ticked too.*fx-requires/);
		assert.ok(s.exists(".claude/skills/shaping-specs/SKILL.md"));
		assert.equal(s.json(SETTINGS).outputStyle, "plain");
		assert.deepEqual(Object.keys(s.json(STATE).parts).sort(), [
			"fx-requires",
			"fx-skills",
		]);
		assert.ok(!s.exists(".codex/skills"));
	}
});

test("a confirmed run records the parts and links the clone", async () => {
	const s = sandbox();
	const r = await s.run(["--yes"]);
	assert.equal(r.code, 0, r.out);
	assert.equal(readlinkSync(s.path(".creedify/repo")), resolve(repoRoot));
	const record = s.json(STATE);
	assert.equal(record.link, resolve(repoRoot));
	assert.deepEqual(record.knownParts, readJson(ORDER));
	assert.deepEqual(record.parts["fx-requires"], {
		label: "Fixture dependant",
		source: resolve(s.partsDir, "fx-requires"),
		targets: ["claude", "codex"],
		requires: ["fx-skills"],
		uninstall: null,
		rules: [],
		extra: false,
		corpusSkills: [],
	});
	assert.ok(items(s).every((item) => item.status === "done" && item.origin));
	assert.deepEqual(
		record.commands.map((command) => command.argv.slice(0, 3)),
		[["claude", "mcp", "add-json"]],
	);
});

test("a link that leads elsewhere is put right", async () => {
	const s = await installed("fx-skills");
	rmSync(s.path(".creedify/repo"));
	symlinkSync(s.root, s.path(".creedify/repo"));
	const r = await s.run(["--parts", "fx-skills", "--targets", "claude"]);
	assert.equal(r.code, 0, r.out);
	assert.match(r.asked.at(-1).shown, /~\/\.creedify\/repo: link to/);
	assert.equal(readlinkSync(s.path(".creedify/repo")), resolve(repoRoot));
});

test("Antigravity gets its skills, entry and block in its own places", async () => {
	const s = sandbox({ targets: ["antigravity"] });
	const r = await s.run(["--yes"]);
	assert.equal(r.code, 0, r.out);
	assert.ok(s.exists(".gemini/config/skills/shaping-specs/SKILL.md"));
	assert.deepEqual(s.json(".gemini/config/mcp_config.json").mcpServers.fx, {
		command: "fx",
		args: ["mcp"],
	});
	assert.match(s.read(".gemini/AGENTS.md"), /BEGIN PERSONAL-PREFERENCES/);
	// fx-requires has a setting for Claude Code only, which is not ticked.
	assert.ok(!s.exists(".claude"));
});

test("something else where the link goes is left alone", async () => {
	const s = sandbox();
	s.write(".creedify/repo/mine.txt", "mine");
	const r = await s.run(["--parts", "fx-skills", "--yes"]);
	assert.equal(r.code, 0, r.out);
	assert.match(r.out, /~\/\.creedify\/repo.*not a link/);
	assert.ok(lstatSync(s.path(".creedify/repo")).isDirectory());
	assert.equal(s.read(".creedify/repo/mine.txt"), "mine");
});

test("a variable that points an agent elsewhere is named", async () => {
	const s = sandbox();
	s.env.CODEX_HOME = `${s.root}/elsewhere`;
	const r = await s.run(["--parts", "fx-skills", "--dry-run", "--yes"]);
	assert.match(r.out, /CODEX_HOME is set.*~\/\.codex/);
});
