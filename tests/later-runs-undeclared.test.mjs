// What creedify no longer declares, and a skill that two parts declare.
import assert from "node:assert/strict";
import { chmodSync, lstatSync, rmSync, symlinkSync } from "node:fs";
import { test } from "node:test";
import { afterEachCut, cutBeforeWrite, ofTheUser } from "./helpers/cut-off.mjs";
import {
	corpusSkill,
	installed,
	items,
	SETTINGS,
	skillId,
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

const BOTH = ["--parts", "general-skills,ai-whisper"];
const REMOVE = ["remove", "ai-whisper", "--yes"];
const SHARED = {
	[skillId(WIP)]: "replace",
	[skillId(WIP, "codex")]: "replace",
};

const UNTICK_CLAUDE = [["--parts", "ai-whisper"], { targets: ["codex"] }];

// What Claude Code had under the name of the skill before creedify.
const HAD = {
	nothing: () => undefined,
	"a skill of the user's": () => "mine\n",
	"ai-whisper's copy": async () => (await bothHome()).s.read(WIP_FILE),
	"the corpus copy": (s) => corpusSkill(s, WIP),
};

// The ways in which ai-whisper leaves an agent on which general-skills stays. `linked`: Codex has its
// skills in Claude Code's folder. `again`: it left before and came back.
const HAND_OVERS = [
	["by remove", { run: [REMOVE], had: Object.keys(HAD) }],
	["by a second remove", { run: [REMOVE], again: true }],
	[
		"by remove, from a folder that two agents share",
		{ run: [REMOVE], linked: true },
	],
	["by unticking the agent with --parts", { run: UNTICK_CLAUDE }],
	["by unticking it with --parts again", { run: UNTICK_CLAUDE, again: true }],
	["by unticking the part", { run: [[], { parts: ["general-skills"] }] }],
].flatMap(([how, { had = ["nothing", "ai-whisper's copy"], ...way }]) =>
	had.map((what) => ({ how, what, ...way })),
);

async function handOverHome(what, linked) {
	const s = sandbox({ parts: "real" });
	const had = await HAD[what](s);
	if (had !== undefined) s.write(WIP_FILE, had);
	if (linked) {
		s.write(".claude/skills/mine.txt", "mine\n");
		symlinkSync(s.path(".claude/skills"), s.path(".codex/skills"));
	}
	await runOk(s, BOTH, SHARED);
	assert.ok(bundled(s));
	return { s, had };
}

for (const { how, what, run, linked, again } of HAND_OVERS) {
	test(`a skill that is handed over ${how} gets there, also after any cut, where there was ${what}`, async () => {
		const { s, had } = await handOverHome(what, linked);
		if (again) {
			await runOk(s, ...run);
			await runOk(s, BOTH, SHARED);
			assert.ok(bundled(s));
		}
		const before = wipItems(s);
		assert.ok(before.every(({ part }) => part === "ai-whisper"));

		const handOver = async () => {
			await runOk(s, ...run);
			assert.equal(s.read(WIP_FILE), corpusSkill(s, WIP));
			const after = wipItems(s);
			assert.equal(after.length, before.length);
			for (const [i, { part, source, status, prior }] of after.entries()) {
				// Codex keeps ai-whisper where only Claude Code was unticked.
				const stays = run[1]?.targets?.includes(after[i].target);
				assert.deepEqual(
					{ part, source, status, present: prior.present },
					{
						part: stays ? "ai-whisper" : "general-skills",
						source: stays ? "bundle" : "corpus",
						status: "done",
						present: before[i].prior.present,
					},
				);
			}
		};
		const states = await afterEachCut(s, handOver, async () => {
			await handOver();
			await runOk(s, ["remove", "--yes"]);
			assert.equal(s.exists(WIP_FILE), had !== undefined);
			if (had !== undefined) assert.equal(s.read(WIP_FILE), had);
		});
		assert.ok(states > 10, `only ${states} states`);
	});
}

// The parts as installed in turn, each with its agents, on a folder that both agents share. Only one of the
// two has general-skills. More selections are in linked-skills.test.mjs.
const UNEVEN = [
	[
		["general-skills", "claude"],
		["ai-whisper", "claude,codex"],
	],
	[
		["ai-whisper", "claude,codex"],
		["general-skills", "codex"],
	],
	[
		["ai-whisper", "codex"],
		["general-skills", "claude"],
	],
];

for (const steps of UNEVEN) {
	const shown = steps.map(([id, on]) => `${id} on ${on}`).join(", then ");
	const [, agent] = steps.find(([id]) => id === "general-skills");
	for (const what of Object.keys(HAD)) {
		test(`remove hands a shared skill over to ${agent} alone, also after any cut, with ${shown}, where there was ${what}`, async () => {
			const s = sandbox({ parts: "real" });
			const had = await HAD[what](s);
			s.write(".claude/skills/mine.txt", "mine\n");
			if (had !== undefined) s.write(WIP_FILE, had);
			symlinkSync(s.path(".claude/skills"), s.path(".codex/skills"));
			const before = ofTheUser(s);
			for (const [id, on] of steps) {
				await runOk(s, ["--parts", id, "--targets", on], SHARED);
			}
			assert.ok(bundled(s));

			const handOver = async () => {
				await runOk(s, REMOVE);
				assert.equal(s.read(WIP_FILE), corpusSkill(s, WIP));
				const [item, ...more] = wipItems(s);
				assert.deepEqual(more, []);
				const { target, part, source, status, prior } = item;
				assert.deepEqual(
					[target, part, source, status, prior.present],
					[agent, "general-skills", "corpus", "done", had !== undefined],
				);
			};
			const states = await afterEachCut(s, handOver, async () => {
				await handOver();
				await runOk(s, ["remove", "--yes"]);
				assert.deepEqual(ofTheUser(s), before);
			});
			assert.ok(states > 10, `only ${states} states`);
		});
	}
}

test("a skill that the user edits after its hand-over was cut off stays the user's", async () => {
	for (const what of Object.keys(HAD)) {
		for (const linked of [false, true]) {
			const { s } = await handOverHome(what, linked);
			const statusOf = (agent) =>
				wipItems(s).find(({ target }) => target === agent).status;
			await cutBeforeWrite(
				s,
				() => runOk(s, REMOVE),
				() =>
					statusOf("claude") === "pending" && s.exists(WIP_FILE) && bundled(s),
			);
			s.write(WIP_FILE, "edited\n");
			const run = await runOk(s, REMOVE);
			assert.match(run.out, new RegExp(`${WIP}: you edited it`));
			assert.equal(s.read(WIP_FILE), "edited\n");
			const left = wipItems(s).map(({ target }) => target);
			assert.deepEqual(left, linked ? [] : ["codex"]);
		}
	}
});

test("a skill of their own that the user put back is not handed over, also after a cut", async () => {
	for (const isCut of [false, true]) {
		const { s, had } = await handOverHome("a skill of the user's", true);
		if (isCut) {
			await cutBeforeWrite(
				s,
				() => runOk(s, REMOVE),
				() => s.exists(WIP_FILE) && bundled(s),
			);
		}
		s.write(WIP_FILE, had);
		await runOk(s, REMOVE);
		assert.equal(s.read(WIP_FILE), had);
		assert.deepEqual(wipItems(s), []);
	}
});

test("a hand-over that failed is finished by the same command", async () => {
	const { s } = await bothHome();
	const folder = s.path(".claude/skills");
	chmodSync(folder, 0o500);
	const failed = await s.run(REMOVE);
	chmodSync(folder, 0o700);
	assert.equal(failed.code, 1, failed.out);
	assert.ok(bundled(s));
	await runOk(s, REMOVE);
	assert.equal(s.read(WIP_FILE), corpusSkill(s, WIP));
	const [{ part, status }] = wipItems(s);
	assert.deepEqual([part, status], ["general-skills", "done"]);
	assert.equal(s.json(STATE).parts["ai-whisper"], undefined);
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
