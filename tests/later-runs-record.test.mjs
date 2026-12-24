// A definition that changed in a way that only creedify's record shows, and runs in which nothing
// changed at all.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { STATE } from "./helpers/install.mjs";
import { AGENTS, realSandbox } from "./helpers/lived-in.mjs";
import { runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

const CLAUDE = ".claude/CLAUDE.md";
const ONLY_RECORD = /only creedify's record changes, for My extra part/;

const setting = (key) => ({
	target: "claude",
	file: "~/.claude/settings.json",
	path: [key],
	value: "on",
});

const EXTRA = {
	id: "my-extra",
	label: "My extra part",
	description: "A setting, two skills and a rule of my own",
	requires: ["fx-skills", "fx-settings"],
	settings: [setting("extraKey")],
	skills: [
		{ from: "corpus", name: "authoring-skills", targets: ["claude", "codex"] },
		{ from: "corpus", name: "using-shakespii" },
	],
	rules: [{ id: "extra", category: "testing", rule: "Old rule." }],
};
const withRule = (rule) => ({
	...EXTRA,
	rules: [{ ...EXTRA.rules[0], rule }],
});

const recordOf = (s, id = "my-extra") => s.json(STATE).parts[id];

async function extraBox() {
	const s = sandbox();
	const folder = join(s.root, "extra");
	const flags = ["--extra-parts", folder, "--targets", "claude"];
	const define = (part) => s.addPart(part, folder);
	define(EXTRA);
	await runOk(s, [...flags, "--parts", "my-extra", "--yes"]);
	const run = (answers, ...more) =>
		runOk(s, [...flags, "--parts", "my-extra", ...more], answers);
	return { s, define, run };
}

async function silent(s, run) {
	const before = s.snapshot();
	const again = await run();
	assert.match(again.out, /^Nothing to change\.$/m);
	assert.deepEqual(
		again.asked.filter((entry) => entry.type === "confirm"),
		[],
	);
	assert.deepEqual(s.snapshot(), before);
}

test("a rule that changed while no block is installed is the one rendered later", async () => {
	const { s, define, run } = await extraBox();
	define(withRule("New rule."));
	const update = await run({}, "--yes");
	assert.match(update.out, ONLY_RECORD);
	assert.equal(recordOf(s).rules[0].rule, "New rule.");
	await silent(s, () => run({}, "--yes"));

	// Without the folder only the record can say what the rule is.
	await runOk(s, ["--parts", "fx-rules", "--targets", "claude", "--yes"]);
	assert.match(s.read(CLAUDE), /New rule\./);
	assert.doesNotMatch(s.read(CLAUDE), /Old rule\./);
});

test("a change of the record alone is asked about, and only shown by a dry run", async () => {
	const { s, define, run } = await extraBox();
	define(withRule("New rule."));
	const before = s.snapshot();
	const dry = await run({}, "--dry-run");
	assert.match(dry.out, ONLY_RECORD);
	assert.deepEqual(s.snapshot(), before);

	const no = await run({ confirm: false });
	assert.match(no.asked.at(-1).text, /Bring the record up to date\?/);
	assert.match(no.out, /Nothing was changed\./);
	assert.deepEqual(s.snapshot(), before);

	await run({ confirm: true });
	assert.equal(recordOf(s).rules[0].rule, "New rule.");
	await silent(s, run);
});

test("every field that the record keeps of a part is brought up to date", async () => {
	const { s, define, run } = await extraBox();
	for (const [field, part] of Object.entries({
		label: { ...EXTRA, label: "Renamed" },
		requires: { ...EXTRA, requires: ["fx-skills"] },
		corpusSkills: {
			...EXTRA,
			skills: [
				{ ...EXTRA.skills[0], targets: ["claude"] },
				{ ...EXTRA.skills[1], targets: ["claude", "antigravity"] },
			],
		},
	})) {
		const before = recordOf(s)[field];
		define(part);
		const update = await run({}, "--yes");
		assert.match(update.out, /only creedify's record changes/, field);
		assert.notDeepEqual(recordOf(s)[field], before, field);
		await silent(s, () => run({}, "--yes"));
	}
});

test("the order of a list or of keys that means nothing is no change", async () => {
	const { s, define, run } = await extraBox();
	const { id, category, rule } = EXTRA.rules[0];
	define({
		...EXTRA,
		targets: ["antigravity", "codex", "claude"],
		requires: EXTRA.requires.toReversed(),
		skills: EXTRA.skills.toReversed().map((skill) => ({
			...skill,
			targets: (
				skill.targets ?? ["claude", "codex", "antigravity"]
			).toReversed(),
		})),
		rules: [{ rule, category, id }],
	});
	await silent(s, run);
});

test("a run for one of the agents a part is installed on is no change", async () => {
	const s = sandbox({ targets: AGENTS });
	const folder = join(s.root, "extra");
	s.addPart({ ...EXTRA, requires: [] }, folder);
	const extra = ["--extra-parts", folder];
	await runOk(s, [...extra, "--targets", AGENTS.join(), "--yes"]);
	for (const target of AGENTS) {
		await silent(s, () => runOk(s, [...extra, "--targets", target, "--yes"]));
	}
	assert.deepEqual(recordOf(s).targets, AGENTS);
});

const COMBINATIONS = [1, 2, 3, 4, 5, 6, 7].map((bits) =>
	AGENTS.filter((_, i) => bits & (1 << i)),
);

for (const [name, box] of [
	["the fixture parts", () => sandbox({ targets: AGENTS })],
	["the real parts", () => realSandbox()],
]) {
	test(`an unchanged run of ${name} and an extra one is silent on every combination of agents`, async () => {
		for (const targets of COMBINATIONS) {
			const s = box();
			const folder = join(s.root, "extra");
			s.addPart({ ...EXTRA, requires: [] }, folder);
			const extra = ["--extra-parts", folder];
			await runOk(s, [...extra, "--targets", targets.join(), "--yes"]);
			assert.deepEqual(recordOf(s).targets, targets);
			await silent(s, () => runOk(s, extra));
			await silent(s, () => runOk(s, ["--yes"]));
		}
	});
}
