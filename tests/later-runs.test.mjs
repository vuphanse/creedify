// What a second and later install run does: the lists, what unticking removes, and what the
// flags leave alone.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
	installed,
	items,
	SETTINGS,
	STATE,
	under,
} from "./helpers/install.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

const ALL = ["fx-skills", "fx-settings", "fx-mcp", "fx-rules", "fx-requires"];

const ticked = (run, name) =>
	run.asked
		.find((entry) => entry.type === "checklist" && entry.name === name)
		.items.filter((item) => item.ticked)
		.map((item) => item.id);

const partIds = (s) => Object.keys(s.json(STATE).parts).sort();

test("later run ticks installed and new parts, and unticking removes", async () => {
	const s = sandbox();
	const none = { id: "fx-new", label: "Added since", description: "d" };
	// fx-mcp and fx-requires are declined in the first run.
	const first = await s.run([], {
		parts: ["fx-skills", "fx-settings", "fx-rules"],
	});
	assert.equal(first.code, 0, first.out);
	assert.deepEqual(ticked(first, "parts"), ALL);
	assert.deepEqual(ticked(first, "targets"), ["claude", "codex"]);

	s.addPart(none);
	const before = s.snapshot();
	const second = await s.run([], { confirm: false });
	assert.deepEqual(ticked(second, "parts"), [
		"fx-skills",
		"fx-settings",
		"fx-rules",
		"fx-new",
	]);
	assert.deepEqual(s.snapshot(), before);

	const unticked = await s.run([], { parts: ["fx-skills", "fx-rules"] });
	assert.equal(unticked.code, 0, unticked.out);
	const shown = unticked.asked.find((entry) => entry.type === "confirm").shown;
	assert.match(shown, /Fixture settings \(fx-settings\)/);
	assert.match(shown, /effortLevel: remove "xhigh"/);
	assert.match(shown, /permissions\.ask: remove "Bash\(git tag:\*\)"/);
	assert.match(
		unticked.out,
		/removed: ~\/\.claude\/settings\.json: effortLevel/,
	);
	assert.ok(!s.exists(SETTINGS));
	assert.deepEqual(partIds(s), ["fx-rules", "fx-skills"]);
	assert.ok(items(s).every((item) => item.part !== "fx-settings"));

	// fx-new was declined by the last confirmed run, so it is not offered as new again.
	const onlyClaude = await s.run([], { targets: ["claude"] });
	assert.equal(onlyClaude.code, 0, onlyClaude.out);
	assert.deepEqual(ticked(onlyClaude, "parts"), ["fx-skills", "fx-rules"]);
	assert.ok(!s.exists(".codex/skills/shaping-specs"));
	assert.ok(!s.exists(".codex/AGENTS.md"));
	assert.ok(s.exists(".claude/skills/shaping-specs/SKILL.md"));
	assert.ok(items(s).every((item) => item.target === "claude"));
	assert.deepEqual(s.json(STATE).parts["fx-skills"].targets, ["claude"]);

	const third = await s.run([]);
	assert.deepEqual(ticked(third, "targets"), ["claude"]);
	assert.deepEqual(third.plan.changes, []);

	// Everything that is installed can be unticked at once.
	const last = await s.run([], { parts: [] });
	assert.equal(last.code, 0, last.out);
	assert.ok(!s.exists(".claude/skills/shaping-specs"));
	assert.ok(!s.exists(".claude/CLAUDE.md"));
	assert.deepEqual(partIds(s), []);
});

test("unticking a new part alone is an answer to remember", async () => {
	const s = await installed("fx-skills");
	s.addPart({ id: "fx-new", label: "Added since", description: "d" });
	const run = await s.run([], { parts: ["fx-skills"] });
	assert.equal(run.code, 0, run.out);
	assert.equal(run.asked.at(-1).text, "Remember these answers?");
	const next = await s.run([]);
	assert.deepEqual(ticked(next, "parts"), ["fx-skills"]);
	assert.equal(
		next.asked.filter((entry) => entry.type === "confirm").length,
		0,
	);
});

