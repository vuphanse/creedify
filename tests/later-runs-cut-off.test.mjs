// A run that stops after any of its writes is finished by running the command again.
import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { test } from "node:test";
import { repeatAfterEachCut } from "./helpers/cut-off.mjs";
import { items, SETTINGS, STATE } from "./helpers/install.mjs";
import { editState, runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

const CLAUDE = ".claude/CLAUDE.md";
const CODEX = ".codex/AGENTS.md";

test("a first install cut off after any write is finished by the next run", async () => {
	const s = sandbox();
	s.write(SETTINGS, `{"effortLevel":"low","env":{"A":"1"}}`);
	const states = await repeatAfterEachCut(s, ["--yes"]);
	assert.ok(states > 20, `only ${states} states`);
});

test("a removal that was cut off names its rule in a block that was edited since", async () => {
	const s = sandbox({ targets: ["claude"] });
	s.editPart("fx-skills", (part) => {
		part.skills = [];
		part.rules = [{ id: "a", category: "testing", rule: "Of skills." }];
	});
	await runOk(s, ["--parts", "fx-rules,fx-skills", "--yes"]);
	const record = s.json(STATE);
	const text = s.read(CLAUDE);
	await runOk(s, ["remove", "fx-skills", "--yes"]);
	const [{ value }] = items(s, "block");
	// As a removal leaves it that is killed once the new value is on record, before it is written.
	editState(s, (state) => {
		Object.assign(state, record);
		const block = state.items.find((item) => item.kind === "block");
		const before = { present: true, value: block.value };
		Object.assign(block, { before, value, status: "pending" });
	});
	const edited = text.replace("### ", "by hand\n\n### ");
	s.write(CLAUDE, edited);
	const run = await runOk(s, ["remove", "fx-skills", "--yes"]);
	assert.equal(s.read(CLAUDE), edited);
	assert.match(run.out, /take these rules out by hand: Of skills\./);
});

for (const shared of [false, true]) {
	const where = shared ? "from one shared file" : "from two files";
	test(`a removal cut off after any write takes the part's rule ${where} when it is repeated`, async () => {
		const s = sandbox();
		s.write(CLAUDE, "mine\n");
		if (shared) symlinkSync(s.path(CLAUDE), s.path(CODEX));
		s.editPart("fx-skills", (part) => {
			part.skills = [];
			part.rules = [{ id: "a", category: "testing", rule: "Of skills." }];
		});
		await runOk(s, ["--parts", "fx-rules,fx-skills", "--yes"]);
		assert.match(s.read(CODEX), /Of skills\./);
		const states = await repeatAfterEachCut(s, [
			"remove",
			"fx-skills",
			"--yes",
		]);
		assert.ok(states > 5, `only ${states} states`);
		assert.doesNotMatch(s.read(CODEX), /Of skills\./);
	});
}
