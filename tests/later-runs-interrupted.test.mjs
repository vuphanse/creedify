// A run that was cut off left the record saying what it was about to do. The next run reads the
// machine to find out how far it got.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { test } from "node:test";
import { CONFIG, items, SETTINGS, skillId, STATE } from "./helpers/install.mjs";
import { editState, runOk, sharedHome, state } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

const PARTS = "fx-settings,fx-skills,fx-mcp,fx-rules";
const SKILL = ".claude/skills/shaping-specs/SKILL.md";
const BLOCK = ".claude/CLAUDE.md";
const CLAUDE = ".claude.json";

const home = sharedHome(
	() => sandbox(),
	(s) => runOk(s, ["--parts", PARTS, "--targets", "claude,codex", "--yes"], {}),
);

// The same home after creedify changed one value of each kind and installed it.
const changed = sharedHome(
	() => sandbox(),
	async (s) => {
		await runOk(s, ["--parts", PARTS, "--targets", "claude,codex", "--yes"]);
		const old = {
			items: items(s),
			files: Object.fromEntries(
				[SETTINGS, CONFIG, CLAUDE, SKILL, BLOCK].map((rel) => [
					rel,
					s.read(rel),
				]),
			),
		};
		redefine(s);
		await runOk(s, ["--yes"]);
		return old;
	},
);

function redefine(s) {
	s.editPart("fx-settings", (part) => {
		part.settings[0].value = "max";
		part.hooks[0].hook.timeout = 20;
	});
	s.editPart("fx-mcp", (part) => {
		for (const { entry } of part.mcp) entry.args = ["mcp", "--new"];
	});
	s.editPart("fx-rules", (part) => {
		part.rules = [{ id: "fx", category: "testing", rule: "Run fx twice." }];
	});
	s.corpus.commit("shaping-specs", { "SKILL.md": "a newer copy\n" });
}

async function changedHome() {
	const { s, before } = await changed();
	// The sandbox is new, so the definitions and the corpus are changed again.
	redefine(s);
	return { s, old: before };
}

const KINDS = {
	key: (item) => item.location.includes("effortLevel"),
	hook: (item) => item.kind === "hook",
	mcp: (item) => item.kind === "mcp" && item.target === "claude",
	"codex mcp": (item) => item.kind === "mcp" && item.target === "codex",
	skill: (item) =>
		item.location === ".claude/skills/shaping-specs" &&
		item.target === "claude",
	block: (item) => item.kind === "block" && item.target === "claude",
};

const find = (s, kind) => items(s).find(KINDS[kind]);

// Leaves the items of these kinds as a run cut off in the middle of them would.
function cutOff(s, kinds, status, before = () => undefined) {
	editState(s, (record) => {
		for (const kind of kinds) {
			const item = record.items.find(KINDS[kind]);
			item.status = status;
			const was = before(kind);
			if (was) item.before = was;
		}
	});
}

const heldBefore = (old) => (kind) => ({
	present: true,
	value: old.items.find(KINDS[kind]).value,
});

const asked = (run) =>
	run.asked
		.filter((entry) => !["checklist", "confirm"].includes(entry.type))
		.map((entry) => entry.type)
		.sort();

