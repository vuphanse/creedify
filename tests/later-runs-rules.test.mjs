// The rules block on later runs: which parts give it rules, which agents it counts as installed
// on, and what memorize writes into it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { items, STATE } from "./helpers/install.mjs";
import { editState, runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { repoFilePath } from "./helpers/test-paths.mjs";

const CLAUDE = ".claude/CLAUDE.md";
const CODEX = ".codex/AGENTS.md";
const LOCAL = ".creedify/preferences.local.json";
const MEMORIZE = repoFilePath("scripts/memorize-preference.mjs");

function memorize(s, id, more = []) {
	const args = [
		...["--kind", "hard", "--id", id, "--category", "testing"],
		...["--rule", `Rule ${id}.`, ...more],
	];
	return spawnSync(process.execPath, [MEMORIZE, ...args], {
		env: { ...s.env, HOME: s.home },
		encoding: "utf8",
	});
}

const giveRule = (s, part, id) =>
	s.editPart(part, (definition) => {
		definition.rules = [{ id, category: "testing", rule: `Do ${id}.` }];
	});

const blockItems = (s) => items(s, "block").map((item) => item.target);

test("part rules render only with working-setup", async () => {
	const s = sandbox({ parts: "real", targets: ["claude"] });
	const alone = await runOk(s, ["--parts", "ai-cortex", "--yes"]);
	assert.match(alone.out, /the rules of .*ai-cortex.*which is not installed/);
	assert.ok(!s.exists(CLAUDE));

	await runOk(s, ["--parts", "working-setup", "--yes"]);
	// The profile's own rules name ai-cortex too, so the match is on the part's words.
	const rule = /use ai-cortex for codebase search/;
	assert.match(s.read(CLAUDE), rule);

	await runOk(s, ["remove", "ai-cortex", "--yes"]);
	assert.doesNotMatch(s.read(CLAUDE), rule);
	assert.match(s.read(CLAUDE), /PERSONAL-PREFERENCES/);
	const later = await s.run([]);
	assert.deepEqual(later.plan.changes, []);
});

test("memorize after an install updates recorded targets only", async () => {
	const s = sandbox();
	await runOk(s, ["--parts", "fx-rules", "--targets", "claude", "--yes"]);
	const result = memorize(s, "memo");
	assert.equal(result.status, 0, result.stderr);
	assert.match(s.read(CLAUDE), /Rule memo\./);
	assert.ok(!s.exists(CODEX));
	assert.deepEqual(blockItems(s), ["claude"]);
	const before = s.snapshot();
	const next = await s.run([]);
	assert.deepEqual(next.plan.changes, []);
	assert.deepEqual(
		next.asked.filter((a) => a.type !== "checklist"),
		[],
	);
	assert.deepEqual(s.snapshot(), before);
});

test("memorize writes no block where creedify installed none", async () => {
	const s = sandbox();
	await runOk(s, ["--parts", "fx-skills", "--yes"]);
	const result = memorize(s, "memo");
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /working-setup.*\.\/install\.sh/);
	assert.match(s.read(LOCAL), /Rule memo\./);
	assert.ok(!s.exists(CLAUDE));
	assert.ok(!s.exists(CODEX));

	// Without a record creedify has no say, and every agent gets the block.
	const bare = sandbox();
	const rendered = memorize(bare, "memo");
	assert.equal(rendered.status, 0, rendered.stderr);
	assert.match(bare.read(CLAUDE), /Rule memo\./);
	assert.match(bare.read(CODEX), /Rule memo\./);
});

test("memorize leaves a block that the user edited, and keeps the preference", async () => {
	const s = sandbox();
	await runOk(s, ["--parts", "fx-rules", "--targets", "claude,codex", "--yes"]);
	const edited = s.read(CLAUDE).replace("### ", "by hand\n\n### ");
	s.write(CLAUDE, edited);
	const result = memorize(s, "memo");
	assert.equal(result.status, 0, result.stderr);
	assert.equal(s.read(CLAUDE), edited);
	assert.match(result.stdout, /~\/\.claude\/CLAUDE\.md.*\.\/install\.sh/);
	assert.match(s.read(CODEX), /Rule memo\./);
	assert.match(s.read(LOCAL), /Rule memo\./);

	// A block that the user took out is not put back.
	s.write(CODEX, "mine\n");
	const gone = memorize(s, "again");
	assert.equal(gone.status, 0, gone.stderr);
	assert.equal(s.read(CODEX), "mine\n");
	assert.match(gone.stdout, /AGENTS\.md/);
});

