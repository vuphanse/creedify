// "Keep yours" is remembered until creedify's value changes, so that later runs stay quiet.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { test } from "node:test";
import {
	installed,
	keyId,
	questions,
	SETTINGS,
	STATE,
	under,
} from "./helpers/install.mjs";
import { runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { LOCAL, memorize, render } from "./helpers/scripts.mjs";

const EFFORT_QUESTION = keyId("claude", "effortLevel");
const RULE = { id: "fx-rule", category: "workflow", rule: "A fixture rule." };
const HOOK_QUESTION = `hook:claude:${JSON.stringify(["SessionStart", "startup", "echo fx"])}`;

const THEIRS = {
	[EFFORT_QUESTION]: "theirs",
	[HOOK_QUESTION]: "theirs",
	"mcp:claude:fx": "theirs",
	"block:claude:.claude/CLAUDE.md": "theirs",
};

const asked = (run) => questions(run).map((question) => question.id);

function editJson(s, file, change) {
	const data = s.json(file);
	change(data);
	s.write(file, JSON.stringify(data));
}

const machine = (snapshot) => ({
	...under(snapshot, ".claude"),
	...under(snapshot, ".claude.json"),
	...under(snapshot, ".creedify/backups"),
	...under(snapshot, ".creedify/cache"),
});

test("keep theirs is remembered until our value changes", async () => {
	const s = await installed("fx-settings,fx-mcp,fx-rules");
	editJson(s, SETTINGS, (settings) => {
		settings.effortLevel = "low";
		settings.hooks.SessionStart[0].hooks[0].timeout = 99;
	});
	editJson(s, ".claude.json", (data) => (data.mcpServers.fx.args = ["mine"]));
	s.write(
		".claude/CLAUDE.md",
		s.read(".claude/CLAUDE.md").replace("Priority:", "My priority:"),
	);
	const before = s.snapshot();

	const first = await s.run([], THEIRS);
	assert.equal(first.code, 0, first.out);
	assert.deepEqual(asked(first).sort(), Object.keys(THEIRS).sort());
	assert.equal(first.asked.at(-1).text, "Remember these answers?");
	// Only the record is written.
	assert.deepEqual(machine(s.snapshot()), machine(before));
	assert.equal(s.json(STATE).kept.length, 4);

	const remembered = s.snapshot();
	const same = await s.run([]);
	assert.deepEqual(asked(same), []);
	assert.deepEqual(same.plan.changes, []);
	assert.equal(same.out.match(/kept earlier/g).length, 4);
	assert.deepEqual(s.snapshot(), remembered);
	// Nothing of the user's values is said back.
	assert.doesNotMatch(same.out, /mine|99/);

	s.editPart("fx-settings", (part) => {
		part.settings[0].value = "max";
		part.hooks[0].hook.timeout = 20;
		part.rules = [RULE];
	});
	s.editPart("fx-mcp", (part) => (part.mcp[0].entry.args = ["serve"]));
	const next = await s.run([], THEIRS);
	assert.deepEqual(asked(next).sort(), Object.keys(THEIRS).sort());
	assert.equal(s.json(SETTINGS).effortLevel, "low");
	const again = await s.run([]);
	assert.deepEqual(asked(again), []);
});

test("a value kept by --yes is remembered too", async () => {
	const s = sandbox();
	s.write(".claude/settings.json", `{"effortLevel":"low"}`);
	await s.run(["--parts", "fx-settings", "--targets", "claude", "--yes"]);
	const before = s.snapshot();
	const same = await s.run([]); // interactive; a question without an answer would throw
	assert.deepEqual(same.plan.changes, []);
	assert.match(same.out, /effortLevel.*kept earlier/);
	assert.deepEqual(s.snapshot(), before);
	s.editPart("fx-settings", (p) => {
		p.settings.find((x) => x.path[0] === "effortLevel").value = "max";
	});
	const next = await s.run([], { [EFFORT_QUESTION]: "theirs" });
	assert.equal(next.asked.filter((q) => q.type === "key").length, 1);
	assert.equal(s.json(".claude/settings.json").effortLevel, "low");
});

test("a kept value of the user's that they delete is not filled in", async () => {
	const s = sandbox();
	s.write(SETTINGS, `{"effortLevel":"low"}`);
	await s.run(["--parts", "fx-settings", "--targets", "claude", "--yes"]);
	editJson(s, SETTINGS, (settings) => delete settings.effortLevel);
	const run = await s.run([]);
	assert.deepEqual(run.plan.changes, []);
	assert.match(run.out, /effortLevel.*kept earlier/);
});

test("an answer that no longer matters leaves the record", async () => {
	const s = sandbox();
	s.write(SETTINGS, `{"effortLevel":"low","env":{}}`);
	s.editPart("fx-settings", (part) =>
		part.settings.push({
			target: "claude",
			file: "~/.claude/settings.json",
			path: ["env", "FX"],
			value: "1",
		}),
	);
	editJson(s, SETTINGS, (settings) => (settings.env.FX = "2"));
	await s.run(["--parts", "fx-settings", "--targets", "claude", "--yes"]);
	const kept = () => s.json(STATE).kept.map((entry) => entry.location);
	assert.equal(kept().length, 2);

	// The user takes creedify's value after all, and creedify drops the other key.
	editJson(s, SETTINGS, (settings) => (settings.effortLevel = "xhigh"));
	s.editPart("fx-settings", (part) => part.settings.pop());
	const run = await s.run([]);
	assert.equal(run.code, 0, run.out);
	assert.deepEqual(kept(), []);
});

test("removing a part forgets the answers about it", async () => {
	const s = sandbox();
	s.write(SETTINGS, `{"effortLevel":"low"}`);
	await s.run(["--parts", "fx-settings", "--targets", "claude", "--yes"]);
	await s.run(["--parts", "fx-skills", "--targets", "claude", "--yes"]);
	const removed = await s.run(["remove", "fx-settings", "--yes"]);
	assert.equal(removed.code, 0, removed.out);
	assert.deepEqual(s.json(STATE).kept, []);
});

const MEMORY = ".claude/CLAUDE.md";
const install = (s, parts, targets = "claude") =>
	runOk(s, ["--parts", parts, "--targets", targets, "--yes"]);

// The user keeps an edit of the block against the rule that fx-skills brings, then undoes the edit.
async function undoneBox(first, targets) {
	const s = sandbox();
	for (const id of ["fx-skills", "fx-settings"]) {
		s.editPart(id, (part) => {
			part.rules = [{ ...RULE, id, rule: `Of ${id}.` }];
		});
	}
	await install(s, first, targets);
	const unedited = s.read(MEMORY);
	s.write(MEMORY, unedited.replace("Priority:", "My priority:"));
	await runOk(s, ["--parts", "fx-skills", "--targets", "claude"], THEIRS);
	assert.equal(s.json(STATE).kept.length, 1);
	s.write(MEMORY, unedited);
	return s;
}

const LOCAL_RULES = JSON.stringify({
	preferences: { hard: [{ ...RULE, id: "memo", rule: "Rule memo." }] },
});

// In each of these creedify's own block is in the file again, with another value than the declined.
const OWN_AGAIN = {
	"a removal that leaves the block as it is": {
		change: (s) => runOk(s, ["remove", "fx-skills", "--yes"]),
	},
	"a removal that writes the block": {
		first: "fx-rules,fx-settings",
		change: (s) => runOk(s, ["remove", "fx-settings", "--yes"]),
	},
	"the memorize command": { change: (s) => memorize(s, "memo") },
	"the render script": {
		change(s) {
			s.write(LOCAL, LOCAL_RULES);
			return render(s);
		},
	},
};

for (const [name, { first = "fx-rules", change }] of Object.entries(
	OWN_AGAIN,
)) {
	test(`${name} forgets the answer about an edit that is undone`, async () => {
		const s = await undoneBox(first);
		const { code } = await change(s);
		assert.equal(code, 0);
		rmSync(s.path(LOCAL), { force: true });
		// The value that was declined is due once more.
		const again = await install(s, `${first},fx-skills`);
		assert.doesNotMatch(again.out, /kept earlier/);
		assert.match(s.read(MEMORY), /Of fx-skills\./);
		assert.doesNotMatch(s.read(MEMORY), /Rule memo\./);
	});
}

test("a removal keeps the answer about an edit that is still there", async () => {
	const s = await undoneBox("fx-rules");
	s.write(MEMORY, s.read(MEMORY).replace("Priority:", "My priority:"));
	const edited = s.read(MEMORY);
	await runOk(s, ["remove", "fx-skills", "--yes"]);
	assert.equal(s.json(STATE).kept.length, 1);
	const again = await install(s, "fx-skills");
	assert.match(again.out, /the rules block: kept earlier/);
	assert.equal(s.read(MEMORY), edited);
});

test("a part that leaves one agent forgets the answers about it there", async () => {
	const s = await undoneBox("fx-rules", "claude,codex");
	const parts = ["fx-skills"];
	await runOk(s, ["--targets", "claude"], { parts, confirm: true });
	assert.ok(!s.exists(MEMORY));
	const again = await install(s, "fx-rules");
	assert.doesNotMatch(again.out, /kept earlier/);
	assert.match(s.read(MEMORY), /Of fx-skills\./);
});

test("an answer about a setting goes from the agent that the part leaves, and from no other", async () => {
	const s = sandbox();
	s.write(SETTINGS, `{"effortLevel":"low"}`);
	s.write(".codex/config.toml", 'model = "mine"\n');
	await install(s, "fx-settings,fx-skills", "claude,codex");
	const targetsKept = () => s.json(STATE).kept.map(({ target }) => target);
	assert.deepEqual(targetsKept().sort(), ["claude", "codex"]);

	const parts = ["fx-skills"];
	await runOk(s, ["--targets", "claude"], { parts, confirm: true });
	assert.deepEqual(targetsKept(), ["codex"]);
	const again = await s.run(
		["--parts", "fx-settings", "--targets", "claude,codex"],
		{ [EFFORT_QUESTION]: "theirs", confirm: true },
	);
	assert.equal(again.code, 0, again.out);
	assert.ok(asked(again).includes(EFFORT_QUESTION));
	assert.match(again.out, /model: kept earlier/);
});

test("an answer about an agent that creedify does not know stops no run and is forgotten", async () => {
	const s = await installed("fx-rules");
	editJson(s, STATE, ({ kept }) =>
		kept.push({
			kind: "block",
			target: "other",
			location: ".other/AGENTS.md",
			part: "fx-rules",
			declined: "x",
		}),
	);
	s.editPart("fx-rules", (part) => (part.rules = [RULE]));
	await runOk(s, ["--parts", "fx-rules", "--targets", "claude", "--yes"]);
	assert.match(s.read(".claude/CLAUDE.md"), /A fixture rule\./);
	assert.deepEqual(s.json(STATE).kept, []);
});

test("a kept answer that is none stops no run", async () => {
	for (const argv of [
		["--parts", "fx-rules", "--targets", "claude"],
		["remove", "fx-skills"],
		["remove"],
	]) {
		const s = await installed("fx-rules,fx-skills");
		editJson(s, STATE, ({ kept }) => kept.push(null));
		s.editPart("fx-rules", (part) => (part.rules = [RULE]));
		await runOk(s, [...argv, "--yes"]);
	}
});

test("unchanged later runs with skipped things write nothing", async () => {
	const s = sandbox();
	s.write(SETTINGS, `{"effortLevel":"low"}`);
	s.write(".claude/skills/shaping-specs/SKILL.md", "mine\n");
	await s.run(["--yes"]);
	const before = s.snapshot();
	const yes = await s.run(["--yes"]);
	assert.equal(yes.code, 0, yes.out);
	assert.deepEqual(yes.plan.changes, []);
	assert.deepEqual(s.snapshot(), before);
	// A skipped skill is asked about again, and leaving it writes nothing either.
	const skill = "skill:claude:.claude/skills/shaping-specs";
	const run = await s.run([], { [skill]: "skip" });
	assert.deepEqual(asked(run), [skill]);
	assert.equal(run.asked.filter((q) => q.type === "confirm").length, 0);
	assert.deepEqual(s.snapshot(), before);
});

test("remembering an answer shows and stores nothing of the user's entry", async () => {
	const s = sandbox({ targets: ["claude"] });
	const entry = { command: "own", env: { API_TOKEN: "marker-of-theirs" } };
	s.write(".claude.json", JSON.stringify({ mcpServers: { fx: entry } }));
	const run = ["--parts", "fx-mcp", "--targets", "claude", "--yes"];
	const first = await s.run(run);
	const later = await s.run(run);
	assert.match(later.out, /kept earlier/);
	for (const text of [first.out, later.out, s.read(STATE)]) {
		assert.doesNotMatch(text, /marker-of-theirs/);
	}
});
