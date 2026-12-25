// The two upgrade cases for a part whose CLI writes its own skills, run on any set of parts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { TARGETS } from "../../src/targets.mjs";
import { under } from "./install.mjs";
import { sandbox } from "./sandbox.mjs";

export const KEPT = ["ai-whisper-ralph", "ai-whisper-sdd"];
const skillFile = (name) => `.claude/skills/${name}/SKILL.md`;

export const isSkillInstall = (call) => call.args[0] === "skill";

export const isInside = (path, folder) =>
	path === folder || path.startsWith(`${folder}/`);

// Every agent's skills folder with all that is in it, also for an agent that the run does not name.
export function skillTrees(s) {
	const all = s.snapshot();
	return Object.fromEntries(
		TARGETS.map(({ id, skillsDir }) => [id, under(all, skillsDir.slice(2))]),
	);
}

export function bundleCases({ parts, id }) {
	const ARGS = ["--parts", id, "--targets", "claude"];

	// An unrecorded skill and an edited one stand in the way of a new release.
	async function beforeUpgrade() {
		const s = sandbox({ parts });
		s.write(skillFile("ai-whisper-ralph"), "mine, unrecorded");
		const first = await s.run([...ARGS, "--yes"]);
		assert.equal(first.code, 0, first.out);
		s.write(skillFile("ai-whisper-sdd"), "edited by hand");
		s.whisper.release("0.25.0");
		return s;
	}

	async function upgrade(s) {
		const before = s.snapshot(KEPT);
		const run = await s.run([...ARGS, "--yes"]);
		assert.deepEqual(s.snapshot(KEPT), before);
		assert.equal(s.backupCopiesOf(...KEPT).length, 0);
		const staged = s.calls("whisper").filter(isSkillInstall);
		assert.equal(staged.length, 2);
		for (const call of staged) assert.ok(!isInside(call.home, s.home));
		return run;
	}

	test("bundle upgrade never writes to skipped skills", async () => {
		const s = await beforeUpgrade();
		const r = await upgrade(s);
		assert.equal(r.code, 0, r.out);
		for (const name of KEPT) assert.match(r.out, new RegExp(name));
		assert.match(s.read(skillFile("ai-whisper-workflow")), /0\.25\.0/);
	});

	test("bundle that fails after writing is not used", async () => {
		const s = await beforeUpgrade();
		s.whisper.failAfterWrite = true;
		const before = skillTrees(s);
		const r = await upgrade(s);
		assert.equal(r.code, 1, r.out);
		assert.match(r.out, new RegExp(id));
		assert.deepEqual(skillTrees(s), before);
	});
}
