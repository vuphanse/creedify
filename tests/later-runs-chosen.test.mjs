// What was chosen and could not be finished is ticked again, until it is done or given up.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { items, STATE } from "./helpers/install.mjs";
import { runOk, sharedHome } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { STAND_INS } from "./helpers/stubs/box.mjs";

const without = (cmd) => STAND_INS.filter((other) => other !== cmd);
const cliBox = (cmd) =>
	sandbox({ parts: "fixture-cli", targets: ["claude"], clis: without(cmd) });
const skill = (name) => `.claude/skills/${name}/SKILL.md`;
const BUNDLE_SKILL = skill("ai-whisper-sdd");
const TOOL_SKILL = skill("authoring-skills");

const ticked = (run, name) =>
	run.asked
		.find((entry) => entry.name === name)
		.items.filter((item) => item.ticked)
		.map((item) => item.id);

const chosen = (s) => s.json(STATE).chosen;

async function unchanged(s, argv, answers) {
	const before = s.snapshot();
	const run = await s.run(argv, answers);
	assert.deepEqual(s.snapshot(), before, run.out);
	return run;
}

test("a part whose CLI failed to install is installed by the same command", async () => {
	const s = cliBox("whisper");
	s.failInstalls("registry is down");
	const argv = ["--yes", "--install-clis"];
	const failed = await s.run(argv);
	assert.equal(failed.code, 1, failed.out);
	assert.ok(chosen(s)["fx-bundle"]);
	s.failInstalls(null);
	await runOk(s, argv);
	assert.ok(s.exists(BUNDLE_SKILL));
	assert.deepEqual(chosen(s), {});
});

test("a part that failed to plan is installed once the machine is repaired", async () => {
	const s = sandbox({ targets: ["claude"] });
	s.write(".claude/settings.json", "{ broken");
	const failed = await s.run(["--yes"]);
	assert.equal(failed.code, 1, failed.out);
	s.write(".claude/settings.json", "{}");
	await runOk(s, ["--yes"]);
	assert.equal(s.json(".claude/settings.json").effortLevel, "xhigh");
	assert.deepEqual(chosen(s), {});
});

test("a part skipped under --yes for its CLI comes with --install-clis", async () => {
	const s = cliBox("whisper");
	await runOk(s, ["--yes"]);
	assert.ok(chosen(s)["fx-bundle"]);
	await unchanged(s, ["--yes"]);
	await runOk(s, ["--yes", "--install-clis"]);
	assert.ok(s.exists(BUNDLE_SKILL));
	assert.deepEqual(chosen(s), {});
});

test("a part skipped for a missing need comes once the need is there", async () => {
	const s = cliBox("bun");
	await runOk(s, ["--yes"]);
	const again = await unchanged(s, [], { confirm: false });
	assert.ok(ticked(again, "parts").includes("fx-tool"));
	s.addCli("bun");
	await runOk(s, ["--yes", "--install-clis"]);
	assert.ok(s.exists(TOOL_SKILL));
});

test("a part whose CLI the user declined is no longer chosen", async () => {
	const s = cliBox("whisper");
	await runOk(s, ["--yes"]);
	await runOk(s, [], { "cli:-:whisper": "no", confirm: true });
	assert.equal(chosen(s)["fx-bundle"], undefined);
	const after = await unchanged(s, []);
	assert.ok(!ticked(after, "parts").includes("fx-bundle"));

	// Declined on the first run that knew it.
	const first = cliBox("whisper");
	await runOk(first, ["--yes", "--parts", "fx-plain"]);
	first.write(STATE, JSON.stringify({ ...first.json(STATE), knownParts: [] }));
	await runOk(first, [], { "cli:-:whisper": "no", confirm: true });
	assert.ok(!ticked(await first.run([]), "parts").includes("fx-bundle"));
});