test("interrupted runs are settled by comparing both values", async () => {
	const kinds = Object.keys(KINDS);

	// The machine has the new value: the change was made.
	const made = await changedHome();
	cutOff(made.s, kinds, "pending", heldBefore(made.old));
	const before = made.s.snapshot();
	const settled = await made.s.run([]);
	assert.equal(settled.code, 0, settled.out);
	assert.deepEqual(settled.plan.changes, []);
	assert.deepEqual(asked(settled), []);
	assert.deepEqual(made.s.snapshot(), before);
	// The next run that changes something saves what was found.
	made.s.editPart("fx-settings", (part) => (part.settings[1].value = "n"));
	await runOk(made.s, ["--yes"]);
	for (const kind of kinds) {
		assert.equal(find(made.s, kind).status, "done", kind);
		// Claude Code's earlier entry is kept, as nothing else may hold it.
		if (kind !== "mcp") {
			assert.equal(find(made.s, kind).before, undefined, kind);
		}
	}

	// The machine has the earlier value: the change is applied again, without a question.
	const not = await changedHome();
	cutOff(not.s, kinds, "pending", heldBefore(not.old));
	for (const [rel, text] of Object.entries(not.old.files))
		not.s.write(rel, text);
	const applied = await not.s.run([], { confirm: true });
	assert.equal(applied.code, 0, applied.out);
	assert.deepEqual(asked(applied), []);
	assert.equal(not.s.json(SETTINGS).effortLevel, "max");
	assert.equal(not.s.json(SETTINGS).hooks.SessionStart[0].hooks[0].timeout, 20);
	assert.deepEqual(not.s.json(CLAUDE).mcpServers.fx.args, ["mcp", "--new"]);
	assert.match(not.s.read(CONFIG), /"--new"/);
	assert.equal(not.s.read(SKILL), "a newer copy\n");
	assert.match(not.s.read(BLOCK), /Run fx twice\./);
	for (const kind of kinds) {
		assert.equal(find(not.s, kind).status, "done", kind);
	}

	// Something else: asked about, and never overwritten under --yes.
	const other = await changedHome();
	cutOff(other.s, kinds, "pending", heldBefore(other.old));
	const settings = other.s.json(SETTINGS);
	settings.effortLevel = "low";
	settings.hooks.SessionStart[0].hooks[0].timeout = 99;
	other.s.write(SETTINGS, JSON.stringify(settings));
	const claude = other.s.json(CLAUDE);
	claude.mcpServers.fx.args = ["mine"];
	other.s.write(CLAUDE, JSON.stringify(claude));
	other.s.write(CONFIG, other.s.read(CONFIG).replace('"--new"', '"--mine"'));
	other.s.write(SKILL, "mine\n");
	other.s.write(BLOCK, other.s.read(BLOCK).replace("Run fx twice.", "Mine."));
	const theirs = [SETTINGS, CLAUDE, CONFIG, SKILL, BLOCK].map((rel) => [
		rel,
		other.s.read(rel),
	]);
	const kept = await other.s.run(["--yes"]);
	assert.equal(kept.code, 0, kept.out);
	for (const [rel, text] of theirs) assert.equal(other.s.read(rel), text, rel);
	assert.match(kept.out, /effortLevel: kept yours/);
	const questions = await other.s.run(["--dry-run"], {
		[skillId("shaping-specs")]: "skip",
	});
	assert.deepEqual(asked(questions), ["skill"]);
});

test("a change that never started is made", async () => {
	const { s } = await home();
	editState(s, (record) => {
		for (const item of record.items) {
			if (item.target !== "claude") continue;
			item.status = "pending";
			item.before = { present: false };
		}
	});
	rmSync(s.path(SETTINGS));
	rmSync(s.path(CLAUDE));
	rmSync(s.path(BLOCK));
	rmSync(s.path(".claude/skills/shaping-specs"), { recursive: true });
	const run = await s.run([], { confirm: true });
	assert.equal(run.code, 0, run.out);
	assert.deepEqual(asked(run), []);
	assert.equal(s.json(SETTINGS).effortLevel, "xhigh");
	assert.ok(s.exists(SKILL));
	assert.ok(s.json(CLAUDE).mcpServers.fx);
	assert.match(s.read(BLOCK), /PERSONAL-PREFERENCES/);
});

test("what a cut off run took away is not the user's deletion", async () => {
	const { s, old } = await changedHome();
	cutOff(s, ["skill", "mcp"], "pending", heldBefore(old));
	rmSync(s.path(".claude/skills/shaping-specs"), { recursive: true });
	const claude = s.json(CLAUDE);
	delete claude.mcpServers.fx;
	s.write(CLAUDE, JSON.stringify(claude));
	const run = await s.run([], { confirm: true });
	assert.equal(run.code, 0, run.out);
	assert.deepEqual(asked(run), []);
	assert.equal(s.read(SKILL), "a newer copy\n");
	assert.deepEqual(s.json(CLAUDE).mcpServers.fx.args, ["mcp", "--new"]);
});

