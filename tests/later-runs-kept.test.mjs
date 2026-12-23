// "Keep yours" is remembered until creedify's value changes, so that later runs stay quiet.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	installed,
	keyId,
	questions,
	SETTINGS,
	STATE,
	under,
} from "./helpers/install.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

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