test("an unticked or removed part is no longer chosen", async () => {
	const s = cliBox("bun");
	await runOk(s, ["--yes"]);
	const parts = ["fx-plain", "fx-bundle", "fx-memory"];
	await runOk(s, [], {
		parts,
		"cli:-:whisper": "yes",
		"cli:-:ai-cortex": "yes",
		confirm: true,
	});
	assert.equal(chosen(s)["fx-tool"], undefined);
	assert.ok(!ticked(await s.run([]), "parts").includes("fx-tool"));

	const other = cliBox("bun");
	await runOk(other, ["--yes"]);
	await runOk(other, ["remove", "fx-tool", "--yes"]);
	assert.equal(chosen(other)["fx-tool"], undefined);
	assert.ok(!ticked(await other.run([]), "parts").includes("fx-tool"));
});

test("a known part that was ticked and failed stays ticked", async () => {
	const s = sandbox({ targets: ["claude"] });
	await runOk(s, ["--yes", "--parts", "fx-skills"]);
	await runOk(s, [], { parts: ["fx-skills"], confirm: true });
	s.write(".claude/settings.json", "{ broken");
	const failed = await s.run([], {
		parts: ["fx-skills", "fx-settings"],
		confirm: true,
	});
	assert.equal(failed.code, 1, failed.out);
	s.write(".claude/settings.json", "{}");
	await runOk(s, ["--yes"]);
	assert.equal(s.json(".claude/settings.json").effortLevel, "xhigh");
});

test("an agent that was chosen and not reached stays ticked", async () => {
	const s = sandbox();
	s.write(".codex/config.toml", "[[broken");
	const failed = await s.run(["--parts", "fx-mcp", "--yes"]);
	assert.equal(failed.code, 1, failed.out);
	s.write(".codex/config.toml", "");
	const again = await runOk(s, [], { confirm: true });
	assert.deepEqual(ticked(again, "targets"), ["claude", "codex"]);
	assert.match(s.read(".codex/config.toml"), /mcp_servers\.fx/);
	assert.deepEqual(chosen(s), {});
});

// A part of an extra folder, which waits for a command.
function addExtra(s, command) {
	const folder = join(s.root, "extra");
	const extra = {
		id: "my-extra",
		label: "My extra part",
		description: "A skill of my own choice",
		needs: [{ command, hint: "get it" }],
		skills: [{ from: "corpus", name: "authoring-skills" }],
	};
	s.addPart(extra, folder);
	return ["--extra-parts", folder];
}

test("a chosen part whose extra folder is not named stays chosen", async () => {
	const s = sandbox({ targets: ["claude"], clis: without("bun") });
	const argv = [...addExtra(s, "bun"), "--yes"];
	const first = await runOk(s, argv);
	assert.match(first.out, /my-extra: it needs bun/);
	const plain = await unchanged(s, []);
	assert.match(plain.out, /Nothing to change\./);
	assert.ok(!plain.asked.some((entry) => entry.type === "confirm"));
	s.addCli("bun");
	await runOk(s, argv);
	assert.ok(s.exists(TOOL_SKILL));
	assert.deepEqual(chosen(s), {});
});

test("an agent unticked with --parts stays chosen for the parts it does not name", async () => {
	const s = sandbox();
	await runOk(s, ["--parts", "fx-skills", "--yes"]);
	s.write(".codex/config.toml", "[[broken");
	const only = ["--parts", "fx-mcp", "--targets", "codex", "--yes"];
	const failed = await s.run(only);
	assert.equal(failed.code, 1, failed.out);
	assert.deepEqual(chosen(s), { "fx-mcp": ["codex"] });
	await runOk(s, ["--parts", "fx-settings"], { targets: ["claude"] });
	assert.deepEqual(chosen(s), { "fx-mcp": ["codex"] });
	s.write(".codex/config.toml", "");
	await runOk(s, ["--yes"]);
	assert.match(s.read(".codex/config.toml"), /mcp_servers\.fx/);
});

const BOTH = ["claude", "codex"];

