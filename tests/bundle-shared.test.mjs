// A skill that a corpus part and a bundle both hold: the later part supplies it, or the earlier
// one when the later drops out.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { corpusSkill, items, STATE } from "./helpers/install.mjs";
import { runOk, sharedHome } from "./helpers/remove.mjs";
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

const homeWith = (parts) =>
	sharedHome(shared, (s) => runOk(s, ["--parts", parts, "--yes"]));
const bothHome = homeWith("fx-plain,fx-bundle");
const bundleHome = homeWith("fx-bundle");

// The part that has the shared skill on an agent, provided the copy there is that part's own.
function holderOn(s, target) {
	const file = `.${target}/skills/${SHARED}/SKILL.md`;
	// Removing all that is installed takes the record too.
	const recorded = s.exists(STATE) ? items(s, "skill") : [];
	const item = recorded.find(
		(other) => other.target === target && other.location.endsWith(SHARED),
	);
	if (!item) return s.exists(file) ? "a copy that is nobody's" : null;
	const source = item.part === "fx-plain" ? "corpus" : "bundle";
	const isCorpus = s.read(file) === corpusSkill(s, SHARED);
	const isOwn = item.source === source && isCorpus === (source === "corpus");
	return isOwn ? item.part : `${item.part}, with the copy of another part`;
}

test("a shared skill that loses its part ends as another part's own copy or is gone", async () => {
	const waits = (id) => (s) =>
		s.editPart(id, (part) => {
			part.needs = [{ command: "nowhere", hint: "get it" }];
		});
	const plainWaits = waits("fx-plain");
	const dropped = (s) => s.dropPart("fx-bundle");
	const renamed = (s) => s.renamePart("fx-bundle", "fx-renamed");
	const renamedWaits = (s) => {
		renamed(s);
		waits("fx-renamed")(s);
	};
	const needsPlain = (s) =>
		s.editPart("fx-bundle", (part) => (part.requires = ["fx-plain"]));
	// Its own command lists one skill, which is not the shared one.
	const otherCli = (s) => {
		const script = `
			const folder = process.env.HOME + "/." + process.argv[1] + "/skills/other";
			fs.mkdirSync(folder, { recursive: true });
			fs.writeFileSync(folder + "/SKILL.md", "other");`;
		const run = ["node", "-e", script, "{target}"];
		const targets = ["claude", "codex"];
		const named = { id: "fx-other", label: "Other CLI", description: "d" };
		s.addPart({ ...named, targets, skillCommand: { run } });
	};
	const offClaude = (s) =>
		s.editPart("fx-bundle", (part) => {
			part.targets = ["codex"];
			delete part.skillCommand.targetNames;
		});
	const none = () => {};
	const yes = ["--yes"];
	const bundle = ["--parts", "fx-bundle"];
	const keep = { parts: ["fx-plain"] };
	const codex = { targets: ["codex"] };
	const plain = "fx-plain";
	// What was installed, what became of the definitions, the run, its answers, and the part that
	// then has the skill on Claude Code and on Codex.
	const cases = {
		"part unticked": [bothHome, none, [], keep, plain, plain],
		"part unticked, the other skipped": [
			...[bothHome, plainWaits, [], keep],
			...[plain, plain],
		],
		"part unticked, the other skipped and not installed": [
			...[bundleHome, plainWaits, [], keep],
			...[null, null],
		],
		"agent unticked": [bothHome, none, [], codex, null, "fx-bundle"],
		"agent unticked for the part alone": [
			...[bothHome, none, bundle, codex],
			...[plain, "fx-bundle"],
		],
		"agent unticked for a part that requires the other": [
			...[bothHome, needsPlain, bundle, codex],
			...[plain, "fx-bundle"],
		],
		"agent dropped by the definition": [
			...[bothHome, offClaude, yes, {}],
			...[plain, "fx-bundle"],
		],
		"agent dropped by the definition, the part alone": [
			...[bothHome, offClaude, [...bundle, ...yes], {}],
			...[plain, "fx-bundle"],
		],
		"part dropped": [bothHome, dropped, yes, {}, plain, plain],
		"part dropped, the other skipped": [
			...[bothHome, (s) => (dropped(s), plainWaits(s)), yes, {}],
			...[plain, plain],
		],
		"part dropped, the other skipped and not installed": [
			...[bundleHome, (s) => (dropped(s), plainWaits(s)), [], keep],
			...[null, null],
		],
		"part renamed": [
			...[bothHome, renamed, yes, {}],
			...["fx-renamed", "fx-renamed"],
		],
		"part renamed and skipped": [
			...[bothHome, renamedWaits, yes, {}],
			...[plain, plain],
		],
		"part renamed and skipped, no other installed": [
			...[bundleHome, renamedWaits, yes, {}],
			...["fx-renamed", "fx-renamed"],
		],
		"part renamed and skipped, another CLI ticked": [
			...[bundleHome, (s) => (renamedWaits(s), otherCli(s)), yes, {}],
			...["fx-renamed", "fx-renamed"],
		],
		"part removed": [
			...[bothHome, none, ["remove", "fx-bundle", ...yes], {}],
			...[plain, plain],
		],
		"part removed, no other installed": [
			...[bundleHome, none, ["remove", "fx-bundle", ...yes], {}],
			...[null, null],
		],
	};
	const found = {};
	const expected = {};
	for (const [way, given] of Object.entries(cases)) {
		const [home, change, argv, answers, ...holders] = given;
		const { s } = await home();
		change(s);
		const run = await runOk(s, argv, answers);
		expected[way] = holders;
		found[way] = ["claude", "codex"].map((target) => holderOn(s, target));
		if (holders.includes(null)) continue;
		assert.doesNotMatch(run.out, /skills not installed/, way);
	}
	assert.deepEqual(found, expected);
});

test("a skill that two parts each ship does not stay under the other's name", async () => {
	const s = sandbox();
	const file = "skills/of-my-own/SKILL.md";
	for (const id of ["fx-one", "fx-two"]) {
		const skills = [{ from: "part", name: "of-my-own" }];
		s.addPart({ id, label: id, description: "d", skills });
		mkdirSync(join(s.partsDir, id, dirname(file)), { recursive: true });
		writeFileSync(join(s.partsDir, id, file), `of ${id}\n`);
	}
	await runOk(s, ["--parts", "fx-one,fx-two", "--yes"]);
	await runOk(s, ["--parts", "fx-two"], { targets: ["codex"] });
	assert.ok(!s.exists(`.claude/${file}`));
	assert.equal(s.read(`.codex/${file}`), "of fx-two\n");
	assert.deepEqual(
		items(s, "skill").map(({ part, target }) => [part, target]),
		[["fx-two", "codex"]],
	);
});