test("--yes on a later run takes the ticks as they are and removes nothing", async () => {
	const s = await installed("fx-skills", { targets: "claude" });
	const run = await s.run(["--yes"]);
	assert.equal(run.code, 0, run.out);
	assert.deepEqual(run.plan.changes, []);
	assert.deepEqual(partIds(s), ["fx-skills"]);
	assert.ok(!s.exists(".codex/skills"));
});

test("flags leave unnamed parts and targets alone", async () => {
	const s = await installed("fx-settings", { targets: "claude,codex" });
	const before = s.snapshot();
	const run = await s.run(["--parts", "fx-skills"]);
	assert.equal(run.code, 0, run.out);
	const after = s.snapshot();
	for (const folder of [".claude/settings.json", ".codex/config.toml"]) {
		assert.deepEqual(under(after, folder), under(before, folder), folder);
	}
	assert.deepEqual(partIds(s), ["fx-settings", "fx-skills"]);
	assert.ok(s.exists(".codex/skills/shaping-specs/SKILL.md"));

	// An agent left off with --targets keeps what it has.
	const settled = s.snapshot();
	const named = await s.run(["--targets", "claude", "--yes"]);
	assert.equal(named.code, 0, named.out);
	assert.deepEqual(under(s.snapshot(), ".codex"), under(settled, ".codex"));
	assert.deepEqual(s.json(STATE).parts["fx-settings"].targets, [
		"claude",
		"codex",
	]);

	// With --parts, unticking an agent takes only the named part from it.
	const narrowed = await s.run(["--parts", "fx-skills"], {
		targets: ["claude"],
	});
	assert.equal(narrowed.code, 0, narrowed.out);
	assert.ok(!s.exists(".codex/skills/shaping-specs"));
	assert.equal(s.read(".codex/config.toml"), `model = "m"\n`);

	// With --targets, unticking a part takes it from the named agents alone.
	const partly = await s.run(["--targets", "codex"], { parts: ["fx-skills"] });
	assert.equal(partly.code, 0, partly.out);
	assert.ok(!s.exists(".codex/config.toml"));
	assert.equal(s.json(SETTINGS).effortLevel, "xhigh");
	assert.deepEqual(s.json(STATE).parts["fx-settings"].targets, ["claude"]);
});

test("a part skipped for a missing need or a declined CLI is not unticked", async () => {
	const s = await installed("fx-tool", {
		parts: "fixture-cli",
		targets: "claude",
		clis: ["claude", "npm", "bun", "shakespii", "whisper"],
	});
	const skill = ".claude/skills/authoring-skills/SKILL.md";
	assert.ok(s.exists(skill));
	rmSync(join(s.bin, "bun"));
	const run = await s.run([], {});
	assert.equal(run.code, 0, run.out);
	assert.match(run.out, /fx-tool: it needs bun/);
	assert.ok(s.exists(skill));
	assert.deepEqual(partIds(s), ["fx-tool"]);
});

test("a part required by one that is not listed stays", async () => {
	const s = sandbox();
	const extra = s.path("..", "x");
	s.addPart(
		{
			id: "x-needs",
			label: "Extra",
			description: "d",
			requires: ["fx-skills"],
			settings: [
				{
					target: "claude",
					file: "~/.claude/settings.json",
					path: ["extra"],
					value: 1,
				},
			],
		},
		extra,
	);
	const first = await s.run(["--extra-parts", extra, "--yes"]);
	assert.equal(first.code, 0, first.out);
	const run = await s.run([], { parts: [] });
	assert.equal(run.code, 0, run.out);
	assert.match(run.out, /fx-skills is ticked too, because x-needs needs it\./);
	assert.ok(s.exists(".claude/skills/shaping-specs/SKILL.md"));
	assert.equal(s.json(SETTINGS).extra, 1);
});
