// What creedify no longer declares, and a skill that two parts declare.
import assert from "node:assert/strict";
import { lstatSync, rmSync } from "node:fs";
import { test } from "node:test";
import {
	corpusSkill,
	installed,
	items,
	SETTINGS,
	STATE,
} from "./helpers/install.mjs";
import { runOk, sharedHome } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

const HOOK_SKILL = ".claude/skills/diagnosing-bugs";
const WIP = "writing-implementation-plans";
const WIP_FILE = `.claude/skills/${WIP}/SKILL.md`;

function dropFour(s) {
	s.editPart("fx-settings", (part) => {
		part.hooks = [];
		part.lists[0].add = ["Bash(git tag:*)"];
		part.settings = part.settings.filter(
			(setting) => setting.path[0] !== "effortLevel",
		);
	});
	s.editPart("fx-skills", (part) => part.skills.pop());
}

const recorded = (s) =>
	items(s)
		.filter((item) => item.target === "claude")
		.map((item) => `${item.kind} ${item.location}`);

test("items creedify no longer declares are removed when unedited", async () => {
	const s = await installed("fx-settings,fx-skills");
	s.write(
		SETTINGS,
		JSON.stringify({ ...s.json(SETTINGS), model: "of the user" }),
	);
	dropFour(s);
	const run = await s.run([]);
	assert.equal(run.code, 0, run.out);
	const shown = run.asked.find((entry) => entry.type === "confirm").shown;
	assert.match(shown, /hooks\.SessionStart: remove "echo fx"/);
	assert.match(shown, /permissions\.ask: remove "Bash\(npm publish:\*\)"/);
	assert.match(shown, /effortLevel: remove "xhigh"/);
	assert.match(shown, /diagnosing-bugs: delete the skill/);
	assert.deepEqual(s.json(SETTINGS), {
		permissions: { ask: ["Bash(git tag:*)"] },
		model: "of the user",
	});
	assert.ok(!s.exists(HOOK_SKILL));
	assert.ok(s.exists(".claude/skills/shaping-specs/SKILL.md"));
	assert.equal(recorded(s).length, 2);
	const after = s.snapshot();
	const again = await s.run([]);
	assert.deepEqual(again.plan.changes, []);
	assert.deepEqual(s.snapshot(), after);

	// What the user edited stays, is named and leaves the record.
	const edited = await installed("fx-settings,fx-skills");
	const settings = edited.json(SETTINGS);
	settings.hooks.SessionStart[0].hooks[0].timeout = 99;
	edited.write(SETTINGS, JSON.stringify(settings));
	edited.write(`${HOOK_SKILL}/scripts/repro.sh`, "mine\n");
	dropFour(edited);
	const second = await edited.run([]);
	assert.equal(second.code, 0, second.out);
	assert.match(second.out, /your hook differs from creedify's in: timeout/);
	assert.match(second.out, /diagnosing-bugs: you edited it/);
	assert.equal(
		edited.json(SETTINGS).hooks.SessionStart[0].hooks[0].timeout,
		99,
	);
	assert.equal(edited.read(`${HOOK_SKILL}/scripts/repro.sh`), "mine\n");
	assert.equal(recorded(edited).length, 2);
});

test("what is no longer declared stays while its part or agent is not named", async () => {
	const s = await installed("fx-settings,fx-skills", {
		targets: "claude,codex",
	});
	dropFour(s);
	const before = s.read(SETTINGS);
	const run = await s.run([
		"--parts",
		"fx-skills",
		"--targets",
		"codex",
		"--yes",
	]);
	assert.equal(run.code, 0, run.out);
	assert.equal(s.read(SETTINGS), before);
	assert.ok(s.exists(`${HOOK_SKILL}/SKILL.md`));
	assert.ok(!s.exists(".codex/skills/diagnosing-bugs"));
});

test("an agent that a definition drops loses what the part put there", async () => {
	const s = await installed("fx-mcp", { targets: "claude,codex" });
	s.editPart("fx-mcp", (part) => {
		part.targets = ["claude"];
		part.mcp = part.mcp.filter((entry) => entry.target === "claude");
	});
	const run = await s.run(["--yes"]);
	assert.equal(run.code, 0, run.out);
	assert.ok(!s.exists(".codex/config.toml"));
	assert.deepEqual(s.json(STATE).parts["fx-mcp"].targets, ["claude"]);
});

test("a part that creedify no longer has goes like an unticked one", async () => {
	const s = await installed("fx-settings,fx-skills");
	s.dropPart("fx-settings");
	const named = await s.run(["--parts", "fx-skills", "--yes"]);
	assert.deepEqual(named.plan.changes, []);
	const run = await s.run(["--yes"]);
	assert.equal(run.code, 0, run.out);
	assert.ok(!s.exists(SETTINGS));
	assert.deepEqual(Object.keys(s.json(STATE).parts), ["fx-skills"]);
});

// The real general-skills and ai-whisper parts, on Claude Code.
const bothHome = sharedHome(
	() => sandbox({ parts: "real", targets: ["claude"] }),
	(s) => runOk(s, ["--parts", "general-skills,ai-whisper", "--yes"]),
);

const wipItems = (s) =>
	items(s, "skill").filter((item) => item.location.endsWith(`/${WIP}`));

const bundled = (s) => s.read(WIP_FILE).includes("bundled with ai-whisper");

test("writing-implementation-plans follows ai-whisper", async () => {
	const { s } = await bothHome();
	const [item, ...more] = wipItems(s);
	assert.deepEqual(more, []);
	assert.equal(item.part, "ai-whisper");
	assert.equal(item.source, "bundle");
	assert.ok(bundled(s));
	const before = s.snapshot([WIP]);
	const named = await s.run(["--parts", "general-skills", "--yes"]);
	assert.equal(named.code, 0, named.out);
	assert.deepEqual(s.snapshot([WIP]), before);
	assert.deepEqual(wipItems(s), [item]);

	const takenOver = (box) => {
		assert.equal(box.read(WIP_FILE), corpusSkill(box, WIP));
		const [after, ...others] = wipItems(box);
		assert.deepEqual(others, []);
		assert.equal(after.part, "general-skills");
		assert.equal(after.source, "corpus");
		assert.equal(after.status, "done");
		assert.notEqual(after.value, item.value);
		assert.deepEqual(after.prior, item.prior);
	};
	const unticked = await s.run([], { parts: ["general-skills"] });
	assert.equal(unticked.code, 0, unticked.out);
	assert.match(unticked.out, /General skills \(general-skills\)/);
	takenOver(s);
	assert.ok(!s.exists(".claude/skills/ai-whisper-ralph"));

	const { s: other } = await bothHome();
	// Offline: from the cached corpus and the record alone.
	rmSync(other.corpus.dir, { recursive: true });
	const removed = await other.run(["remove", "ai-whisper", "--yes"]);
	assert.equal(removed.code, 0, removed.out);
	other.corpus = s.corpus;
	takenOver(other);
});

test("an agent unticked for ai-whisper alone gets the corpus copy", async () => {
	const s = sandbox({ parts: "real" });
	await runOk(s, ["--parts", "general-skills,ai-whisper", "--yes"]);
	const [before] = wipItems(s);
	assert.equal(before.target, "claude");
	const untick = [["--parts", "ai-whisper"], { targets: ["codex"] }];
	const run = await runOk(s, ...untick);
	const shown = run.asked.find((entry) => entry.type === "confirm").shown;
	assert.match(
		shown,
		new RegExp(`General skills \\(general-skills\\)[^]*${WIP}`),
	);
	assert.equal(s.read(WIP_FILE), corpusSkill(s, WIP));
	const [claude, codex] = wipItems(s);
	assert.equal(claude.part, "general-skills");
	assert.equal(claude.source, "corpus");
	assert.deepEqual(claude.prior, before.prior);
	assert.equal(codex.part, "ai-whisper");
	assert.ok(!s.exists(".claude/skills/ai-whisper-ralph"));

	const after = s.snapshot();
	const again = await runOk(s, ...untick);
	assert.deepEqual(again.plan.changes, []);
	assert.deepEqual(s.snapshot(), after);
});

test("a shared skill that the user edited is not handed over", async () => {
	const { s } = await bothHome();
	s.write(WIP_FILE, "mine\n");
	const run = await s.run([], { parts: ["general-skills"] });
	assert.equal(run.code, 0, run.out);
	assert.match(run.out, new RegExp(`${WIP}: you edited it`));
	assert.equal(s.read(WIP_FILE), "mine\n");
	assert.deepEqual(wipItems(s), []);
});

test("a shared skill with the same bytes changes owner without being copied", async () => {
	const { s } = await bothHome();
	s.corpus.commit(WIP, { "SKILL.md": s.read(WIP_FILE) });
	const [item] = wipItems(s);
	const inode = lstatSync(s.path(WIP_FILE)).ino;
	const run = await s.run([], { parts: ["general-skills"] });
	assert.equal(run.code, 0, run.out);
	assert.equal(lstatSync(s.path(WIP_FILE)).ino, inode);
	const [after] = wipItems(s);
	assert.equal(after.part, "general-skills");
	assert.equal(after.value, item.value);
	assert.deepEqual(after.prior, item.prior);
});

test("without the cached corpus, remove puts back what was there", async () => {
	const { s } = await bothHome();
	rmSync(s.path(".creedify/cache"), { recursive: true });
	const run = await s.run(["remove", "ai-whisper", "--yes"]);
	assert.equal(run.code, 0, run.out);
	assert.match(run.out, /the next \.\/install\.sh brings the corpus copy/);
	assert.ok(!s.exists(WIP_FILE));
	assert.deepEqual(wipItems(s), []);
});