// fx-skills is installed on both agents. fx-settings and my-extra were chosen for both and wait
// for a command that is not there.
function waitingBox() {
	const s = sandbox();
	s.editPart("fx-settings", (part) => {
		part.needs = [{ command: "nowhere", hint: "get it" }];
	});
	s.extra = addExtra(s, "nowhere");
	return s;
}
const waitingHome = sharedHome(waitingBox, (s) =>
	runOk(s, [...s.extra, "--parts", "fx-skills,fx-settings,my-extra", "--yes"]),
);

test("only what a shown list was about is taken off what is chosen", async () => {
	const settings = "fx-settings";
	const claude = { targets: ["claude"] };
	const onlySkills = { parts: ["fx-skills"] };
	const codex = ["--targets", "codex"];
	const skills = ["--parts", "fx-skills"];
	const named = ["--parts", settings];
	const extra = ["--parts", "my-extra"];
	// The flags, whether the extra folder is named, the answers, and the agents that fx-settings
	// and my-extra are still chosen for.
	const cases = [
		[[], false, {}, BOTH, BOTH],
		[[], true, {}, BOTH, BOTH],
		[[], false, claude, ["claude"], ["claude"]],
		[[], true, claude, ["claude"], ["claude"]],
		[[], false, onlySkills, [], BOTH],
		[[], true, onlySkills, [], []],
		[codex, false, {}, BOTH, BOTH],
		[codex, false, onlySkills, ["claude"], BOTH],
		[codex, true, onlySkills, ["claude"], ["claude"]],
		[skills, false, claude, BOTH, BOTH],
		[skills, true, claude, BOTH, BOTH],
		[named, false, claude, ["claude"], BOTH],
		[named, true, claude, ["claude"], BOTH],
		[extra, true, claude, BOTH, ["claude"]],
		[[...named, ...codex], false, {}, BOTH, BOTH],
		[["--yes"], false, {}, BOTH, BOTH],
		[["--yes"], true, {}, BOTH, BOTH],
		[["--yes", ...codex], true, {}, BOTH, BOTH],
		[["--yes", ...skills], true, {}, BOTH, BOTH],
		[["--yes", ...skills, ...codex], false, {}, BOTH, BOTH],
	];
	const found = [];
	const wrote = [];
	for (const [flags, folder, answers] of cases) {
		const { s } = await waitingHome();
		const before = s.read(STATE);
		const argv = [...(folder ? s.extra : []), ...flags];
		const run = await runOk(s, argv, answers);
		const left = [settings, "my-extra"].map((id) => chosen(s)[id] ?? []);
		found.push([flags, folder, answers, ...left]);
		if (Object.keys(answers).length) continue;
		const confirmed = run.asked.some((entry) => entry.type === "confirm");
		if (confirmed || s.read(STATE) !== before) wrote.push([flags, folder]);
	}
	assert.deepEqual(found, cases);
	assert.deepEqual(wrote, [], "a run with nothing to remember writes nothing");
});

test("an unticked agent is taken off a chosen part that is not listed too", async () => {
	const { s } = await waitingHome();
	const run = await runOk(s, [], { targets: ["claude"] });
	assert.deepEqual(ticked(run, "targets"), BOTH);
	assert.deepEqual(chosen(s)["my-extra"], ["claude"]);
	await unchanged(s, ["--yes"]);
	await unchanged(s, [...s.extra, "--yes"]);
	assert.ok(items(s).every((item) => item.target === "claude"));
});

test("an agent that was not ticked stays chosen for a part that is not listed", async () => {
	const s = waitingBox();
	const choose = (parts, targets) =>
		runOk(s, [...s.extra, "--parts", parts, "--targets", targets, "--yes"]);
	await choose("fx-skills,my-extra", "claude");
	await choose("my-extra", "codex");
	assert.deepEqual(chosen(s), { "my-extra": BOTH });
	const plain = await unchanged(s, []);
	assert.deepEqual(ticked(plain, "targets"), ["claude"]);
	assert.ok(!plain.asked.some((entry) => entry.type === "confirm"));
	await unchanged(s, ["--yes"]);
	assert.deepEqual(chosen(s), { "my-extra": BOTH });
});
