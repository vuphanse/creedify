// A part has, on each agent, the rules that the last run covering that agent gave it: whatever
// writes a block later, a run for one agent does not change what another one reads.
import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { test } from "node:test";
import { items, STATE } from "./helpers/install.mjs";
import { editState, runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { memorize, render } from "./helpers/scripts.mjs";

const CLAUDE = ".claude/CLAUDE.md";
const CODEX = ".codex/AGENTS.md";
const PART = "fx-skills";

const ruleOf = (id, rule) => ({ id, category: "testing", rule });
const define = (s, ...texts) =>
	s.editPart(PART, (part) => {
		part.rules = texts.map((text) => ruleOf("own", text));
	});
const saveMemo = (s) =>
	s.write(
		".creedify/preferences.local.json",
		JSON.stringify({ preferences: { hard: [ruleOf("memo", "Rule memo.")] } }),
	);
const recordOf = (s) => s.json(STATE).parts[PART];
const textsOf = (rules) => rules.map(({ rule }) => rule);
const run = (s, parts, targets) =>
	runOk(s, ["--parts", parts, "--targets", targets, "--yes"]);

// Installed on both agents with the old rule, then brought up to date on Claude Code alone.
async function updatedBox(...texts) {
	const s = sandbox();
	define(s, "Old rule.");
	await run(s, `fx-rules,${PART}`, "claude,codex");
	define(s, ...texts);
	await run(s, PART, "claude");
	assert.doesNotMatch(s.read(CLAUDE), /Old rule\./);
	assert.match(s.read(CODEX), /Old rule\./);
	return s;
}

const ok = async (script) => {
	const { code, stdout, stderr } = await script;
	assert.equal(code, 0, stdout + stderr);
};

// Each of these writes the block of Codex again, or works out whether it has to be.
const LATER = {
	"the memorize command": (s) => ok(memorize(s, "memo")),
	"the render script": async (s) => {
		saveMemo(s);
		await ok(render(s));
	},
	"the removal of another part": async (s) => {
		s.editPart("fx-settings", (part) => {
			part.rules = [ruleOf("other", "Of others.")];
		});
		await run(s, "fx-settings", "codex");
		assert.match(s.read(CODEX), /Of others\./);
		await runOk(s, ["remove", "fx-settings", "--yes"]);
		assert.doesNotMatch(s.read(CODEX), /Of others\./);
	},
	"a run for the block alone": (s) => run(s, "fx-rules", "codex"),
};

for (const [name, later] of Object.entries(LATER)) {
	test(`${name} leaves an agent the rules that its own last run gave it`, async () => {
		const s = await updatedBox("New rule.");
		await later(s);
		assert.match(s.read(CLAUDE), /New rule\./);
		assert.match(s.read(CODEX), /Old rule\./);
		assert.doesNotMatch(s.read(CODEX), /New rule\./);
		if (/script|command/.test(name)) {
			assert.match(s.read(CODEX), /Rule memo\./);
		}
		const { rules, earlierRules } = recordOf(s);
		assert.deepEqual(textsOf(rules), ["New rule."]);
		assert.deepEqual(Object.keys(earlierRules), ["codex"]);
		assert.deepEqual(textsOf(earlierRules.codex), ["Old rule."]);

		await run(s, PART, "codex");
		assert.match(s.read(CODEX), /New rule\./);
		assert.doesNotMatch(s.read(CODEX), /Old rule\./);
		assert.ok(!("earlierRules" in recordOf(s)));
	});
}

test("the rule of an agent that was left out comes with a block installed later", async () => {
	const s = sandbox();
	define(s, "Old rule.");
	await run(s, PART, "claude,codex");
	await run(s, "fx-rules", "claude");
	define(s, "New rule.");
	await run(s, PART, "claude");
	await run(s, "fx-rules", "codex");
	assert.match(s.read(CLAUDE), /New rule\./);
	assert.match(s.read(CODEX), /Old rule\./);
	assert.doesNotMatch(s.read(CODEX), /New rule\./);
});

test("two agents that were left out at different times each keep their own rules", async () => {
	const s = sandbox({ targets: ["claude", "codex", "antigravity"] });
	const files = [CLAUDE, CODEX, ".gemini/AGENTS.md"];
	define(s, "Rule 1.");
	await run(s, `fx-rules,${PART}`, "claude,codex,antigravity");
	define(s, "Rule 2.");
	await run(s, PART, "claude,codex");
	define(s, "Rule 3.");
	await run(s, PART, "claude");
	await ok(memorize(s, "memo"));
	const shown = files.map((file) => s.read(file).match(/Rule \d/g));
	assert.deepEqual(shown, [["Rule 3"], ["Rule 2"], ["Rule 1"]]);

	// Back to what one of them has, which is then no exception any more.
	define(s, "Rule 1.");
	await run(s, PART, "claude");
	assert.deepEqual(Object.keys(recordOf(s).earlierRules), ["codex"]);
	await runOk(s, [], { parts: ["fx-rules", PART], targets: ["claude"] });
	assert.deepEqual(recordOf(s).targets, ["claude"]);
	assert.ok(!("earlierRules" in recordOf(s)));
});

test("an unchanged run beside an agent with earlier rules is silent", async () => {
	const s = await updatedBox("New rule.");
	const before = s.snapshot();
	const again = await run(s, PART, "claude");
	assert.match(again.out, /^Nothing to change\.$/m);
	assert.deepEqual(s.snapshot(), before);
});

test("a rule that one agent lost already goes from the other with its part", async () => {
	for (const how of ["remove", "untick"]) {
		const s = await updatedBox();
		const argv = { remove: ["remove", PART, "--yes"], untick: [] }[how];
		const { out } = await runOk(s, argv, { parts: ["fx-rules"] });
		assert.match(out, /~\/\.codex\/AGENTS\.md: update the rules block/);
		assert.doesNotMatch(out, /CLAUDE\.md: update the rules block/);
		assert.doesNotMatch(s.read(CODEX), /Old rule\./);
		assert.match(s.read(CODEX), /PERSONAL-PREFERENCES/);
		assert.equal(items(s, "block").length, 2);
	}
});

const lead = (s) => symlinkSync(s.path(CLAUDE), s.path(CODEX));

test("agents that read one block get its new rules together", async () => {
	const s = sandbox();
	lead(s);
	define(s, "Old rule.");
	await run(s, `fx-rules,${PART}`, "claude,codex");
	define(s, "New rule.");
	await run(s, PART, "claude");
	assert.ok(!("earlierRules" in recordOf(s)));
	await runOk(s, [], { parts: ["fx-rules", PART], targets: ["codex"] });
	assert.match(s.read(CLAUDE), /New rule\./);
	assert.doesNotMatch(s.read(CLAUDE), /Old rule\./);
});

test("a shared block loses the rules of an agent whose block goes", async () => {
	const s = sandbox();
	lead(s);
	define(s, "Old rule.");
	await run(s, "fx-rules", "claude,codex");
	await run(s, PART, "codex");
	assert.match(s.read(CLAUDE), /Old rule\./);
	// The part stays on Codex, and the block for Claude Code, which does not have the part.
	await runOk(s, ["--targets", "codex"], { parts: [PART] });
	assert.deepEqual(recordOf(s).targets, ["codex"]);
	assert.match(s.read(CLAUDE), /PERSONAL-PREFERENCES/);
	assert.doesNotMatch(s.read(CLAUDE), /Old rule\./);
});

// The user's edit kept the old rule in the block while an update took it off the record.
async function editedBox() {
	const s = sandbox();
	define(s, "Old rule.");
	await run(s, `fx-rules,${PART}`, "claude");
	const installed = s.read(CLAUDE);
	s.write(CLAUDE, installed.replace("### ", "by hand\n\n### "));
	define(s);
	await run(s, PART, "claude");
	assert.match(s.read(CLAUDE), /by hand[^]*Old rule\./);
	return { s, installed };
}

test("a removal brings a block up to date that an undone edit had kept behind", async () => {
	const { s, installed } = await editedBox();
	s.write(CLAUDE, installed);
	const { out } = await runOk(s, ["remove", PART, "--yes"]);
	assert.match(out, /~\/\.claude\/CLAUDE\.md: update the rules block/);
	assert.doesNotMatch(s.read(CLAUDE), /Old rule\./);
});

test("a removal takes out a rule that a run cut off before the block had left there", async () => {
	const s = sandbox();
	define(s, "Old rule.");
	await run(s, `fx-rules,${PART}`, "claude");
	// The part was done, and the block recorded as due but not written.
	editState(s, ({ parts, items: recorded }) => {
		parts[PART].rules = [];
		const block = recorded.find(({ kind }) => kind === "block");
		const before = { present: true, value: block.value };
		Object.assign(block, { status: "pending", before, value: "not written" });
	});
	await runOk(s, ["remove", PART, "--yes"]);
	assert.doesNotMatch(s.read(CLAUDE), /Old rule\./);
	assert.equal(items(s, "block")[0].status, "done");
});

test("a block that only had to be brought up to date does not make a removal fail", async () => {
	const { s, installed } = await editedBox();
	s.write(CLAUDE, installed);
	const mine = installed.replace("### ", "while the question was open\n\n### ");
	const confirm = () => Boolean(s.write(CLAUDE, mine));
	const { out } = await runOk(s, ["remove", PART], { confirm });
	assert.match(out, /Skipped:\n.*~\/\.claude\/CLAUDE\.md: the rules block/);
	assert.equal(s.read(CLAUDE), mine);
	assert.ok(!(PART in s.json(STATE).parts));
});

test("a removal without a rule on record never touches an edited block, nor fails for a broken one", async () => {
	const { s, installed } = await editedBox();
	const broken = installed.replace(/<!-- END[^]*/, "");
	for (const text of [s.read(CLAUDE), broken]) {
		s.write(CLAUDE, text);
		await runOk(s, ["remove", PART, "--yes"]);
		assert.equal(s.read(CLAUDE), text);
		assert.ok(!(PART in s.json(STATE).parts));
		s.write(CLAUDE, installed);
		await run(s, PART, "claude");
	}
});

test("a removal writes no block for an agent that the part was not on", async () => {
	const s = sandbox();
	await run(s, "fx-rules", "claude,codex");
	await run(s, PART, "claude");
	// What the block of Codex holds is not up to date, which is not this part's doing.
	saveMemo(s);
	const before = s.read(CODEX);
	await runOk(s, ["remove", PART, "--yes"]);
	assert.equal(s.read(CODEX), before);
	assert.match(s.read(CLAUDE), /Rule memo\./);
});
