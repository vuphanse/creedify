// What the user already has, and what they changed.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, readdirSync, symlinkSync } from "node:fs";
import { test } from "node:test";
import { BEGIN, END } from "../src/preferences/block.mjs";
import {
	CONFIG,
	corpusSkill,
	installed,
	items,
	keyId,
	ownSkill,
	questions,
	SETTINGS,
	skillId,
	STATE,
	under,
} from "./helpers/install.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

const SPECS = ".claude/skills/shaping-specs";
const BUGS = ".claude/skills/diagnosing-bugs";
const INSTALL = ["--parts", "fx-skills", "--targets", "claude"];
const SETTING = ["--parts", "fx-settings", "--targets", "claude"];
const RULES = ["--parts", "fx-rules", "--targets", "claude,codex"];

const backedUp = (s, rel) =>
	s.exists(".creedify/backups") &&
	readdirSync(s.path(".creedify/backups")).some((run) =>
		s.exists(`.creedify/backups/${run}/${rel}`),
	);

const editSettings = (s, change) => {
	const settings = s.json(SETTINGS);
	change(settings);
	s.write(SETTINGS, JSON.stringify(settings, null, 2));
};
const theHook = (settings) => settings.hooks.SessionStart[0].hooks[0];

test("unrecorded skill: replace, skip and --yes", async () => {
	const replaced = sandbox();
	ownSkill(replaced, "shaping-specs");
	const r = await replaced.run(INSTALL, {
		[skillId("shaping-specs")]: "replace",
	});
	assert.equal(r.code, 0, r.out);
	assert.equal(
		replaced.read(`${SPECS}/SKILL.md`),
		corpusSkill(replaced, "shaping-specs"),
	);
	const [item] = items(replaced).filter((i) => i.location === SPECS);
	assert.equal(replaced.read(`${item.prior.backup}/SKILL.md`), "mine\n");
	assert.match(item.prior.backup, /^\.creedify\/backups\//);
	assert.equal(item.origin, "added");

	for (const [flags, answers] of [
		[[], { [skillId("shaping-specs")]: "skip" }],
		[["--yes"], {}],
	]) {
		const s = sandbox();
		ownSkill(s, "shaping-specs");
		const before = under(s.snapshot(), SPECS);
		const run = await s.run([...INSTALL, ...flags], answers);
		assert.equal(run.code, 0, run.out);
		assert.deepEqual(under(s.snapshot(), SPECS), before);
		assert.match(run.out.split("Skipped:")[1], /skills\/shaping-specs/);
		assert.ok(!backedUp(s, SPECS));
		assert.deepEqual(
			items(s).map((i) => i.location),
			[BUGS],
		);
		// A skipped skill is asked about again, so nothing is remembered.
		assert.deepEqual(s.json(STATE).kept, []);
	}
});

test("a link where a skill goes is asked about even when it leads to the same", async () => {
	const s = sandbox();
	cpSync(s.corpus.path("skills/shaping-specs"), s.path("dotfiles/specs"), {
		recursive: true,
	});
	mkdirSync(s.path(".claude/skills"));
	symlinkSync(s.path("dotfiles/specs"), s.path(SPECS));
	const target = under(s.snapshot(), "dotfiles");
	const r = await s.run(INSTALL, { [skillId("shaping-specs")]: "replace" });
	assert.equal(r.code, 0, r.out);
	const [item] = items(s).filter((i) => i.location === SPECS);
	assert.deepEqual(item.prior, {
		present: true,
		link: s.path("dotfiles/specs"),
	});
	assert.deepEqual(under(s.snapshot(), "dotfiles"), target);
});

test("edited recorded skill: question, and --yes leaves every file alone", async () => {
	const s = await installed("fx-skills", { targets: "claude,codex" });
	s.write(`${BUGS}/scripts/repro.sh`, "#!/bin/sh\necho mine\n");
	s.corpus.commit("diagnosing-bugs", { "scripts/repro.sh": "#!/bin/sh\n" });
	const before = under(s.snapshot(), BUGS);
	const r = await s.run(["--yes"].concat("--parts", "fx-skills"));
	assert.equal(r.code, 0, r.out);
	assert.deepEqual(under(s.snapshot(), BUGS), before);
	assert.ok(!backedUp(s, BUGS));
	assert.match(r.out.split("Skipped:")[1], /skills\/diagnosing-bugs.*edited/);
	// The other agent's copy was not edited, so it follows the corpus.
	assert.equal(
		s.read(".codex/skills/diagnosing-bugs/scripts/repro.sh"),
		"#!/bin/sh\n",
	);

	const asked = await s.run(INSTALL, {
		[skillId("diagnosing-bugs")]: "skip",
	});
	assert.equal(questions(asked).length, 1);
	assert.match(questions(asked)[0].text, /diagnosing-bugs.*edited/);
	assert.deepEqual(under(s.snapshot(), BUGS), before);
});

test("an upstream change updates unedited skills without asking", async () => {
	const s = await installed("fx-skills");
	const first = s.json(STATE);
	const head = s.corpus.commit("shaping-specs", { "SKILL.md": "newer\n" });
	const r = await s.run(INSTALL);
	assert.equal(r.code, 0, r.out);
	assert.deepEqual(questions(r), []);
	assert.match(r.asked.at(-1).shown, /skills\/shaping-specs: update the skill/);
	assert.doesNotMatch(r.asked.at(-1).shown, /diagnosing-bugs/);
	assert.equal(s.read(`${SPECS}/SKILL.md`), "newer\n");
	const record = s.json(STATE);
	assert.equal(record.corpusCommit, head);
	assert.notEqual(record.corpusCommit, first.corpusCommit);
	const [item] = items(s).filter((i) => i.location === SPECS);
	assert.deepEqual(item.prior, { present: false });
	assert.equal(
		s.read(".creedify/cache/ai-skills/skills/shaping-specs/SKILL.md"),
		"newer\n",
	);
});

test("a changed recorded value updates silently, a user's change asks", async () => {
	const s = await installed("fx-settings");
	s.editPart("fx-settings", (part) => {
		part.settings[0].value = "max";
		part.hooks[0].hook.timeout = 20;
	});
	const silent = await s.run(SETTING);
	assert.equal(silent.code, 0, silent.out);
	assert.deepEqual(questions(silent), []);
	assert.equal(s.json(SETTINGS).effortLevel, "max");
	assert.deepEqual(s.json(SETTINGS).hooks.SessionStart, [
		{
			matcher: "startup",
			hooks: [{ type: "command", command: "echo fx", timeout: 20 }],
		},
	]);
	assert.deepEqual(items(s, "key")[0].prior, { present: false });

	editSettings(s, (settings) => {
		settings.effortLevel = "low";
		theHook(settings).timeout = 99;
	});
	const edited = s.read(SETTINGS);
	const hook = items(s, "hook")[0];
	const asked = await s.run(SETTING, {
		[keyId("claude", "effortLevel")]: "theirs",
		[`hook:claude:${hook.location}`]: "theirs",
	});
	assert.equal(asked.code, 0, asked.out);
	assert.deepEqual(
		questions(asked).map((q) => q.type),
		["key", "hook"],
	);
	assert.match(questions(asked)[1].text, /timeout/);
	assert.equal(s.read(SETTINGS), edited);
	assert.deepEqual(s.json(STATE).kept, [
		{
			kind: "key",
			target: "claude",
			location: items(s, "key")[0].location,
			part: "fx-settings",
			declined: "max",
		},
		{
			kind: "hook",
			target: "claude",
			location: hook.location,
			part: "fx-settings",
			declined: { type: "command", command: "echo fx", timeout: 20 },
		},
	]);

	// Asked again once creedify's values change.
	s.editPart("fx-settings", (part) => {
		part.settings[0].value = "high";
		part.hooks[0].hook.timeout = 30;
	});
	const again = await s.run(SETTING, {
		[keyId("claude", "effortLevel")]: "ours",
		[`hook:claude:${hook.location}`]: "ours",
	});
	assert.equal(again.code, 0, again.out);
	assert.equal(s.json(SETTINGS).effortLevel, "high");
	assert.equal(theHook(s.json(SETTINGS)).timeout, 30);
	assert.deepEqual(s.json(STATE).kept, []);
});

test("a value the user deleted is asked about and stays gone under --yes", async () => {
	const s = await installed("fx-settings");
	editSettings(s, (settings) => {
		delete settings.effortLevel;
		settings.permissions.ask.shift();
	});
	const edited = s.read(SETTINGS);
	const r = await s.run([...SETTING, "--yes"]);
	assert.equal(r.code, 0, r.out);
	assert.equal(s.read(SETTINGS), edited);
	assert.match(r.out, /effortLevel.*deleted/);
	assert.match(r.out, /permissions\.ask.*deleted/);
});

test("a user's own hook that matches ours is left alone", async () => {
	const s = sandbox();
	const own = [
		{
			matcher: "startup",
			hooks: [{ type: "command", command: "echo fx", timeout: 99 }],
		},
	];
	s.write(SETTINGS, JSON.stringify({ hooks: { SessionStart: own } }));
	const r = await s.run([...SETTING, "--yes"]);
	assert.equal(r.code, 0, r.out);
	assert.deepEqual(s.json(SETTINGS).hooks.SessionStart, own);
	assert.deepEqual(items(s, "hook"), []);
	assert.match(r.out.split("Skipped:")[1], /SessionStart.*echo fx.*timeout/);
	assert.doesNotMatch(r.out.split("Done:")[1].split("Skipped:")[0], /hook/);
});

test("identical items are adopted without a question", async () => {
	const s = sandbox();
	cpSync(s.corpus.path("skills"), s.path(".claude/skills"), {
		recursive: true,
		filter: (from) => !/mobile|ai-|repo-|anti|writing|author|using/.test(from),
	});
	const hook = { type: "command", command: "echo fx", timeout: 10 };
	s.write(
		SETTINGS,
		JSON.stringify({
			effortLevel: "xhigh",
			permissions: { ask: ["Bash(npm publish:*)", "Bash(git tag:*)"] },
			hooks: { SessionStart: [{ matcher: "startup", hooks: [hook] }] },
		}),
	);
	const entry = { type: "stdio", command: "fx", args: ["mcp"], env: {} };
	s.write(".claude.json", JSON.stringify({ mcpServers: { fx: entry } }));
	const mine = () => {
		const all = s.snapshot();
		return { ...under(all, ".claude"), json: all[".claude.json"] };
	};
	const before = mine();
	const r = await s.run([
		...["--parts", "fx-skills,fx-settings,fx-mcp"],
		...["--targets", "claude"],
	]);
	assert.equal(r.code, 0, r.out);
	assert.deepEqual(questions(r), []);
	assert.deepEqual(mine(), before);
	assert.deepEqual(s.calls("claude"), []);
	const all = items(s);
	assert.deepEqual(all.map((item) => item.kind).sort(), [
		"hook",
		"key",
		"list",
		"list",
		"mcp",
		"skill",
		"skill",
	]);
	for (const item of all) {
		assert.equal(item.origin, "already-there", item.location);
		assert.equal(item.status, "done");
		assert.equal(item.prior.present, true);
	}
	assert.match(r.out, /already there/);
	assert.doesNotMatch(r.out, /run:/);

	// In config.toml nothing is replaced either, so no comment is at risk.
	const codex = sandbox();
	codex.editPart("fx-settings", (part) =>
		part.settings.push({
			target: "codex",
			file: "~/.codex/config.toml",
			path: ["notify"],
			value: ["n"],
		}),
	);
	codex.write(
		CONFIG,
		'model = "m"\nnotify = [\n\t"n", # why\n]\n[mcp_servers.fx]\ncommand = "fx"\nargs = ["mcp"]\n',
	);
	const adopted = await codex.run([
		...["--parts", "fx-settings,fx-mcp"],
		...["--targets", "codex"],
	]);
	assert.equal(adopted.code, 0, adopted.out);
	assert.match(adopted.out, /MCP server fx: already there/);
	assert.match(adopted.out, /notify: already there/);
	assert.doesNotMatch(adopted.out, /Comments inside/);
});

test("--yes answers every question by leaving things alone", async () => {
	const s = sandbox();
	ownSkill(s, "shaping-specs");
	s.write(SETTINGS, `{"effortLevel":"low"}`);
	const theirs = { command: "old" };
	s.write(".claude.json", JSON.stringify({ mcpServers: { fx: theirs } }));
	const before = under(s.snapshot(), SPECS);
	const argv = [
		...["--parts", "fx-skills,fx-settings,fx-mcp"],
		...["--targets", "claude", "--yes"],
	];
	const r = await s.run(argv);
	assert.equal(r.code, 0, r.out);
	assert.deepEqual(r.asked, []);
	assert.deepEqual(under(s.snapshot(), SPECS), before);
	assert.equal(s.json(SETTINGS).effortLevel, "low");
	assert.deepEqual(s.json(".claude.json").mcpServers.fx, theirs);
	assert.deepEqual(s.calls("claude"), []);
	const skipped = r.out.split("Skipped:")[1];
	for (const named of [/shaping-specs/, /effortLevel/, /MCP server fx/]) {
		assert.match(skipped, named);
	}
	assert.deepEqual(
		s.json(STATE).kept.map((entry) => entry.kind),
		["key", "mcp"],
	);

	// Nothing new to remember, so the next run writes nothing.
	const after = s.snapshot();
	const again = await s.run(argv);
	assert.match(again.out, /effortLevel.*kept earlier/);
	assert.deepEqual(s.snapshot(), after);
});

test("an MCP entry that claude would cut down is kept and named", async () => {
	const s = sandbox();
	const theirs = { command: "old", cwd: "/w" };
	s.write(".claude.json", JSON.stringify({ mcpServers: { fx: theirs } }));
	const r = await s.run(["--parts", "fx-mcp", "--targets", "claude"]);
	assert.equal(r.code, 0, r.out);
	assert.deepEqual(questions(r), []);
	assert.match(r.out, /MCP server fx.*cwd/);
	assert.deepEqual(s.json(".claude.json").mcpServers.fx, theirs);
	assert.deepEqual(s.calls("claude"), []);
});

test("a skill folder that holds a credential file is skipped before the preview", async () => {
	const s = sandbox();
	ownSkill(s, "shaping-specs");
	s.write(`${SPECS}/.env`, "KEY=mark");
	const before = under(s.snapshot(), SPECS);
	const r = await s.run(INSTALL);
	assert.equal(r.code, 0, r.out);
	assert.deepEqual(questions(r), []);
	assert.match(r.asked.at(-1).shown, /shaping-specs\/\.env.*credential/);
	assert.match(r.out.split("Skipped:")[1], /shaping-specs.*by hand/);
	assert.deepEqual(under(s.snapshot(), SPECS), before);
	assert.ok(s.exists(`${BUGS}/SKILL.md`));
});

test("two agents that share a skills folder get one copy and two items", async () => {
	for (const own of [false, true]) {
		const s = sandbox();
		if (own) ownSkill(s, "shaping-specs");
		else mkdirSync(s.path(".claude/skills"));
		symlinkSync(s.path(".claude/skills"), s.path(".codex/skills"));
		const answers = { [skillId("shaping-specs")]: "replace" };
		const r = await s.run(["--parts", "fx-skills"], {
			targets: ["claude", "codex"],
			...answers,
		});
		assert.equal(r.code, 0, r.out);
		assert.equal(questions(r).length, own ? 1 : 0);
		const specs = items(s).filter((i) => i.location.endsWith("specs"));
		assert.deepEqual(
			specs.map((i) => i.target),
			["claude", "codex"],
		);
		assert.deepEqual(specs[0].prior, specs[1].prior);
		assert.equal(specs[0].prior.present, own);
		if (own) {
			assert.equal(s.read(`${specs[0].prior.backup}/SKILL.md`), "mine\n");
		} else assert.ok(!backedUp(s, SPECS));
	}

	// Installed for one agent first: the other finds creedify's own copy there.
	const s = sandbox();
	mkdirSync(s.path(".claude/skills"));
	symlinkSync(s.path(".claude/skills"), s.path(".codex/skills"));
	await s.run([...INSTALL, "--yes"]);
	const r = await s.run([
		"--parts",
		"fx-skills",
		"--targets",
		"codex",
		"--yes",
	]);
	assert.equal(r.code, 0, r.out);
	const specs = items(s).filter((i) => i.location.endsWith("specs"));
	assert.equal(specs.length, 2);
	for (const item of specs) {
		assert.equal(item.origin, "added");
		assert.deepEqual(item.prior, { present: false });
	}
});

test("an adopted skill that is updated keeps the user's earlier content", async () => {
	const s = sandbox();
	cpSync(s.corpus.path("skills/shaping-specs"), s.path(SPECS), {
		recursive: true,
	});
	await s.run([...INSTALL, "--yes"]);
	const earlier = s.read(`${SPECS}/SKILL.md`);
	s.corpus.commit("shaping-specs", { "SKILL.md": "newer\n" });
	const r = await s.run([...INSTALL, "--yes"]);
	assert.equal(r.code, 0, r.out);
	const [item] = items(s).filter((i) => i.location === SPECS);
	assert.equal(item.origin, "already-there");
	assert.equal(s.read(`${item.prior.backup}/SKILL.md`), earlier);
});

test("the rules block is added, adopted, updated and asked about", async () => {
	const s = sandbox();
	s.write(".claude/CLAUDE.md", "# Mine\n");
	const r = await s.run([...RULES, "--yes"]);
	assert.equal(r.code, 0, r.out);
	const claude = s.read(".claude/CLAUDE.md");
	assert.ok(claude.startsWith(`# Mine\n\n${BEGIN}\n`));
	assert.ok(claude.endsWith(`${END}\n`));
	assert.ok(s.read(".codex/AGENTS.md").startsWith(`${BEGIN}\n`));
	const [first] = items(s, "block");
	assert.deepEqual(first.prior, { present: false });
	assert.equal(first.separator, "\n");
	assert.match(first.value, /^[0-9a-f]{64}$/);

	const edited = claude.replace(BEGIN, `${BEGIN}\nby hand`);
	s.write(".claude/CLAUDE.md", edited);
	// A dry run, so that the answer is not remembered and the question comes again.
	const kept = await s.run([...RULES, "--yes", "--dry-run"]);
	assert.equal(s.read(".claude/CLAUDE.md"), edited);
	assert.match(kept.out, /CLAUDE\.md.*kept yours/);
	const id = `block:claude:.claude/CLAUDE.md`;
	await s.run(RULES, { [id]: "ours" });
	assert.equal(s.read(".claude/CLAUDE.md"), claude);
	assert.equal(items(s, "block")[0].separator, "\n");

	// A block that no record lists, such as an older tool's, is replaced without a question.
	const other = sandbox();
	other.write(".claude/CLAUDE.md", `a\n${BEGIN}\nold rules\n${END}\nb\n`);
	other.write(".codex/instructions.md", `${BEGIN}\nold\n${END}\n`);
	const replaced = await other.run(RULES);
	assert.equal(replaced.code, 0, replaced.out);
	assert.deepEqual(questions(replaced), []);
	const text = other.read(".claude/CLAUDE.md");
	assert.ok(text.startsWith(`a\n${BEGIN}\n`), text);
	assert.ok(text.endsWith(`${END}\nb\n`));
	assert.doesNotMatch(text, /old rules/);
	assert.match(replaced.out, /instructions\.md still holds/);
	assert.match(other.read(".codex/instructions.md"), /old/);
	const unchanged = await other.run(RULES);
	assert.match(unchanged.out, /^Nothing to change\.$/m);
	assert.match(unchanged.out, /instructions\.md still holds/);
});

test("an instructions.md that leads to a live block is not called an old one", async () => {
	const OLD = ".codex/instructions.md";
	const agents = "claude,codex";
	for (const [name, leadsTo] of [
		[OLD, "AGENTS.md"],
		[".codex/AGENTS.md", "instructions.md"],
		[OLD, "../.claude/CLAUDE.md"],
	]) {
		const s = sandbox();
		symlinkSync(leadsTo, s.path(name));
		for (const run of [1, 2]) {
			const r = await s.run([
				...["--parts", "fx-rules"],
				...["--targets", agents, "--yes"],
			]);
			assert.equal(r.code, 0, r.out);
			assert.ok(s.read(OLD).includes(BEGIN));
			const at = `${name} to ${leadsTo}, run ${run}`;
			assert.doesNotMatch(r.out, /instructions\.md still holds/, at);
		}
	}
});

test("rules of a part are added only where the block is installed", async () => {
	const rule = { id: "fx-rule", category: "testing", rule: "Run fx first." };
	const s = sandbox();
	s.editPart("fx-skills", (part) => (part.rules = [rule]));
	const without = await s.run(["--parts", "fx-skills", "--yes"]);
	assert.match(without.out, /rules of Fixture skills.*Fixture rules/);
	assert.ok(!s.exists(".claude/CLAUDE.md"));

	// Recorded parts give their rules to a block installed later.
	await s.run([...RULES, "--yes"]);
	assert.match(s.read(".claude/CLAUDE.md"), /Run fx first\./);
});

test("instruction files that are one file get one block", async () => {
	const s = sandbox();
	s.write(".claude/CLAUDE.md", "# Mine\n");
	symlinkSync(s.path(".claude/CLAUDE.md"), s.path(".codex/AGENTS.md"));
	const r = await s.run([...RULES, "--yes"]);
	assert.equal(r.code, 0, r.out);
	assert.equal(s.read(".claude/CLAUDE.md").split(BEGIN).length, 2);
	assert.equal(items(s, "block").length, 2);
});

test("a setting in config.toml is changed without losing the user's text", async () => {
	const s = sandbox();
	s.write(CONFIG, `# mine\nmodel = 'old'  # why\n`);
	await s.run(["--parts", "fx-settings", "--targets", "codex"], {
		[keyId("codex", "model")]: "ours",
	});
	assert.equal(s.read(CONFIG), `# mine\nmodel = "m"  # why\n`);
	assert.deepEqual(items(s, "key")[0].prior, {
		present: true,
		value: { tomlRaw: "'old'" },
	});
});
