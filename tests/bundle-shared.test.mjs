// A skill that a corpus part and a bundle both hold: the later part supplies it, or the earlier
// one when the later drops out.
import assert from "node:assert/strict";
import { test } from "node:test";
import { corpusSkill, items, STATE } from "./helpers/install.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { STAND_INS } from "./helpers/stubs/box.mjs";

const SHARED = "writing-implementation-plans";
const FILE = `.claude/skills/${SHARED}/SKILL.md`;
const BOTH = ["--parts", "fx-plain,fx-bundle", "--targets", "claude"];

const without = (name) => STAND_INS.filter((cmd) => cmd !== name);

function shared(options) {
	const s = sandbox({ parts: "fixture-cli", ...options });
	s.editPart("fx-plain", (part) =>
		part.skills.push({ from: "corpus", name: SHARED }),
	);
	return s;
}

const owner = (s) =>
	items(s, "skill").find((item) => item.location.endsWith(SHARED));
const fromCorpus = (s) => {
	assert.equal(s.read(FILE), corpusSkill(s, SHARED));
	assert.equal(owner(s).part, "fx-plain");
};
const fromBundle = (s) => {
	assert.match(s.read(FILE), /bundled with ai-whisper/);
	assert.equal(owner(s).part, "fx-bundle");
};
const copies = (r) =>
	r.out.match(new RegExp(`copied the skill \\S*${SHARED}`, "g")) ?? [];

test("the later part supplies a shared skill, and the earlier leaves it alone", async () => {
	const s = shared();
	const r = await s.run([...BOTH, "--yes"]);
	assert.equal(r.code, 0, r.out);
	fromBundle(s);
	assert.equal(copies(r).length, 1);

	s.corpus.commit(SHARED, { "SKILL.md": "newer\n" });
	const alone = await s.run([
		...["--parts", "fx-plain", "--targets", "claude", "--yes"],
	]);
	assert.equal(alone.code, 0, alone.out);
	fromBundle(s);
});

test("the earlier part supplies a shared skill when the later one drops out", async () => {
	const failing = shared();
	failing.whisper.failAfterWrite = true;
	const declined = shared();
	declined.setVersion("whisper", "0.23.0");
	const needy = shared({ clis: without("npm") });
	for (const [s, code] of [
		[failing, 1],
		[declined, 0],
		[needy, 0],
	]) {
		const r = await s.run([...BOTH, "--yes"]);
		assert.equal(r.code, code, r.out);
		fromCorpus(s);
	}
});

test("a shared skill recorded to the later part stays with it when that part fails", async () => {
	const s = shared();
	await s.run([...BOTH, "--yes"]);
	const before = s.snapshot([SHARED]);
	s.whisper.failAfterWrite = true;
	const r = await s.run([...BOTH, "--yes"]);
	assert.equal(r.code, 1, r.out);
	assert.deepEqual(s.snapshot([SHARED]), before);
});

test("after an install in the run, only the bundle's copy of a shared skill is written", async () => {
	const s = shared({ clis: without("whisper") });
	const r = await s.run([...BOTH, "--yes", "--install-clis"]);
	assert.equal(r.code, 0, r.out);
	fromBundle(s);
	assert.equal(copies(r).length, 1);
	assert.deepEqual(s.backupCopiesOf(SHARED), []);
	assert.ok(s.exists(".claude/skills/shaping-specs/SKILL.md"));
	assert.deepEqual(Object.keys(s.json(STATE).parts).sort(), [
		"fx-bundle",
		"fx-plain",
	]);
	const again = await s.run([...BOTH, "--yes"]);
	assert.match(again.out, /Nothing to change\./);
});

test("the earlier part supplies a shared skill when the install in the run fails", async () => {
	const s = shared({ clis: without("whisper") });
	s.installLeavesNothing("whisper");
	const r = await s.run([...BOTH, "--yes", "--install-clis"]);
	assert.equal(r.code, 1, r.out);
	fromCorpus(s);
});

test("a shared skill of the user's own survives an install in the run", async () => {
	const s = shared({ clis: without("whisper") });
	s.write(FILE, "mine\n");
	const before = s.snapshot([SHARED]);
	const r = await s.run([...BOTH, "--yes", "--install-clis"]);
	assert.equal(r.code, 0, r.out);
	assert.deepEqual(s.snapshot([SHARED]), before);
	assert.deepEqual(s.backupCopiesOf(SHARED), []);
});

test("a recorded earlier part supplies what a part of this run cannot", async () => {
	const s = sandbox({ parts: "fixture-cli" });
	await s.run(["--parts", "fx-plain", "--targets", "claude,codex", "--yes"]);
	await s.run(["--parts", "fx-bundle", "--targets", "claude", "--yes"]);
	s.editPart("fx-plain", (part) =>
		part.skills.push({ from: "corpus", name: SHARED }),
	);
	s.whisper.failAfterWrite = true;
	const bundle = ["--parts", "fx-bundle", "--targets", "claude,codex", "--yes"];
	const r = await s.run(bundle);
	assert.equal(r.code, 1, r.out);
	// Recorded to the part that failed, so it is known to be that part's.
	assert.equal(
		s.read(`.codex/skills/${SHARED}/SKILL.md`),
		corpusSkill(s, SHARED),
	);
});

test("a skill not known to be the failed part's is left alone", async () => {
	const s = sandbox({ parts: "fixture-cli" });
	await s.run(["--parts", "fx-plain", "--targets", "claude", "--yes"]);
	s.editPart("fx-plain", (part) =>
		part.skills.push({ from: "corpus", name: SHARED }),
	);
	s.whisper.failAfterWrite = true;
	const bundle = ["--parts", "fx-bundle", "--targets", "claude", "--yes"];
	const r = await s.run(bundle);
	assert.equal(r.code, 1, r.out);
	assert.ok(!s.exists(FILE));
});

test("skills that no part supplies are named with the part that dropped out", async () => {
	const s = sandbox({ parts: "fixture-cli", clis: without("bun") });
	const r = await s.run(["--yes"]);
	assert.match(r.out, /fx-tool: .*authoring-skills, using-shakespii/);
});

test("a part listed after the installed one still supplies the shared skill", async () => {
	const s = sandbox({ parts: "fixture-cli", clis: without("whisper") });
	s.editPart("fx-memory", (part) => {
		part.skills = [{ from: "corpus", name: SHARED }];
	});
	const r = await s.run([
		...["--parts", "fx-bundle,fx-memory", "--targets", "claude"],
		...["--yes", "--install-clis"],
	]);
	assert.equal(r.code, 0, r.out);
	assert.equal(s.read(FILE), corpusSkill(s, SHARED));
	assert.equal(owner(s).part, "fx-memory");
	assert.equal(copies(r).length, 1);
	assert.deepEqual(s.backupCopiesOf(SHARED), []);
});
