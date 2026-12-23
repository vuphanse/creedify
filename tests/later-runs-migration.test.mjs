// A machine that used the older setup, and a clone that was moved.
import assert from "node:assert/strict";
import {
	lstatSync,
	mkdirSync,
	readlinkSync,
	rmSync,
	statSync,
	symlinkSync,
} from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { STATE } from "./helpers/install.mjs";
import { runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { repoRoot } from "./helpers/test-paths.mjs";

const BEGIN =
	"<!-- BEGIN PERSONAL-PREFERENCES (generated — do not edit manually) -->";
const END = "<!-- END PERSONAL-PREFERENCES -->";
const OLD = ".ai-pref-nsync/preferences.local.json";
const NEW = ".creedify/preferences.local.json";
const CLAUDE = ".claude/CLAUDE.md";
const LINK = ".creedify/repo";

const PREFERENCES = JSON.stringify({
	selectedProfile: "personal",
	preferences: {
		hard: [{ id: "old", category: "testing", rule: "Rule from before." }],
	},
});

const RUN = ["--parts", "fx-rules", "--targets", "claude,codex"];

function olderMachine() {
	const s = sandbox();
	s.write(CLAUDE, `# Mine\n\n${BEGIN}\nold rules\n${END}\n\nafter\n`);
	s.write(".codex/instructions.md", `${BEGIN}\nold rules\n${END}\n`);
	s.write(OLD, PREFERENCES);
	mkdirSync(s.path(".ai-pref-nsync/local-docs/x"), { recursive: true });
	return s;
}

const importQuestions = (run) =>
	run.asked.filter((entry) => entry.type === "import");

test("a machine that has ai-pref-nsync", async () => {
	const s = olderMachine();
	const yes = await runOk(s, RUN, { import: "ours", confirm: true });
	const [question] = importQuestions(yes);
	assert.match(question.text, /~\/\.ai-pref-nsync\/preferences\.local\.json/);
	assert.match(question.text, /~\/\.creedify\/preferences\.local\.json/);
	assert.equal(s.read(NEW), PREFERENCES);
	assert.equal(statSync(s.path(NEW)).mode & 0o777, 0o600);
	assert.equal(s.read(OLD), PREFERENCES);
	const text = s.read(CLAUDE);
	assert.equal(text.split(BEGIN).length, 2);
	assert.ok(text.startsWith(`# Mine\n\n${BEGIN}\n`), text);
	assert.ok(text.endsWith(`${END}\n\nafter\n`), text);
	assert.match(text, /Rule from before\./);
	assert.doesNotMatch(text, /old rules/);
	assert.match(yes.out, /local-docs.*~\/\.creedify\/local-docs/);
	assert.match(yes.out, /~\/\.ai-pref-nsync\/local-docs/);
	assert.match(yes.out, /instructions\.md still holds/);
	const later = await s.run(RUN);
	assert.deepEqual(later.plan.changes, []);
	assert.deepEqual(importQuestions(later), []);

	const no = olderMachine();
	await runOk(no, RUN, { import: "theirs", confirm: true });
	assert.ok(!no.exists(NEW));
	assert.equal(no.json(STATE).kept[0].kind, "import");
	const before = no.snapshot();
	const again = await no.run(RUN);
	assert.equal(again.code, 0, again.out);
	assert.deepEqual(importQuestions(again), []);
	assert.deepEqual(no.snapshot(), before);

	const unasked = olderMachine();
	const run = await runOk(unasked, [...RUN, "--yes"]);
	assert.ok(!unasked.exists(NEW));
	assert.match(run.out, /preferences\.local\.json.*not imported/);
	assert.deepEqual(unasked.json(STATE).kept, []);
});

test("an older preferences file that cannot be read is reported, not copied", async () => {
	for (const bad of ["{ not json", '{"preferences":{"hard":{}}}', "[]"]) {
		const s = olderMachine();
		s.write(OLD, bad);
		const run = await runOk(s, RUN, { confirm: true });
		assert.deepEqual(importQuestions(run), [], bad);
		assert.match(
			run.out,
			/ai-pref-nsync\/preferences\.local\.json.*not imported/,
		);
		assert.ok(!s.exists(NEW), bad);
		assert.match(s.read(CLAUDE), /PERSONAL-PREFERENCES/);
	}
});

test("nothing is offered when there are preferences already, or no rules block", async () => {
	const s = olderMachine();
	s.write(NEW, "{}");
	const run = await runOk(s, RUN, { confirm: true });
	assert.deepEqual(importQuestions(run), []);
	assert.equal(s.read(NEW), "{}");

	const other = olderMachine();
	const without = await runOk(
		other,
		["--parts", "fx-skills", "--targets", "claude"],
		{ confirm: true },
	);
	assert.deepEqual(importQuestions(without), []);
	assert.doesNotMatch(without.out, /local-docs/);
});

test("a clone that moved gets its repo link updated", async () => {
	const s = sandbox();
	await runOk(s, [...RUN, "--yes"]);
	rmSync(s.path(LINK));
	symlinkSync(s.path("old-clone"), s.path(LINK));
	const moved = await runOk(s, RUN, { confirm: true });
	assert.equal(moved.asked.filter((a) => a.type === "confirm").length, 1);
	assert.equal(readlinkSync(s.path(LINK)), resolve(repoRoot));
	assert.equal(s.json(STATE).link, resolve(repoRoot));

	for (const put of [
		() => mkdirSync(s.path(LINK)),
		() => s.write(LINK, "a file\n"),
	]) {
		rmSync(s.path(LINK), { recursive: true });
		put();
		const before = s.snapshot(["repo"]);
		const run = await runOk(s, RUN);
		assert.match(run.out, /repo.*left alone/);
		assert.match(run.out, /memorize command/);
		assert.match(run.out, /Antigravity session hook/);
		assert.deepEqual(s.snapshot(["repo"]), before);
		assert.ok(!lstatSync(s.path(LINK)).isSymbolicLink());
	}
});
