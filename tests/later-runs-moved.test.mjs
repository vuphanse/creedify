// An item that another part declares now, because it was moved there or its part was renamed,
// changes owner where it is.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CONFIG, items, SETTINGS, STATE } from "./helpers/install.mjs";
import { runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

const CLAUDE = ".claude.json";
const BLOCK = ".claude/CLAUDE.md";
const LOW = `{"effortLevel":"low"}`;
const MACHINE = [SETTINGS, CONFIG, CLAUDE, BLOCK, ".codex/AGENTS.md"];

async function installed(parts, prepare = () => {}) {
	const s = sandbox();
	prepare(s);
	await runOk(s, ["--parts", parts, "--yes"]);
	return s;
}

const machine = (s) =>
	MACHINE.filter((rel) => s.exists(rel)).map((rel) => [rel, s.read(rel)]);

const without = (item) => {
	const copy = { ...item };
	delete copy.part;
	return copy;
};

// Runs again and checks that only the owner of `from`'s items changed.
async function handsOver(s, from, to) {
	const files = machine(s);
	const before = items(s);
	const run = await runOk(s, ["--yes"]);
	assert.doesNotMatch(run.out, /changed after the preview|uninstall/);
	assert.deepEqual(machine(s), files);
	assert.deepEqual(
		items(s).map(without),
		before.map(without),
		"prior and value are kept",
	);
	assert.ok(items(s).some((item) => item.part === to));
	assert.ok(!items(s).some((item) => item.part === from));
	const snapshot = s.snapshot();
	const again = await runOk(s, ["--yes"]);
	assert.deepEqual(again.plan.changes, []);
	assert.deepEqual(s.snapshot(), snapshot);
}

function moveSettings(s) {
	let taken;
	s.editPart("fx-settings", (part) => {
		const { settings, lists, hooks } = part;
		taken = { settings, lists, hooks };
		Object.assign(part, { settings: [], lists: [], hooks: [] });
	});
	s.editPart("fx-skills", (part) => Object.assign(part, taken));
}

test("a key, list entries and a hook that move to another part stay", async () => {
	const s = await installed("fx-settings,fx-skills", (box) =>
		box.write(SETTINGS, `{"env":{"A":"1"}}`),
	);
	moveSettings(s);
	await handsOver(s, "fx-settings", "fx-skills");
	await runOk(s, ["remove", "fx-skills", "--yes"]);
	assert.deepEqual(s.json(SETTINGS), { env: { A: "1" } });
});

test("a key, list entries and a hook of a renamed part stay", async () => {
	const s = await installed("fx-settings", (box) => box.write(SETTINGS, LOW));
	s.renamePart("fx-settings", "fx-renamed");
	await handsOver(s, "fx-settings", "fx-renamed");
	const state = s.json(STATE);
	assert.equal(state.parts["fx-settings"], undefined);
	// The answer about the user's own value goes with the part.
	assert.equal(s.json(SETTINGS).effortLevel, "low");
	assert.deepEqual(
		state.kept.map((entry) => entry.part),
		["fx-renamed"],
	);
});

test("a moved key with a new value is updated, keeping what was there first", async () => {
	const s = await installed("fx-settings,fx-skills");
	const [{ prior }] = items(s, "key");
	moveSettings(s);
	s.editPart("fx-skills", (part) => (part.settings[0].value = "max"));
	await runOk(s, ["--yes"]);
	assert.equal(s.json(SETTINGS).effortLevel, "max");
	const [item] = items(s, "key");
	assert.equal(item.part, "fx-skills");
	assert.deepEqual(item.prior, prior);
});

test("MCP entries that move to another part stay", async () => {
	const s = await installed("fx-mcp,fx-skills");
	let entries;
	s.editPart("fx-mcp", (part) => {
		entries = part.mcp;
		part.mcp = [];
	});
	s.editPart("fx-skills", (part) => (part.mcp = entries));
	s.clearCalls();
	await handsOver(s, "fx-mcp", "fx-skills");
	assert.deepEqual(s.calls("claude"), []);
});

test("MCP entries of a renamed part stay", async () => {
	const s = await installed("fx-mcp");
	s.renamePart("fx-mcp", "fx-server");
	s.clearCalls();
	await handsOver(s, "fx-mcp", "fx-server");
	assert.deepEqual(s.calls("claude"), []);
});

function moveSkills(s) {
	let skills;
	s.editPart("fx-skills", (part) => {
		skills = part.skills;
		part.skills = [];
	});
	s.editPart("fx-settings", (part) => (part.skills = skills));
}

test("skills that move to another part stay", async () => {
	const s = await installed("fx-skills,fx-settings");
	moveSkills(s);
	await handsOver(s, "fx-skills", "fx-settings");
});

test("skills that move to a part that --parts does not name stay", async () => {
	const s = await installed("fx-skills,fx-settings");
	moveSkills(s);
	const folders = s.skillFolders();
	const prior = items(s, "skill").map((item) => item.prior);
	await runOk(s, ["--parts", "fx-skills", "--yes"]);
	assert.deepEqual(s.skillFolders(), folders);
	const after = items(s, "skill");
	assert.ok(after.every((item) => item.part === "fx-settings"));
	assert.deepEqual(
		after.map((item) => item.prior),
		prior,
	);
});

test("skills of a renamed part stay", async () => {
	const s = await installed("fx-skills");
	s.renamePart("fx-skills", "fx-renamed");
	s.editPart("fx-requires", (part) => (part.requires = ["fx-renamed"]));
	await handsOver(s, "fx-skills", "fx-renamed");
});

test("the rules block of a renamed renderer stays", async () => {
	const s = await installed("fx-rules");
	s.renamePart("fx-rules", "fx-block");
	await handsOver(s, "fx-rules", "fx-block");
});

test("the rules block moves to another renderer", async () => {
	const s = await installed("fx-rules,fx-skills");
	s.editPart("fx-rules", (part) => (part.rendersRules = false));
	s.editPart("fx-skills", (part) => (part.rendersRules = true));
	await handsOver(s, "fx-rules", "fx-skills");
});

test("a renamed part that cannot be installed keeps what it has", async () => {
	const s = await installed("fx-settings");
	s.renamePart("fx-settings", "fx-renamed");
	s.editPart("fx-renamed", (part) => {
		part.needs = [{ command: "nowhere", hint: "get it" }];
	});
	const files = machine(s);
	await runOk(s, ["--yes"]);
	assert.deepEqual(machine(s), files);
	assert.ok(items(s).every((item) => item.part === "fx-renamed"));
});