test("memorize writes the block from the file it was given", async () => {
	const s = sandbox();
	await runOk(s, ["--parts", "fx-rules", "--targets", "claude", "--yes"]);
	const file = join(s.root, "own.json");
	const result = memorize(s, "elsewhere", ["--file", file]);
	assert.equal(result.status, 0, result.stderr);
	assert.match(s.read(CLAUDE), /Rule elsewhere\./);
	assert.ok(!s.exists(LOCAL));
});

test("a part's rules go to a block that is installed by its items", async () => {
	const s = sandbox();
	giveRule(s, "fx-skills", "one");
	await runOk(s, [
		...["--parts", "fx-rules,fx-skills"],
		...["--targets", "claude,codex", "--yes"],
	]);
	// As a run cut off before the block's part was marked as done leaves it.
	editState(s, (record) => (record.parts["fx-rules"].targets = []));
	giveRule(s, "fx-skills", "two");
	const run = await runOk(s, ["--parts", "fx-skills", "--yes"]);
	assert.doesNotMatch(run.out, /not installed/);
	assert.match(s.read(CLAUDE), /Do two\./);
	assert.match(s.read(CODEX), /Do two\./);
});

test("rules that reach no block on an agent are named with that agent", async () => {
	const s = sandbox();
	await runOk(s, ["--parts", "fx-rules", "--targets", "claude", "--yes"]);
	giveRule(s, "fx-skills", "one");
	const run = await runOk(s, [
		...["--parts", "fx-skills"],
		...["--targets", "claude,codex", "--yes"],
	]);
	assert.match(run.out, /the rules of Fixture skills.*not installed on Codex/);
	assert.doesNotMatch(run.out, /not installed on Claude/);
	assert.match(s.read(CLAUDE), /Do one\./);
});

// The user declined the rule of fx-mcp and undid the edit, so only the answer is left to forget.
async function declinedBox() {
	const s = sandbox({ targets: ["claude"] });
	giveRule(s, "fx-skills", "one");
	giveRule(s, "fx-settings", "two");
	giveRule(s, "fx-mcp", "three");
	await runOk(s, ["--parts", "fx-rules,fx-skills,fx-settings", "--yes"]);
	const unedited = s.read(CLAUDE);
	s.write(CLAUDE, unedited.replace("### ", "by hand\n\n### "));
	await runOk(s, ["--parts", "fx-mcp", "--yes"]);
	s.write(CLAUDE, unedited);
	return { s, unedited };
}

test("a block is never written in another order without a word", async () => {
	const { s, unedited } = await declinedBox();
	// The rules part is skipped with the part it needs, so that only the removal looks at the block.
	s.addPart({ id: "x", label: "X", description: "X", targets: ["codex"] });
	s.editPart("fx-rules", (part) => (part.requires = ["x"]));
	const ids = ["fx-mcp", "fx-settings", "fx-skills", "x", "fx-rules"];
	const order = join(s.root, "p", "order.json");
	writeFileSync(order, JSON.stringify([...ids, "fx-requires"]));
	const parts = ids.filter((id) => id !== "fx-mcp");
	const run = await runOk(s, [], { parts, confirm: true });
	assert.match(run.out, /fx-rules: requires x, which is skipped/);
	const text = s.read(CLAUDE);
	const isNamed = /CLAUDE\.md: update the rules block/.test(run.out);
	assert.equal(isNamed, text !== unedited, run.out);
	assert.doesNotMatch(text, /Do three\./);
});

test("a removal that fails adds no declined rule to the block", async () => {
	const { s, unedited } = await declinedBox();
	s.clearCalls();
	s.claude.fail(1, "boom");
	const run = await s.run(["remove", "fx-mcp", "--yes"]);
	assert.equal(run.code, 1);
	assert.equal(s.read(CLAUDE), unedited);
	await runOk(s, ["remove", "fx-mcp", "--yes"]);
	assert.equal(s.read(CLAUDE), unedited);
	assert.deepEqual(s.json(STATE).kept, []);
});

test("a run records an agent that a cut off run had finished", async () => {
	const s = sandbox();
	await runOk(s, ["--parts", "fx-skills", "--targets", "claude", "--yes"]);
	editState(s, (record) => (record.parts["fx-skills"].targets = []));
	const run = await s.run([], { confirm: true });
	assert.equal(run.code, 0, run.out);
	assert.equal(run.asked.filter((a) => a.type === "confirm").length, 1);
	assert.deepEqual(s.json(STATE).parts["fx-skills"].targets, ["claude"]);
	const before = s.snapshot();
	const again = await s.run([]);
	assert.equal(again.code, 0, again.out);
	assert.deepEqual(s.snapshot(), before);
});
