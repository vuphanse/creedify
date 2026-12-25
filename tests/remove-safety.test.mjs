// Shared folders and files, runs that stop half way, and records that name what they should not.
import assert from "node:assert/strict";
import {
	lstatSync,
	mkdirSync,
	readlinkSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { applyPlan } from "../src/apply.mjs";
import { BEGIN, END, readBlock } from "../src/preferences/block.mjs";
import { openRecord, withLock } from "../src/record.mjs";
import { planRemoval } from "../src/remove.mjs";
import { CONFIG, SETTINGS, STATE } from "./helpers/install.mjs";
import {
	editJson,
	editState,
	fixtureHome,
	runOk,
	state,
} from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

const PARTS = "fx-skills,fx-mcp";
const SPECS = ".claude/skills/shaping-specs";
const OWN_ENTRY = { command: "old-fx", args: [], env: { TOKEN: "mark-t" } };
const INSTRUCTIONS = [".claude/CLAUDE.md", ".codex/AGENTS.md"];

// Removes through the planner itself, as a later install does for what is unticked.
async function removeChosen(s, choose) {
	const ctx = s.context();
	const plan = planRemoval(ctx, openRecord(ctx), choose);
	const result = await withLock(ctx, () =>
		applyPlan(ctx, openRecord(ctx), plan),
	);
	ctx.cleanup();
	assert.deepEqual(result.failed, []);
	return { plan, result };
}

const linkCodexSkills = (s) => {
	mkdirSync(s.path(".claude/skills"), { recursive: true });
	symlinkSync("../.claude/skills", s.path(".codex/skills"));
};

test("a skills folder that two agents share keeps its skill until the last one goes", async () => {
	const s = sandbox();
	linkCodexSkills(s);
	s.write(`${SPECS}/SKILL.md`, "mine\n");
	const before = s.contents();
	await runOk(s, ["--parts", "fx-skills", "--yes"]);
	// Declined under --yes, so creedify's copy is put there by answering.
	await runOk(s, ["--parts", "fx-skills"], {
		"skill:claude:.claude/skills/shaping-specs": "replace",
		targets: ["claude", "codex"],
	});
	const installed = s.read(`${SPECS}/SKILL.md`);
	assert.notEqual(installed, "mine\n");

	await removeChosen(s, { targets: ["codex"] });
	assert.equal(s.read(`${SPECS}/SKILL.md`), installed);
	assert.deepEqual(
		state(s).items.map((item) => item.target),
		["claude", "claude"],
	);
	assert.deepEqual(state(s).parts["fx-skills"].targets, ["claude"]);

	await removeChosen(s, { targets: ["claude"] });
	assert.deepEqual(s.skillFolders(), before.skillFolders);

	// Both at once: the folder is restored a single time.
	await runOk(s, ["--parts", "fx-skills"], {
		"skill:claude:.claude/skills/shaping-specs": "replace",
		targets: ["claude", "codex"],
	});
	await runOk(s, ["remove", "--yes"]);
	assert.deepEqual(s.skillFolders(), before.skillFolders);
});

const withRules = (s, id = "fx-settings") =>
	s.editPart(id, (part) => {
		part.rules = [
			{ id: "fx-rule", category: "workflow", rule: "Mark-fx-rule: do it." },
		];
	});

test("an instruction file that two agents share keeps the block until the last one goes", async () => {
	const s = sandbox();
	symlinkSync("../.claude/CLAUDE.md", s.path(".codex/AGENTS.md"));
	s.write(INSTRUCTIONS[0], "shared notes\n");
	s.editPart("fx-rules", (part) => (part.targets = ["claude", "codex"]));
	withRules(s, "fx-skills");
	s.editPart("fx-skills", (part) => (part.targets = ["codex"]));
	await runOk(s, ["--parts", "fx-rules,fx-skills", "--yes"]);
	assert.match(s.read(INSTRUCTIONS[0]), /Mark-fx-rule/);

	// The rule is there for Codex alone, so it goes with Codex and the block stays.
	await removeChosen(s, { targets: ["codex"] });
	assert.doesNotMatch(s.read(INSTRUCTIONS[0]), /Mark-fx-rule/);
	assert.ok(s.read(INSTRUCTIONS[0]).includes(BEGIN));

	await removeChosen(s, { targets: ["claude"] });
	assert.equal(s.read(INSTRUCTIONS[0]), "shared notes\n");
	assert.ok(lstatSync(s.path(".codex/AGENTS.md")).isSymbolicLink());
});

test("parts and targets that are both given narrow each other", async () => {
	const s = sandbox();
	await runOk(s, ["--parts", "fx-settings,fx-skills", "--yes"]);
	const items = state(s).items;
	const ctx = s.context();
	const plan = planRemoval(ctx, openRecord(ctx), {
		parts: ["fx-skills"],
		targets: ["codex"],
	});
	ctx.cleanup();
	const chosen = (change) => [change.item, ...(change.also ?? [])];
	assert.deepEqual(
		plan.changes.flatMap(chosen).map((item) => `${item.part}|${item.target}`),
		items
			.filter((item) => item.part === "fx-skills" && item.target === "codex")
			.map(() => "fx-skills|codex"),
	);
	assert.ok(!plan.changes.some((change) => change.op === "erase"));
});

test("removing a part takes its rule out of the block", async () => {
	const s = sandbox();
	withRules(s);
	await runOk(s, ["--parts", "fx-rules,fx-settings", "--yes"]);
	const edited = s.read(INSTRUCTIONS[1]).replace(END, `- by hand\n${END}`);
	writeFileSync(s.path(INSTRUCTIONS[1]), edited);

	const r = await runOk(s, ["remove", "fx-settings", "--yes"]);

	assert.doesNotMatch(s.read(INSTRUCTIONS[0]), /Mark-fx-rule/);
	// An edited block is left, and the rule that is now wrong in it is named.
	assert.equal(s.read(INSTRUCTIONS[1]), edited);
	assert.match(r.out, /AGENTS\.md.*you edited.*Mark-fx-rule/);
	// What the record says is in the block is what a later install compares with.
	const later = await runOk(s, ["--parts", "fx-rules", "--yes"]);
	assert.doesNotMatch(later.out, /CLAUDE\.md/);
});

test("removing the part that renders the block keeps the other parts' rules on record", async () => {
	const s = sandbox();
	withRules(s);
	await runOk(s, ["--parts", "fx-rules,fx-settings", "--yes"]);
	await runOk(s, ["remove", "fx-rules", "--yes"]);
	for (const file of INSTRUCTIONS) assert.ok(!s.exists(file), file);
	assert.equal(state(s).parts["fx-settings"].rules[0].id, "fx-rule");
	await runOk(s, ["--parts", "fx-rules", "--yes"]);
	assert.match(readBlock(s.read(INSTRUCTIONS[0])).body, /Mark-fx-rule/);
});

test("a part whose rule could not be taken out of the block stays on record", async () => {
	const s = sandbox();
	withRules(s);
	await runOk(s, ["--parts", "fx-rules,fx-settings", "--yes"]);
	const local = ".creedify/preferences.local.json";
	s.write(local, "{");

	const r = await s.run(["remove", "fx-settings", "--yes"]);
	assert.equal(r.code, 1, r.out);
	assert.match(r.out, /preferences\.local\.json/);
	assert.ok(state(s).parts["fx-settings"]);

	rmSync(s.path(local));
	await runOk(s, ["remove", "fx-settings", "--yes"]);
	for (const file of INSTRUCTIONS) {
		assert.doesNotMatch(s.read(file), /Mark-fx-rule/, file);
	}
	assert.equal(state(s).parts["fx-settings"], undefined);
});

test("containers the user had stay, also when they are empty", async () => {
	const s = sandbox();
	s.write(SETTINGS, `{"hooks":{},"permissions":{"ask":[]},"env":{}}\n`);
	s.write(CONFIG, "[features]\n");
	await runOk(s, ["--parts", "fx-settings", "--yes"]);
	await runOk(s, ["remove", "--yes"]);
	assert.deepEqual(s.json(SETTINGS), {
		hooks: {},
		permissions: { ask: [] },
		env: {},
	});
	assert.equal(s.read(CONFIG), "[features]\n");
});

test("a container creedify made goes with its last entry, whichever part leaves first", async () => {
	const home = fixtureHome("fx-settings,fx-requires,fx-skills", {}, (s) => {
		s.write(SETTINGS, `{"mine":true}\n`);
		s.editPart("fx-requires", (part) => {
			part.settings[0].path = ["permissions", "defaultMode"];
		});
	});
	const orders = [
		["fx-settings", "fx-requires,fx-skills"],
		["fx-requires", "fx-settings"],
	];
	for (const order of orders) {
		const { s } = await home();
		for (const parts of order) await runOk(s, ["remove", parts, "--yes"]);
		assert.deepEqual(s.json(SETTINGS), { mine: true }, order.join());
	}
});

test("a skills folder that creedify made goes when nothing is left in it", async () => {
	const s = sandbox();
	s.write(".codex/skills/own/SKILL.md", "mine\n");
	await runOk(s, ["--parts", "fx-skills", "--yes"]);
	await runOk(s, ["remove", "--yes"]);
	assert.ok(!s.exists(".claude/skills"));
	assert.ok(s.exists(".codex/skills/own/SKILL.md"));
});

// An MCP entry of the user's that creedify replaced, so that removing it runs two commands.
const replacedEntry = fixtureHome(PARTS, {}, (s) => {
	s.write(
		".claude.json",
		`${JSON.stringify({ mcpServers: { fx: OWN_ENTRY } })}\n`,
	);
});
const entry = (s) => s.json(".claude.json").mcpServers?.fx;

test("a failure in the middle leaves a record with which a second remove finishes", async () => {
	const { s } = await replacedEntry();
	// The second call adds the earlier entry back.
	s.claude.fail(2, "boom");
	const first = await s.run(["remove", "--yes"]);
	assert.equal(first.code, 1, first.out);
	assert.match(first.out, /Failed:[\s\S]*MCP server fx/);
	assert.match(first.out, /\.\/install\.sh remove.*plain terminal/);
	assert.doesNotMatch(first.out, /mark-t/);
	assert.equal(
		state(s).items.find((i) => i.kind === "mcp" && i.target === "claude")
			.status,
		"removing",
	);
	assert.ok(s.exists(".creedify/repo/package.json"));
	// The other part was not held up.
	assert.ok(!s.exists(SPECS));

	await runOk(s, ["remove", "--yes"]);
	assert.deepEqual(entry(s), OWN_ENTRY);
	assert.ok(!s.exists(CONFIG));
	assert.ok(!s.exists(STATE));
});

const uninstallClaude = (s) => rmSync(join(s.bin, "claude"));
// A version manager can leave the name on PATH with nothing behind it.
function leaveShim(s) {
	uninstallClaude(s);
	writeFileSync(join(s.bin, "claude"), "#!/bin/sh\nexit 127\n", {
		mode: 0o755,
	});
}
const BY_HAND =
	"If Claude Code is no longer on this machine, delete `fx` from `mcpServers` in ~/.claude.json by hand and run this again.";
const PUT_BACK =
	"If Claude Code is no longer on this machine, put that entry back as `fx` in `mcpServers` in ~/.claude.json by hand and run this again.";

test("without the claude command, remove says how to finish by hand, and then does", async () => {
	for (const uninstall of [uninstallClaude, leaveShim]) {
		const s = sandbox();
		await runOk(s, ["--parts", PARTS, "--yes"]);
		uninstall(s);
		const file = s.read(".claude.json");
		// Running it again changes nothing by itself.
		for (let run = 0; run < 2; run++) {
			const r = await s.run(["remove", "--yes"]);
			assert.equal(r.code, 1, r.out);
			assert.ok(r.out.includes(BY_HAND), r.out);
			assert.equal(s.read(".claude.json"), file);
			assert.ok(s.exists(STATE));
		}
		editJson(s, ".claude.json", (config) => delete config.mcpServers.fx);
		await runOk(s, ["remove", "--yes"]);
		assert.ok(!s.exists(STATE));
	}
});

test("without the claude command, an entry from before creedify is to be put back by hand", async () => {
	const { s } = await replacedEntry();
	uninstallClaude(s);
	const first = await s.run(["remove", "--yes"]);
	assert.equal(first.code, 1, first.out);
	assert.ok(first.out.includes(PUT_BACK), first.out);
	assert.match(first.out, /is kept in ~\/\.creedify\/state\.json/);
	// Neither can help where there is no such command.
	assert.doesNotMatch(first.out, /plain terminal|give it that entry/);

	// Taking creedify's entry out alone is not the end of it, and the way on is still named.
	editJson(s, ".claude.json", (config) => delete config.mcpServers.fx);
	const second = await s.run(["remove", "--yes"]);
	assert.equal(second.code, 1, second.out);
	assert.ok(second.out.includes(PUT_BACK), second.out);
	assert.doesNotMatch(second.out, /plain terminal|give it that entry/);
	assert.doesNotMatch(second.out, /mark-t/);

	editJson(s, ".claude.json", (config) => (config.mcpServers.fx = OWN_ENTRY));
	await runOk(s, ["remove", "--yes"]);
	assert.deepEqual(entry(s), OWN_ENTRY);
	assert.ok(!s.exists(STATE));
});

test("without the claude command, an install that takes an entry out says how to finish", async () => {
	const undeclare = (s) =>
		s.editPart("fx-mcp", (part) => {
			part.mcp = part.mcp.filter(({ target }) => target !== "claude");
		});
	for (const [change, answers] of [
		[() => {}, { parts: ["fx-skills"] }],
		[undeclare, {}],
	]) {
		const s = sandbox();
		await runOk(s, ["--parts", PARTS, "--yes"]);
		uninstallClaude(s);
		change(s);
		const r = await s.run([], answers);
		assert.equal(r.code, 1, r.out);
		assert.ok(r.out.includes(BY_HAND), r.out);

		editJson(s, ".claude.json", (config) => delete config.mcpServers.fx);
		await runOk(s, [], answers);
		assert.ok(
			!state(s).items.some((i) => i.kind === "mcp" && i.target === "claude"),
		);
	}
});

test("inside a Claude Code session the earlier entry is refused and said to need a terminal", async () => {
	const { s } = await replacedEntry();
	s.env.CLAUDECODE = "1";
	const r = await s.run(["remove", "--yes"]);
	assert.equal(r.code, 1, r.out);
	assert.match(r.out, /plain terminal, outside a Claude Code session/);
	assert.ok(state(s).items.some((item) => item.kind === "mcp"));
	delete s.env.CLAUDECODE;
	await runOk(s, ["remove", "--yes"]);
	assert.deepEqual(entry(s), OWN_ENTRY);
});

test("an entry that cannot be stored whole is kept on record for one more remove", async () => {
	const { s } = await replacedEntry();
	editState(s, (record) => {
		const item = record.items.find(
			(i) => i.kind === "mcp" && i.target === "claude",
		);
		item.prior.value.extra = 1;
	});
	const first = await runOk(s, ["remove", "--yes"]);
	assert.match(first.out, /without extra/);
	assert.match(first.out, /next \.\/install\.sh remove/);
	assert.deepEqual(entry(s), OWN_ENTRY);
	assert.deepEqual(
		state(s).items.map((item) => item.kind),
		["mcp"],
	);
	s.clearCalls();
	await runOk(s, ["remove", "--yes"]);
	assert.deepEqual(s.calls("claude"), []);
	assert.deepEqual(entry(s), OWN_ENTRY);
	assert.ok(!s.exists(STATE));
});

test("an item that is already as it was is dropped without a change", async () => {
	const { s } = await replacedEntry();
	await removeChosen(s, { parts: ["fx-skills"] });
	await runOk(s, ["--parts", "fx-skills", "--targets", "claude", "--yes"]);
	// A removal cut off after its change: the machine is as before, the item still recorded.
	rmSync(s.path(SPECS), { recursive: true });
	editJson(s, ".claude.json", (file) => (file.mcpServers.fx = OWN_ENTRY));
	editState(s, (record) => {
		for (const item of record.items) item.status = "removing";
	});
	s.clearCalls();
	const r = await runOk(s, ["remove", "--yes"]);
	assert.deepEqual(s.calls("claude"), []);
	assert.doesNotMatch(r.out, /Skipped:/);
	assert.ok(!s.exists(STATE));
});

test("an item changed after the preview is left as it is", async () => {
	const s = sandbox();
	await runOk(s, ["--parts", "fx-skills", "--targets", "claude", "--yes"]);
	const r = await s.run(["remove"], {
		confirm: () => {
			s.write(`${SPECS}/SKILL.md`, "written meanwhile\n");
			return true;
		},
	});
	assert.equal(r.code, 1, r.out);
	assert.equal(s.read(`${SPECS}/SKILL.md`), "written meanwhile\n");
	assert.match(r.out, /changed after the preview/);
});

const BAD_SKILLS = [
	".claude/skills",
	".claude/skills/..",
	".claude/skills/shaping-specs/deeper",
	".claude/plugins/thing",
	"../outside",
	"/etc",
];

test("a damaged record can delete nothing outside its own places", async () => {
	const s = sandbox();
	await runOk(s, ["--parts", "fx-settings,fx-skills", "--yes"]);
	s.write(".claude/plugins/thing/file", "theirs\n");
	s.write("../outside/settings.json", `{"effortLevel":"xhigh"}\n`);
	editState(s, (record) => {
		const skill = record.items.find((item) => item.kind === "skill");
		for (const location of BAD_SKILLS) {
			record.items.push({ ...skill, location });
		}
		const key = record.items.find((item) => item.kind === "key");
		for (const file of ["../outside/settings.json", s.path("abs.json")]) {
			record.items.push({
				...key,
				location: JSON.stringify([file, "effortLevel"]),
			});
		}
		record.items.push(
			{ ...skill, kind: "block", location: ".claude/plugins/thing/file" },
			{ kind: "nonsense", location: "x", part: "fx-skills" },
			null,
		);
	});
	const outside = () => [
		s.filesUnder(".claude/plugins"),
		s.read("../outside/settings.json"),
	];
	const before = outside();

	const r = await s.run(["remove", "--yes"]);

	assert.equal(r.code, 1, r.out);
	assert.deepEqual(outside(), before);
	assert.ok(s.exists(".codex/config.toml") === false);
	for (const named of [...BAD_SKILLS, "../outside/settings.json", "nonsense"]) {
		assert.ok(r.out.includes(named), named);
	}
	assert.ok(s.exists(STATE));
});

test("a skill whose recorded backup lies elsewhere is not restored from there", async () => {
	const s = sandbox();
	s.write(`${SPECS}/SKILL.md`, "mine\n");
	await runOk(s, ["--parts", "fx-skills", "--targets", "claude"], {
		"skill:claude:.claude/skills/shaping-specs": "replace",
	});
	const installed = s.read(`${SPECS}/SKILL.md`);
	editState(s, (record) => {
		record.items.find((item) => item.prior.backup).prior.backup = "../outside";
	});
	const r = await s.run(["remove", "--yes"]);
	assert.equal(r.code, 1, r.out);
	assert.equal(s.read(`${SPECS}/SKILL.md`), installed);
});

test("an MCP entry that the user changed stays in Claude Code and Codex", async () => {
	const s = sandbox();
	s.write(".claude.json", JSON.stringify({ mcpServers: { fx: OWN_ENTRY } }));
	s.write(CONFIG, '[mcp_servers.fx]\ncommand = "old-fx"\n');
	await runOk(s, ["--parts", PARTS], {
		...REPLACE_ENTRY,
		"mcp:codex:fx": "ours",
		targets: ["claude", "codex"],
	});
	const mine = { command: "newer-fx", args: [], env: { TOKEN: "mark-u" } };
	editJson(s, ".claude.json", (file) => (file.mcpServers.fx = mine));
	s.write(CONFIG, s.read(CONFIG).replace('["mcp"]', '["serve"]'));
	const config = s.read(CONFIG);
	s.clearCalls();
	const r = await runOk(s, ["remove", "--yes"]);
	assert.deepEqual(s.calls("claude"), []);
	assert.deepEqual(entry(s), mine);
	assert.equal(s.read(CONFIG), config);
	assert.match(
		r.out,
		/\.claude\.json.*differs in: .*command.*claude mcp remove/,
	);
	// The record held the only copy of the Claude Code entry from before creedify.
	const [kept, ...more] = keptEntries(s);
	assert.deepEqual(more, []);
	assert.deepEqual(JSON.parse(s.read(kept)), OWN_ENTRY);
	assert.equal(lstatSync(s.path(kept)).mode & 0o777, 0o600);
	assert.equal(lstatSync(dirname(s.path(kept))).mode & 0o777, 0o700);
	assert.ok(r.out.includes(`the entry you had before creedify`), r.out);
	assert.ok(r.out.includes(`~/${kept}`), r.out);
	assert.match(r.out, /config\.toml.*differs in: args/);
	// The install's copy of the file holds the entry that Codex had.
	assert.match(
		r.out,
		/before creedify is in the copy of ~\/\.codex\/config\.toml that the install made/,
	);
	assert.doesNotMatch(r.out, /mark-/);
	assert.ok(!s.exists(STATE));
});

const keptEntries = (s) =>
	Object.keys(s.filesUnder(".creedify/backups")).filter((path) =>
		path.endsWith("claude-mcp/fx.json"),
	);

test("the entry from before creedify is saved when the user deleted creedify's", async () => {
	const { s } = await replacedEntry();
	editJson(s, ".claude.json", (file) => delete file.mcpServers.fx);
	const dry = await runOk(s, ["remove", "--dry-run"]);
	assert.match(dry.out, /you deleted it.*will be saved/);
	assert.deepEqual(keptEntries(s), []);

	const r = await runOk(s, ["remove", "--yes"]);
	const [kept] = keptEntries(s);
	assert.deepEqual(JSON.parse(s.read(kept)), OWN_ENTRY);
	assert.ok(r.out.includes(`~/${kept}`), r.out);
	assert.doesNotMatch(r.out, /mark-/);
	assert.equal(entry(s), undefined);
	assert.ok(!s.exists(STATE));
});

test("an entry that cannot be saved stays on record", async () => {
	const { s } = await replacedEntry();
	editJson(s, ".claude.json", (file) => delete file.mcpServers.fx);
	// No backup folder can be made where a file stands.
	rmSync(s.path(".creedify/backups"), { recursive: true, force: true });
	s.write(".creedify/backups", "in the way");
	const r = await s.run(["remove", "--yes"]);
	assert.equal(r.code, 1, r.out);
	assert.match(r.out, /Failed:[\s\S]*MCP server fx/);
	assert.doesNotMatch(r.out, /is now in ~/);
	const item = state(s).items.find(
		(i) => i.kind === "mcp" && i.target === "claude",
	);
	assert.deepEqual(item.prior.value, OWN_ENTRY);
});

test("what was there before an update comes back, for a hook too", async () => {
	const hook = { type: "command", command: "echo fx", timeout: 10 };
	const s = sandbox();
	const settings = {
		hooks: { SessionStart: [{ matcher: "startup", hooks: [hook] }] },
		permissions: { ask: ["Bash(git tag:*)"] },
	};
	s.write(SETTINGS, JSON.stringify(settings));
	const install = ["--parts", "fx-settings", "--targets", "claude", "--yes"];
	await runOk(s, install);
	s.editPart("fx-settings", (part) => (part.hooks[0].hook.timeout = 20));
	await runOk(s, install);
	assert.equal(s.json(SETTINGS).hooks.SessionStart[0].hooks[0].timeout, 20);
	await runOk(s, ["remove", "--yes"]);
	assert.deepEqual(s.json(SETTINGS), settings);
});

test("a change that an install left half made is undone too", async () => {
	const s = sandbox();
	const install = ["--parts", "fx-settings", "--targets", "claude", "--yes"];
	await runOk(s, install);
	// An update to "max" was recorded and never written.
	editState(s, (record) => {
		const item = record.items.find((i) => i.kind === "key");
		Object.assign(item, {
			value: "max",
			status: "pending",
			before: { present: true, value: "xhigh" },
			last: "xhigh",
		});
	});
	await runOk(s, ["remove", "--yes"]);
	assert.ok(!s.exists(SETTINGS));
});

const REPLACE_ENTRY = { "mcp:claude:fx": "ours" };

test("the only copy of an entry that a failed install lost is put back", async () => {
	const s = sandbox();
	s.write(".claude.json", JSON.stringify({ mcpServers: { fx: OWN_ENTRY } }));
	// Adding creedify's entry fails, and so does putting the earlier one back.
	s.claude.fail(2, "boom");
	s.claude.fail(3, "boom");
	const install = await s.run(
		["--parts", "fx-mcp", "--targets", "claude"],
		REPLACE_ENTRY,
	);
	assert.equal(install.code, 1, install.out);
	assert.equal(entry(s), undefined);

	const r = await runOk(s, ["remove", "--yes"]);
	assert.doesNotMatch(r.out, /you deleted it/);
	assert.deepEqual(entry(s), OWN_ENTRY);
	assert.ok(!s.exists(STATE));
});

test("an entry lost between the two claude commands is put back", async () => {
	const { s } = await replacedEntry();
	// As a run leaves it that is killed after `mcp remove`: nothing there, the item pending.
	editJson(s, ".claude.json", (file) => delete file.mcpServers.fx);
	editState(s, (record) => {
		const item = record.items.find(
			(i) => i.kind === "mcp" && i.target === "claude",
		);
		Object.assign(item, { status: "pending", before: item.prior });
	});
	await runOk(s, ["remove", "--yes"]);
	assert.deepEqual(entry(s), OWN_ENTRY);
	assert.ok(!s.exists(STATE));
});

test("a skill lost between the two renames of its swap is put back", async () => {
	const s = sandbox();
	s.write(`${SPECS}/SKILL.md`, "mine\n");
	await runOk(s, ["--parts", "fx-skills", "--targets", "claude"], {
		"skill:claude:.claude/skills/shaping-specs": "replace",
	});
	rmSync(s.path(SPECS), { recursive: true });
	editState(s, (record) => {
		const item = record.items.find((i) => i.prior.backup);
		Object.assign(item, {
			status: "pending",
			before: { present: true, value: "what was there" },
		});
	});
	const r = await runOk(s, ["remove", "--yes"]);
	assert.doesNotMatch(r.out, /you deleted it/);
	assert.equal(s.read(`${SPECS}/SKILL.md`), "mine\n");
	assert.ok(!s.exists(STATE));
});

test("a hook and a rule that a half-done change left out are put back", async () => {
	const hook = { type: "command", command: "echo fx", timeout: 10 };
	const s = sandbox();
	const settings = {
		hooks: { SessionStart: [{ matcher: "startup", hooks: [hook] }] },
		permissions: { ask: ["Bash(git tag:*)"] },
	};
	s.write(SETTINGS, JSON.stringify(settings));
	await runOk(s, ["--parts", "fx-settings", "--targets", "claude", "--yes"]);
	rmSync(s.path(SETTINGS));
	editState(s, (record) => {
		for (const item of record.items) {
			Object.assign(item, { status: "pending", before: item.prior });
		}
	});
	await runOk(s, ["remove", "--yes"]);
	assert.deepEqual(s.json(SETTINGS), settings);
});

test("a repo link that someone pointed elsewhere stays", async () => {
	const s = sandbox();
	await runOk(s, ["--parts", "fx-skills", "--targets", "claude", "--yes"]);
	rmSync(s.path(".creedify/repo"));
	symlinkSync("/nowhere", s.path(".creedify/repo"));
	await runOk(s, ["remove", "--yes"]);
	assert.equal(readlinkSync(s.path(".creedify/repo")), "/nowhere");
	assert.ok(!s.exists(STATE));
});
