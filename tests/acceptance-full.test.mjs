// The real parts, all installed at once into a used home folder and compared with what was there.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";
import { parse } from "smol-toml";
import { readBlock } from "../src/preferences/block.mjs";
import { previewText } from "../src/report.mjs";
import { isInside, isSkillInstall } from "./helpers/bundle-cases.mjs";
import { CONFIG, SETTINGS, STATE } from "./helpers/install.mjs";
import {
	ACCOUNT_MARKERS,
	AGENTS,
	corpusFetch,
	CREDENTIALS,
	HOOKS,
	INSTRUCTIONS,
	livedInHome,
	MCP_CONFIG,
	realSandbox,
	SEVEN,
	SKILL_FOLDERS,
	SUPERPOWERS,
} from "./helpers/lived-in.mjs";

const DECLARED = [
	...SEVEN,
	"authoring-skills",
	"using-shakespii",
	"ai-whisper-workflow",
	"ai-whisper-sdd",
	"ai-whisper-ralph",
	"phingoo-fix-review",
	"phingoo-session-status",
	"personal-preferences",
];
const MCP_ENTRY = { command: "ai-cortex", args: ["mcp"] };
const ASK_RULES = [
	"Bash(git tag:*)",
	"Bash(npm publish:*)",
	"Bash(pnpm publish:*)",
	"Bash(npm run release:*)",
	"Bash(pnpm run release:*)",
	"Bash(pnpm release:*)",
	"Bash(bash scripts/release:*)",
	"Bash(sh scripts/release:*)",
	"Bash(./scripts/release:*)",
	"Bash(scripts/release:*)",
	"Bash(node scripts/release:*)",
];

// What can be read under home, outside creedify's own folder, by path.
function contents(s) {
	const files = {};
	for (const [rel, state] of Object.entries(s.snapshot())) {
		if (!state.startsWith("file ") || state.endsWith(" unreadable")) continue;
		if (!rel.startsWith(".creedify/")) files[rel] = s.read(rel);
	}
	return files;
}

const skillNames = (s, agent) =>
	readdirSync(s.path(SKILL_FOLDERS[agent])).sort();

const unrelatedSkills = (s) =>
	AGENTS.map((agent) =>
		skillNames(s, agent)
			.filter((name) => !DECLARED.includes(name))
			.map((name) => [
				name,
				s.read(`${SKILL_FOLDERS[agent]}/${name}/SKILL.md`),
			]),
	);

// One install of everything into a used home for each way of starting, shared by the tests that
// only read what it left.
const runs = new Map();
function fullInstall({ clis, flags = [] } = {}) {
	const key = flags.join();
	if (!runs.has(key)) {
		runs.set(
			key,
			(async () => {
				const s = livedInHome(realSandbox(clis && { clis }));
				const before = {
					snapshot: s.snapshot(),
					files: contents(s),
					unrelated: unrelatedSkills(s),
					links: SUPERPOWERS.map((folder) => readdirSync(s.path(folder))),
				};
				const r = await s.run(["--yes", ...flags]);
				assert.equal(r.code, 0, r.out);
				return { s, r, before, after: contents(s), calls: s.calls() };
			})(),
		);
	}
	return runs.get(key);
}
// The run in which creedify installs the three CLIs itself.
const withInstalls = () =>
	fullInstall({ clis: ["claude", "npm", "bun"], flags: ["--install-clis"] });

test("each agent gets its declared skills and keeps unrelated ones", async () => {
	const { s, r, before } = await fullInstall();
	for (const agent of AGENTS) {
		const have = skillNames(s, agent);
		assert.deepEqual(
			DECLARED.filter((name) => !have.includes(name)),
			[],
			agent,
		);
	}
	assert.deepEqual(unrelatedSkills(s), before.unrelated);
	assert.match(r.out, /shaping-specs.*skipped/i);
	const own = `${SKILL_FOLDERS.codex}/shaping-specs/SKILL.md`;
	assert.equal(s.read(own), before.files[own]);
});

