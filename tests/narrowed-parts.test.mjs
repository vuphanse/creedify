// A part whose definition no longer names an agent it is installed on: it stays on record there,
// with all it put there, until a run covers that agent or the part is removed.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { CONFIG, items, STATE } from "./helpers/install.mjs";
import { runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

const CLAUDE = ".claude/CLAUDE.md";
const CODEX = ".codex/AGENTS.md";
const SKILL = "authoring-skills";
const BOTH = ["claude", "codex"];

const entries = (targets) => ({
	targets,
	settings: [
		{
			target: "claude",
			file: "~/.claude/settings.json",
			path: ["extraKey"],
			value: "on",
		},
		{
			target: "codex",
			file: "~/.codex/config.toml",
			path: ["extra_key"],
			value: "on",
		},
	].filter(({ target }) => targets.includes(target)),
	skills: [{ from: "corpus", name: SKILL }],
	mcp: targets.map((target) => ({
		target,
		name: "narrowed",
		entry: { command: "narrowed", args: ["mcp"] },
	})),
});
const RULES = [{ id: "own", category: "testing", rule: "Rule of the part." }];

// Each gives the flags that load the part `id` and a way to define it anew.
const KINDS = {
	"an extra part": (s) => {
		const folder = join(s.root, "extra");
		const define = (more) =>
			s.addPart(
				{ id: "narrow", label: "Narrow", description: "Mine", ...more },
				folder,
			);
		return { id: "narrow", define, flags: ["--extra-parts", folder] };
	},
	"a listed part": (s) => ({
		id: "fx-skills",
		define: (more) => s.editPart("fx-skills", (p) => Object.assign(p, more)),
		flags: [],
	}),
};

// What the home holds outside creedify's own folder.
const homeOf = (s) =>
	Object.fromEntries(
		Object.entries(s.contents()).filter(([rel]) => !/^\.creedify\//.test(rel)),
	);

// Installed for both agents, then narrowed to Claude Code. `clean` is what the home held before.
async function narrowedBox(kind, rules = RULES) {
	const s = sandbox();
	const { id, define, flags } = KINDS[kind](s);
	define({ ...entries(BOTH), rules: RULES });
	// As the stand-in of Claude Code leaves it once the last server is gone.
	s.write(".claude.json", '{\n  "mcpServers": {}\n}\n');
	const base = ["--targets", "claude,codex", "--yes"];
	await runOk(s, ["--parts", "fx-rules", ...base]);
	const clean = homeOf(s);
	const run = (...argv) => runOk(s, [...flags, ...argv, "--yes"]);
	await run("--parts", id, "--targets", "claude,codex");
	assertOn(s, id, BOTH);
	define({ ...entries(["claude"]), rules });
	return { s, id, run, clean };
}

const recorded = (s, id) => s.json(STATE).parts[id]?.targets ?? [];

function assertOn(s, id, targets, rule = RULES[0].rule) {
	assert.deepEqual(recorded(s, id), targets);
	const has = {
		claude: [
			s.read(CLAUDE).includes(rule),
			s.json(".claude/settings.json").extraKey === "on",
			s.exists(`.claude/skills/${SKILL}/SKILL.md`),
			Boolean(s.json(".claude.json").mcpServers?.narrowed),
		],
		codex: [
			s.read(CODEX).includes(rule),
			s.exists(CONFIG) && s.read(CONFIG).includes("extra_key"),
			s.exists(`.agents/skills/${SKILL}/SKILL.md`) ||
				s.exists(`.codex/skills/${SKILL}/SKILL.md`),
			s.exists(CONFIG) && s.read(CONFIG).includes("[mcp_servers.narrowed]"),
		],
	};
	for (const target of BOTH) {
		const on = targets.includes(target);
		assert.deepEqual(has[target], [on, on, on, on], target);
		const kinds = items(s)
			.filter((item) => item.part === id && item.target === target)
			.map((item) => item.kind)
			.sort();
		assert.deepEqual(kinds, on ? ["key", "mcp", "skill"] : [], target);
	}
}

async function silent(s, run) {
	const before = s.snapshot();
	const again = await run();
	assert.match(again.out, /^Nothing to change\.$/m);
	assert.deepEqual(s.snapshot(), before);
}

for (const kind of Object.keys(KINDS)) {
	test(`${kind} that is narrowed stays on record for the agent that a run leaves out`, async () => {
		const { s, id, run, clean } = await narrowedBox(kind);
		await run("--targets", "claude");
		assertOn(s, id, BOTH);
		await silent(s, () => run("--targets", "claude"));
		await silent(s, () => run("--parts", id, "--targets", "claude"));

		await runOk(s, ["remove", id, "--yes"]);
		assert.deepEqual(homeOf(s), clean);
		assert.ok(!(id in s.json(STATE).parts));
	});

	test(`${kind} that is narrowed goes from the agent once a run covers it`, async () => {
		for (const argv of [
			[],
			["--targets", "codex"],
			["--parts", kind === "an extra part" ? "narrow" : "fx-skills"],
		]) {
			const { s, id, run, clean } = await narrowedBox(kind);
			await run("--targets", "claude");
			await run(...argv);
			assertOn(s, id, ["claude"]);
			await silent(s, () => run(...argv));
			await silent(s, () => run());

			await runOk(s, ["remove", id, "--yes"]);
			assert.deepEqual(homeOf(s), clean, argv.join(" "));
		}
	});
}

for (const [change, rules] of Object.entries({
	"whose rule changed": [{ ...RULES[0], rule: "Another rule." }],
	"that lost its last rule": [],
})) {
	test(`a narrowed part ${change} too is cleaned out of both blocks`, async () => {
		for (const kind of Object.keys(KINDS)) {
			const { s, id, run, clean } = await narrowedBox(kind, rules);
			await run("--targets", "claude");
			assert.equal(/Another rule\./.test(s.read(CLAUDE)), rules.length > 0);
			assert.doesNotMatch(s.read(CLAUDE), /Rule of the part\./);
			assert.match(s.read(CODEX), /Rule of the part\./);
			assert.deepEqual(recorded(s, id), BOTH);
			await runOk(s, ["remove", id, "--yes"]);
			assert.deepEqual(homeOf(s), clean, kind);
		}
	});
}

test("a skill that a part has on an agent outlives another part, whatever a run for others changed", async () => {
	const skills = [{ from: "corpus", name: "diagnosing-bugs" }];
	for (const change of [
		{ skills: [{ from: "corpus", name: "shaping-specs" }] },
		{ skills: [{ ...skills[0], targets: ["claude"] }] },
		{ targets: ["claude"] },
	]) {
		const s = sandbox();
		const { id, define, flags } = KINDS["an extra part"](s);
		define({ skills });
		const both = ["--targets", "claude,codex", "--yes"];
		const parts = ["--parts", `fx-skills,${id}`];
		await runOk(s, [...flags, ...parts, ...both]);
		s.editPart("fx-skills", (part) => Object.assign(part, change));
		const forClaude = ["--parts", "fx-skills", "--targets", "claude", "--yes"];
		await runOk(s, forClaude);
		await silent(s, () => runOk(s, forClaude));

		const { out } = await runOk(s, ["remove", id, "--yes"]);
		const has = (agent) =>
			s.exists(`.${agent}/skills/diagnosing-bugs/SKILL.md`);
		assert.ok(has("codex"), out);
		const stays = !change.skills || "targets" in change.skills[0];
		assert.equal(has("claude"), stays);

		await runOk(s, ["--parts", "fx-skills", ...both]);
		assert.ok(!has("codex"));
		await silent(s, () => runOk(s, ["--parts", "fx-skills", ...both]));
	}
});

test("a block whose own part is narrowed takes the rules of other parts while it stays", async () => {
	const s = sandbox();
	const both = ["--targets", "claude,codex", "--yes"];
	await runOk(s, ["--parts", "fx-rules", ...both]);
	s.editPart("fx-rules", (part) => (part.targets = ["claude"]));
	s.editPart("fx-skills", (part) => (part.rules = RULES));
	await runOk(s, ["--parts", "fx-skills", ...both]);
	assert.match(s.read(CLAUDE), /Rule of the part\./);
	assert.match(s.read(CODEX), /Rule of the part\./);
	await silent(s, () => runOk(s, ["--parts", "fx-skills", ...both]));

	await runOk(s, ["--parts", "fx-rules", ...both]);
	assert.match(s.read(CLAUDE), /Rule of the part\./);
	assert.ok(!s.exists(CODEX));
});

test("a part that was on the dropped agent alone goes as a whole", async () => {
	const s = sandbox();
	const { id, define, flags } = KINDS["an extra part"](s);
	define({ ...entries(BOTH), rules: RULES });
	const run = (...argv) => runOk(s, [...flags, ...argv, "--yes"]);
	await run("--parts", "fx-rules", "--targets", "codex");
	const clean = homeOf(s);
	await run("--parts", id, "--targets", "codex");
	define({ ...entries(["claude"]), rules: RULES });
	await run("--targets", "codex");
	assert.ok(!(id in s.json(STATE).parts));
	assert.deepEqual(homeOf(s), clean);
	await silent(s, () => run("--targets", "codex"));
});