// A home on which the removal of every part was made and none of it got into the record.
async function removedUnrecorded() {
	const { s } = await home();
	const record = state(s);
	await runOk(s, ["remove", ...PARTS.split(","), "--yes"]);
	for (const item of record.items) item.status = "removing";
	s.write(STATE, JSON.stringify(record));
	return s;
}

test("a removal that was made is not taken for the user's own change", async () => {
	const kinds = Object.keys(KINDS);

	// The parts stay: everything is put there afresh.
	const stays = await removedUnrecorded();
	for (const kind of kinds) assert.ok(find(stays, kind), kind);
	const again = await stays.run([], { confirm: true });
	assert.equal(again.code, 0, again.out);
	assert.deepEqual(asked(again), []);
	assert.equal(stays.json(SETTINGS).effortLevel, "xhigh");
	assert.ok(stays.json(SETTINGS).hooks.SessionStart);
	assert.ok(stays.json(CLAUDE).mcpServers.fx);
	assert.match(stays.read(CONFIG), /mcp_servers\.fx/);
	assert.ok(stays.exists(SKILL));
	assert.match(stays.read(BLOCK), /PERSONAL-PREFERENCES/);

	// The parts go: there is nothing left to remove, and nothing to say about it.
	const goes = await removedUnrecorded();
	const removed = await goes.run(["remove", ...PARTS.split(","), "--yes"]);
	assert.equal(removed.code, 0, removed.out);
	assert.doesNotMatch(removed.out, /you (changed|deleted)/);
	assert.ok(!goes.exists(STATE), removed.out);
});

test("a removal that was cut off is finished or given up", async () => {
	const kinds = Object.keys(KINDS);

	// Done already: the item leaves the record and, the part staying, is put there afresh.
	const gone = await home();
	cutOff(gone.s, ["key"], "removing");
	const settings = gone.s.json(SETTINGS);
	delete settings.effortLevel;
	gone.s.write(SETTINGS, JSON.stringify(settings));
	const again = await gone.s.run([], { confirm: true });
	assert.equal(again.code, 0, again.out);
	assert.deepEqual(asked(again), []);
	assert.equal(gone.s.json(SETTINGS).effortLevel, "xhigh");

	// Not begun, and the part stays: it is kept as it is.
	const stays = await home();
	cutOff(stays.s, kinds, "removing");
	const before = stays.s.snapshot();
	const unchanged = await stays.s.run([]);
	assert.equal(unchanged.code, 0, unchanged.out);
	assert.deepEqual(unchanged.plan.changes, []);
	assert.deepEqual(stays.s.snapshot(), before);

	// Not begun, and the part is still to go: it is removed.
	const goes = await home();
	cutOff(goes.s, ["key", "hook"], "removing");
	const removed = await goes.s.run([], {
		parts: ["fx-skills", "fx-mcp", "fx-rules"],
	});
	assert.equal(removed.code, 0, removed.out);
	assert.ok(!goes.s.exists(SETTINGS));
	assert.ok(!state(goes.s).parts["fx-settings"]);

	// Something else is there: left, and said so.
	const other = await home();
	cutOff(other.s, ["key"], "removing");
	const mine = other.s.json(SETTINGS);
	mine.effortLevel = "low";
	other.s.write(SETTINGS, JSON.stringify(mine));
	const left = await other.s.run([], {
		parts: ["fx-skills", "fx-mcp", "fx-rules"],
	});
	assert.equal(left.code, 0, left.out);
	assert.equal(other.s.json(SETTINGS).effortLevel, "low");
	assert.match(left.out, /effortLevel.*you changed it/);
	assert.ok(!items(other.s).some(KINDS.key));
	assert.ok(other.s.exists(STATE));
});