test("ai-cortex registers with every ticked agent", async () => {
	const { s } = await fullInstall();
	const entries = [
		s.json(".claude.json").mcpServers["ai-cortex"],
		// The TOML parser's objects have no prototype.
		{ ...parse(s.read(CONFIG)).mcp_servers["ai-cortex"] },
		s.json(MCP_CONFIG).mcpServers["ai-cortex"],
	];
	for (const entry of entries) {
		assert.deepEqual(entry, MCP_ENTRY);
		assert.doesNotMatch(JSON.stringify(entry), /\//);
	}
});

test("working-setup writes each setting in the table", async () => {
	const { s } = await fullInstall();
	const claude = s.json(SETTINGS);
	const codex = parse(s.read(CONFIG));
	assert.equal(claude.effortLevel, "xhigh");
	assert.equal(claude.env.CLAUDE_CODE_SUBAGENT_MODEL, "opus");
	assert.equal(claude.modelSettings["claude-fable-5-2"].effortLevel, "high");
	assert.equal(claude.modelSettings["claude-opus-5-6"].effortLevel, "xhigh");
	assert.ok(!s.read(SETTINGS).includes("claude-fable-5-1"));
	assert.equal(claude.attribution.commit, "");
	assert.equal(ASK_RULES.length, 11);
	assert.deepEqual(claude.permissions.ask, ["Bash(rm:*)", ...ASK_RULES]);
	assert.equal(codex.model, "gpt-6.3-astra");
	assert.equal(codex.model_reasoning_effort, "medium");
	assert.equal(codex.personality, "pragmatic");
	assert.equal(codex.features.multi_agent, true);
	assert.equal(codex.features.js_repl, false);
	assert.equal(codex.approvals_reviewer, "user");
});

test("antigravity gets skills, MCP entry, rules and the session hook, and the preview says what it lacks", async () => {
	const { s, r } = await fullInstall();
	const shared = (agent) =>
		skillNames(s, agent).filter((name) => DECLARED.includes(name));
	assert.deepEqual(shared("antigravity"), shared("claude"));
	assert.ok(shared("antigravity").includes("personal-preferences"));
	assert.deepEqual(s.json(MCP_CONFIG).mcpServers["ai-cortex"], MCP_ENTRY);
	assert.ok(readBlock(s.read(INSTRUCTIONS.antigravity)));
	const hooks = s.json(HOOKS);
	assert.ok(hooks["own-hook"]);
	assert.deepEqual(hooks["creedify-ai-cortex"], {
		SessionStart: [
			{
				hooks: [
					{
						type: "command",
						command:
							'node "$HOME/.creedify/repo/scripts/antigravity-session-start.mjs"',
						timeout: 15,
					},
				],
			},
		],
	});
	const preview = previewText(r.plan);
	// One line, so that the hooks named for Claude Code cannot stand in for it.
	assert.match(
		preview,
		/no counterpart.*ai-cortex memory surface-hook.*ai-cortex history capture/,
	);
});

test("unreadable credential files do not disturb a full install", async () => {
	const { s, r, before } = await fullInstall();
	assert.equal(r.code, 0);
	const after = s.snapshot();
	for (const rel of CREDENTIALS) {
		assert.match(before.snapshot[rel], /^file 100000 .* unreadable$/);
		assert.equal(after[rel], before.snapshot[rel]);
	}
});

test("superpowers files and settings survive an install", async () => {
	const { s, r, before, after } = await fullInstall();
	const settings = (text) => JSON.parse(text);
	for (const field of ["enabledPlugins", "extraKnownMarketplaces"]) {
		assert.deepEqual(
			settings(after[SETTINGS])[field],
			settings(before.files[SETTINGS])[field],
		);
	}
	assert.deepEqual(
		parse(after[CONFIG]).plugins,
		parse(before.files[CONFIG]).plugins,
	);
	const theirs = (snapshot) =>
		Object.entries(snapshot).filter(([rel]) =>
			SUPERPOWERS.some((folder) => rel.startsWith(`${folder}/`)),
		);
	assert.ok(theirs(before.snapshot).length > 3);
	assert.deepEqual(theirs(s.snapshot()), theirs(before.snapshot));
	assert.equal(
		readlinkSync(s.path(".agents/skills/superpowers")),
		"../../.codex/superpowers/skills",
	);
	assert.doesNotMatch(`${previewText(r.plan)}\n${r.out}`, /superpowers/i);
});

test("every modified file has its original in the backup", async () => {
	const { s, before, after } = await withInstalls();
	// Claude Code's user-level file is the one that is never copied.
	const changed = Object.keys(before.files).filter(
		(rel) => rel !== ".claude.json" && after[rel] !== before.files[rel],
	);
	assert.deepEqual(
		changed.sort(),
		[
			SETTINGS,
			CONFIG,
			HOOKS,
			MCP_CONFIG,
			...Object.values(INSTRUCTIONS),
		].sort(),
	);
	const stamps = readdirSync(s.path(".creedify/backups"));
	assert.equal(stamps.length, 1);
	for (const rel of changed) {
		assert.equal(
			s.read(`.creedify/backups/${stamps[0]}/${rel}`),
			before.files[rel],
			rel,
		);
	}
});

test("account data never reaches ~/.creedify", async () => {
	const { s } = await withInstalls();
	for (const marker of ACCOUNT_MARKERS) {
		assert.ok(s.read(".claude.json").includes(marker), marker);
	}
	const kept = Object.entries(s.snapshot())
		.filter(
			([rel, state]) =>
				rel.startsWith(".creedify/") && state.startsWith("file "),
		)
		.map(([rel]) => rel);
	assert.ok(kept.includes(STATE));
	for (const rel of kept) {
		for (const marker of ACCOUNT_MARKERS) {
			assert.ok(!readFileSync(s.path(rel)).includes(marker), rel);
		}
	}
});

const isObject = (value) =>
	value !== null && typeof value === "object" && !Array.isArray(value);

// The leaves of a parsed file, each with its path.
const leaves = (value, path = []) =>
	isObject(value)
		? Object.entries(value).flatMap(([key, inner]) =>
				leaves(inner, [...path, key]),
			)
		: [[path, value]];

const at = (value, path) => path.reduce((inner, key) => inner?.[key], value);

// What is new or different from `before` to `after`, as the places the record would name.
function changedKeys(file, target, before, after) {
	for (const [path] of leaves(before)) {
		assert.notEqual(at(after, path), undefined, `${file}: ${path} is gone`);
	}
	return leaves(after).flatMap(([path, value]) => {
		const earlier = at(before, path);
		if (isDeepStrictEqual(value, earlier)) return [];
		const place = (kind, ...location) =>
			`${kind}|${target}|${JSON.stringify([file, ...location])}`;
		if (!Array.isArray(value)) return [place("key", ...path)];
		for (const entry of earlier ?? []) assert.ok(value.includes(entry));
		return value
			.filter((entry) => !earlier?.includes(entry))
			.map((entry) => place("list", ...path, entry));
	});
}

const hookPlaces = (settings) =>
	new Map(
		Object.entries(settings.hooks ?? {}).flatMap(([event, groups]) =>
			groups.flatMap((group) =>
				group.hooks.map((hook) => [
					JSON.stringify([event, group.matcher ?? "", hook.command]),
					hook,
				]),
			),
		),
	);

const newNames = (before = {}, after = {}) =>
	Object.keys(after).filter(
		(name) => !isDeepStrictEqual(before[name], after[name]),
	);

// Every change under home, worked out from the files alone.
function changesOnMachine(before, after) {
	const places = new Set();
	const read = (files, rel) => JSON.parse(files[rel]);
	for (const rel of new Set([...Object.keys(before), ...Object.keys(after)])) {
		// The npm stand-in's log, which the real one leaves in its cache too.
		if (before[rel] === after[rel] || rel.startsWith(".npm/")) continue;
		const agent = AGENTS.find((id) => rel.startsWith(`${SKILL_FOLDERS[id]}/`));
		const instructed = AGENTS.find((id) => INSTRUCTIONS[id] === rel);
		if (agent) {
			const [name] = rel.slice(SKILL_FOLDERS[agent].length + 1).split("/");
			places.add(`skill|${agent}|${SKILL_FOLDERS[agent]}/${name}`);
		} else if (instructed) {
			places.add(`block|${instructed}|${rel}`);
		} else if (rel === SETTINGS) {
			const [{ hooks: a = {}, ...old }, { hooks: b = {}, ...next }] = [
				read(before, rel),
				read(after, rel),
			];
			changedKeys(rel, "claude", old, next).forEach((p) => places.add(p));
			const had = hookPlaces({ hooks: a });
			for (const [place, hook] of hookPlaces({ hooks: b })) {
				if (!isDeepStrictEqual(had.get(place), hook)) {
					places.add(`hook|claude|${place}`);
				}
			}
		} else if (rel === CONFIG) {
			const [{ mcp_servers: a, ...old }, { mcp_servers: b, ...next }] = [
				parse(before[rel]),
				parse(after[rel]),
			];
			changedKeys(rel, "codex", old, next).forEach((p) => places.add(p));
			for (const name of newNames(a, b)) places.add(`mcp|codex|${name}`);
		} else if (rel === HOOKS) {
			for (const name of newNames(read(before, rel), read(after, rel))) {
				places.add(`key|antigravity|${JSON.stringify([rel, name])}`);
			}
		} else if (rel === MCP_CONFIG || rel === ".claude.json") {
			const target = rel === MCP_CONFIG ? "antigravity" : "claude";
			const [{ mcpServers: a, ...old }, { mcpServers: b, ...next }] = [
				read(before, rel),
				read(after, rel),
			];
			assert.deepEqual(next, old);
			for (const name of newNames(a, b)) places.add(`mcp|${target}|${name}`);
		} else places.add(`unexpected|${rel}`);
	}
	return [...places].sort();
}

test("the record matches what changed on the machine", async () => {
	const { s, before, after, calls } = await withInstalls();
	const state = s.json(STATE);
	assert.deepEqual(
		state.items.map((i) => `${i.kind}|${i.target}|${i.location}`).sort(),
		changesOnMachine(before.files, after),
	);
	assert.equal(readlinkSync(s.path(".creedify/repo")), state.link);

	const changes = calls.filter(
		({ cmd, args }) =>
			(cmd === "claude" && args[0] === "mcp") ||
			(cmd === "npm" && args[0] === "install") ||
			(cmd === "bun" && args[0] === "add"),
	);
	assert.deepEqual(changes.map(({ cmd }) => cmd).sort(), [
		"bun",
		"claude",
		"npm",
		"npm",
	]);
	assert.deepEqual(
		state.commands.map(({ argv }) => argv),
		changes.map(({ cmd, args }) => [cmd, ...args]),
	);
	assert.equal(state.corpusCommit, s.corpus.head());
});

const isVersionCheck = ({ args }) => args.join(" ") === "--version";
const targetArg = (call) => call.args.at(-1);

test("an unchanged second run writes nothing", async () => {
	const s = realSandbox();
	const first = await s.run(["--yes"]);
	assert.equal(first.code, 0, first.out);
	const before = s.snapshot();
	s.clearCalls();

	const r = await s.run([]);
	assert.equal(r.code, 0);
	assert.deepEqual(r.plan.changes, []);
	assert.equal(previewText(r.plan), "Nothing to change.");
	assert.ok(!r.asked.some((q) => q.type === "confirm"));
	assert.deepEqual(s.snapshot(), before);
	for (const cli of ["ai-cortex", "whisper"]) {
		assert.ok(s.calls(cli).some(isVersionCheck), cli);
	}
	const staged = s.calls("whisper").filter(isSkillInstall);
	assert.deepEqual(staged.map(targetArg).sort(), ["agy", "claude", "codex"]);
	for (const c of staged) assert.ok(!isInside(c.home, s.home));
	const isCorpusFetch = corpusFetch(s);
	assert.deepEqual(
		s
			.calls()
			.filter(
				(c) => !isVersionCheck(c) && !isSkillInstall(c) && !isCorpusFetch(c),
			),
		[],
	);
});
