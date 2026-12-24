// A definition that changed in a way that only creedify's record shows, and runs in which nothing
// changed at all.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { STATE } from "./helpers/install.mjs";
import { AGENTS, realSandbox } from "./helpers/lived-in.mjs";
import { runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { STAND_INS } from "./helpers/stubs/box.mjs";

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
// The same part with nothing to put on the machine.
const PLAIN = {
	id: EXTRA.id,
	label: EXTRA.label,
	description: EXTRA.description,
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

// An extra part that has nothing but this rule, in a home where no block is installed.
function onlyRules(more) {
	const s = sandbox();
	const folder = join(s.root, "extra");
	const { id, rules } = EXTRA;
	s.addPart({ ...PLAIN, rules, ...more }, folder);
	const run = (answers, ...argv) =>
		runOk(s, ["--extra-parts", folder, ...argv], answers);
	const install = ["--parts", id, "--targets", "claude"];
	return { s, id, run, install };
}

test("a new part that has only a rule is put on record for the block to come", async () => {
	// With nothing on record, and beside another part.
	for (const before of [null, "fx-skills"]) {
		const { s, id, run, install } = onlyRules();
		if (before) {
			await run({}, "--parts", before, "--targets", "claude", "--yes");
		}
		const clean = s.snapshot();
		const dry = await run({}, ...install, "--dry-run");
		assert.match(dry.out, ONLY_RECORD);
		assert.match(
			dry.out,
			/the rules of My extra part: .*not installed; creedify keeps them on record/,
		);
		await run({ confirm: false }, ...install);
		assert.deepEqual(s.snapshot(), clean);

		await run({ confirm: true }, ...install);
		assert.deepEqual(recordOf(s).targets, ["claude"]);
		assert.ok(!s.exists(CLAUDE));
		await silent(s, () => run({}, ...install));
		await silent(s, () => run({}, "--yes"));

		// Without the folder, so that only the record can say what the rule is.
		await runOk(s, ["--parts", "fx-rules", "--targets", "claude", "--yes"]);
		assert.match(s.read(CLAUDE), /Old rule\./);
		await runOk(s, ["remove", id, "--yes"]);
		assert.doesNotMatch(s.read(CLAUDE), /Old rule\./);
	}
});

test("a part that has only a rule is ticked again, and unticking or removing it forgets it", async () => {
	const { s, id, run, install } = onlyRules();
	await run({}, "--parts", "fx-skills", "--targets", "claude", "--yes");
	await run({}, ...install, "--yes");
	const list = await run({ confirm: false });
	const { items } = list.asked.find(({ name }) => name === "parts");
	assert.deepEqual(
		items.filter(({ ticked }) => ticked).map((item) => item.id),
		["fx-skills", id],
	);
	await run({ parts: ["fx-skills"] });
	assert.ok(!recordOf(s));
	assert.ok(recordOf(s, "fx-skills"));

	const alone = onlyRules();
	await alone.run({}, ...install, "--yes");
	assert.ok(alone.s.exists(STATE));
	const { out } = await runOk(alone.s, ["remove", id, "--yes"]);
	assert.match(out, /deleted ~\/\.creedify\/state\.json/);
	assert.ok(!alone.s.exists(STATE));
});

test("a part with a rule whose need is missing is skipped whole, and not put on record", async () => {
	const needs = [{ command: "no-such-command", hint: "Get it." }];
	const { s, run, install } = onlyRules({ needs });
	const { out } = await run({}, ...install, "--yes");
	assert.match(out, /my-extra: .*no-such-command/);
	assert.doesNotMatch(out, /on record/);
	assert.ok(!s.exists(STATE));
});

test("a part whose only skill a later part supplies is on record for when that one goes", async () => {
	const s = sandbox();
	const flags = ["--targets", "claude", "--yes"];
	for (const id of ["later", "my-extra"]) {
		const folder = join(s.root, id);
		const skills = [{ from: "corpus", name: "authoring-skills" }];
		s.addPart({ ...PLAIN, id, skills }, folder);
		flags.unshift("--extra-parts", folder);
	}
	await runOk(s, ["--parts", "later", ...flags]);
	const both = ["--parts", "my-extra,later", ...flags];
	assert.match((await runOk(s, both)).out, ONLY_RECORD);
	assert.deepEqual(recordOf(s).targets, ["claude"]);
	await silent(s, () => runOk(s, both));

	const skill = ".claude/skills/authoring-skills/SKILL.md";
	await runOk(s, ["remove", "later", "--yes"]);
	assert.ok(s.exists(skill));
	await runOk(s, ["remove", "my-extra", "--yes"]);
	assert.ok(!s.exists(skill));
	assert.ok(!s.exists(STATE));
});

test("a new part whose only skill the user keeps is recorded once, and the skill stays theirs", async () => {
	const s = sandbox();
	const folder = join(s.root, "extra");
	const skills = [{ from: "corpus", name: "authoring-skills" }];
	s.addPart({ ...PLAIN, skills }, folder);
	const skill = ".claude/skills/authoring-skills/SKILL.md";
	s.write(skill, "mine\n");
	const flags = ["--targets", "claude", "--yes"];
	await runOk(s, ["--parts", "fx-settings", ...flags]);
	const run = () =>
		runOk(s, ["--extra-parts", folder, "--parts", "my-extra", ...flags]);
	assert.match((await run()).out, ONLY_RECORD);
	await silent(s, run);
	await runOk(s, ["remove", "my-extra", "--yes"]);
	assert.equal(s.read(skill), "mine\n");
	assert.ok(!recordOf(s));
});

// What keeps a chosen part off the record. A run must not say that it changes that.
const OUT_OF_REACH = {
	"lacks a command that it needs": {
		needs: [{ command: "no-such-command", hint: "Get it." }],
	},
	"needs a tool that is not to be installed": {
		cli: {
			...{ command: "whisper", package: "ai-whisper", minVersion: "0.24.0" },
			version: ["whisper", "--version"],
			install: ["npm", "install", "-g", "ai-whisper"],
			uninstall: ["npm", "uninstall", "-g", "ai-whisper"],
		},
	},
	"requires a part that is skipped": { requires: ["fx-bundle"] },
	"works only with another agent": { targets: ["codex"] },
	"names a skill that is not there": {
		skills: [{ from: "corpus", name: "no-such-skill" }],
	},
};

for (const [why, more] of Object.entries(OUT_OF_REACH)) {
	test(`a run is silent about the record of a part that ${why}`, async () => {
		for (const last of [[], ["--yes"]]) {
			const clis = STAND_INS.filter((command) => command !== "whisper");
			const s = sandbox({ parts: "fixture-cli", clis });
			const folder = join(s.root, "extra");
			s.addPart({ ...PLAIN, ...more }, folder);
			const run = () =>
				s.run(
					[
						...["--extra-parts", folder, "--parts", "fx-plain,my-extra"],
						...["--targets", "claude", ...last],
					],
					{ "cli:-:whisper": "no", confirm: true },
				);
			const { code } = await run();
			assert.ok(recordOf(s, "fx-plain"));
			assert.ok(!recordOf(s));
			await silent(s, async () => {
				const again = await run();
				assert.equal(again.code, code);
				assert.match(again.out, /my-extra: /);
				return again;
			});
		}
	});
}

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
