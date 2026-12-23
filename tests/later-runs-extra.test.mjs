// Parts from an extra folder on later runs, and who may supply the skills of a part that drops
// out.
import assert from "node:assert/strict";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { test } from "node:test";
import { items, STATE } from "./helpers/install.mjs";
import { runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { repoFilePath } from "./helpers/test-paths.mjs";

const CLAUDE = ".claude/CLAUDE.md";
const EXTRA_SKILL = ".claude/skills/authoring-skills/SKILL.md";

const EXTRA = {
	id: "my-extra",
	label: "My extra part",
	description: "A skill, a setting and a rule of my own",
	skills: [{ from: "corpus", name: "authoring-skills" }],
	settings: [
		{
			target: "claude",
			file: "~/.claude/settings.json",
			path: ["extraKey"],
			value: "on",
		},
	],
	rules: [{ id: "extra", category: "testing", rule: "Do extra." }],
};

test("extra parts are listed after creedify's and survive a plain run", async () => {
	const s = sandbox({ targets: ["claude"] });
	const folder = join(s.root, "extra");
	s.addPart(EXTRA, folder);
	const first = await s.run(["--extra-parts", folder], {
		parts: ["fx-rules", "my-extra"],
		confirm: true,
	});
	assert.equal(first.code, 0, first.out);
	const list = first.asked.find((entry) => entry.name === "parts");
	assert.equal(list.items.at(-1).id, "my-extra");
	assert.match(s.read(CLAUDE), /Do extra\./);

	rmSync(folder, { recursive: true });
	const before = s.snapshot();
	const plain = await s.run([]);
	assert.equal(plain.code, 0, plain.out);
	assert.deepEqual(plain.plan.changes, []);
	assert.deepEqual(s.snapshot(), before);

	const env = { ...s.env, HOME: s.home };
	const script = repoFilePath("scripts/memorize-preference.mjs");
	const args = ["--kind", "hard", "--id", "memo", "--category", "testing"];
	const memo = spawnSync(
		process.execPath,
		[script, ...args, "--rule", "Rule memo."],
		{ env, encoding: "utf8" },
	);
	assert.equal(memo.status, 0, memo.stderr);
	assert.match(s.read(CLAUDE), /Do extra\./);
	assert.match(s.read(CLAUDE), /Rule memo\./);
	assert.deepEqual((await s.run([])).plan.changes, []);

	await runOk(s, ["remove", "my-extra", "--yes"]);
	assert.doesNotMatch(s.read(CLAUDE), /Do extra\./);
	assert.ok(!s.exists(EXTRA_SKILL));
	assert.ok(!s.exists(".claude/settings.json"));
	assert.equal(s.json(STATE).parts["my-extra"], undefined);
});

test("only a skill known to be a dropped part's is supplied in its place", async () => {
	const s = sandbox({ parts: "fixture-cli", targets: ["claude"] });
	await runOk(s, ["--parts", "fx-plain", "--yes"]);
	// A skill that creedify has added since to the part that is not named below.
	s.editPart("fx-plain", (part) =>
		part.skills.push({ from: "corpus", name: "diagnosing-bugs" }),
	);
	s.whisper.emptyBundle = true;
	const run = await s.run(["--parts", "fx-bundle", "--yes"]);
	assert.equal(run.code, 1, run.out);
	assert.ok(!s.exists(".claude/skills/diagnosing-bugs"));
	assert.doesNotMatch(run.out, /diagnosing-bugs/);
	assert.equal(items(s, "skill").length, 1);
});
