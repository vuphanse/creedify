// The real parts against settings that the user has already made their own.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BEGIN, END, readBlock } from "../src/preferences/block.mjs";
import { previewText } from "../src/report.mjs";
import {
	CONFIG,
	items,
	keyId,
	questions,
	readJson,
	SETTINGS,
} from "./helpers/install.mjs";
import {
	AGENTS,
	INSTRUCTIONS,
	livedInHome,
	realSandbox,
} from "./helpers/lived-in.mjs";

const ORIENTATION = String.raw`echo '{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"RULE: Before any ls/Bash/git codebase exploration, first load ai-cortex MCP tool schemas via ToolSearch with query \"select:mcp__ai-cortex__rehydrate_project,mcp__ai-cortex__suggest_files,mcp__ai-cortex__suggest_files_deep,mcp__ai-cortex__suggest_files_semantic,mcp__ai-cortex__blast_radius,mcp__ai-cortex__index_project,mcp__ai-cortex__recall_memory,mcp__ai-cortex__get_memory,mcp__ai-cortex__record_memory,mcp__ai-cortex__deprecate_memory,mcp__ai-cortex__confirm_memory\", then call mcp__ai-cortex__rehydrate_project for project orientation. Only fall back to ls/grep/rg after ai-cortex or when ai-cortex is insufficient."}}'`;
const CAPTURE = { type: "command", command: "ai-cortex history capture" };
const HOOKS = [
	{
		event: "SessionStart",
		hook: {
			type: "command",
			command: ORIENTATION,
			statusMessage: "Injecting ai-cortex reminder...",
		},
	},
	{
		event: "SessionStart",
		matcher: "startup|resume|clear|compact",
		hook: {
			type: "command",
			command: "ai-cortex memory list-workflow-rules --format=hook",
			timeout: 10,
		},
	},
	{
		event: "PreToolUse",
		matcher: "Edit|Write|MultiEdit",
		hook: {
			type: "command",
			command: "ai-cortex memory surface-hook",
			timeout: 5,
		},
	},
	{ event: "PreCompact", matcher: "", hook: CAPTURE },
	{ event: "SessionEnd", matcher: "", hook: CAPTURE },
];

const install = (parts, targets = "claude") => [
	...["--parts", parts],
	...["--targets", targets],
];

// The settings without the five hooks, each of which must be there exactly once.
function withoutHooks(settings) {
	const left = structuredClone(settings);
	for (const { event, matcher, hook } of HOOKS) {
		const groups = left.hooks[event] ?? [];
		const found = groups.filter(
			(group) =>
				group.matcher === matcher &&
				group.hooks.some((other) => other.command === hook.command),
		);
		assert.equal(found.length, 1, `${event} ${hook.command}`);
		assert.deepEqual(found[0].hooks, [hook]);
		groups.splice(groups.indexOf(found[0]), 1);
		if (!groups.length) delete left.hooks[event];
	}
	return left;
}

test("ai-cortex hooks are added once and everything else is kept", async () => {
	const s = livedInHome(realSandbox());
	const original = s.json(SETTINGS);
	const first = await s.run([...install("ai-cortex"), "--yes"]);
	assert.equal(first.code, 0, first.out);
	const { autoMemoryEnabled, ...rest } = withoutHooks(s.json(SETTINGS));
	assert.equal(autoMemoryEnabled, false);
	assert.deepEqual(rest, original);

	const after = s.read(SETTINGS);
	const second = await s.run([...install("ai-cortex"), "--yes"]);
	assert.equal(second.code, 0, second.out);
	assert.equal(s.read(SETTINGS), after);
});

test("auto memory conflict, three answers", async () => {
	const id = keyId("claude", "autoMemoryEnabled");
	const cases = [
		{ answer: "ours", flags: [], value: false },
		{ answer: "theirs", flags: [], value: true },
		{ answer: null, flags: ["--yes"], value: true },
	];
	for (const { answer, flags, value } of cases) {
		const s = realSandbox();
		s.write(SETTINGS, `{"autoMemoryEnabled":true}`);
		const r = await s.run([...install("ai-cortex"), ...flags], {
			...(answer && { [id]: answer }),
		});
		assert.equal(r.code, 0, r.out);
		assert.equal(s.json(SETTINGS).autoMemoryEnabled, value, String(answer));
		const item = items(s, "key").find((i) =>
			i.location.includes("autoMemoryEnabled"),
		);
		if (value) {
			assert.equal(item, undefined);
			assert.match(r.out, /autoMemoryEnabled: kept yours/);
		} else {
			assert.deepEqual(item.prior, { present: true, value: true });
		}
		withoutHooks(s.json(SETTINGS));
		assert.ok(s.json(".claude.json").mcpServers["ai-cortex"]);
	}
});

test("effort conflict asks, and --yes keeps the user's value", async () => {
	const id = keyId("claude", "effortLevel");
	const low = () => {
		const s = realSandbox();
		s.write(SETTINGS, `{"effortLevel":"low"}`);
		return s;
	};
	const asked = low();
	const r = await asked.run(install("working-setup"), { [id]: "ours" });
	assert.deepEqual(
		questions(r).map((question) => question.id),
		[id],
	);
	assert.equal(asked.json(SETTINGS).effortLevel, "xhigh");

	const scripted = low();
	scripted.write(CONFIG, `model = "mine"\n`);
	const kept = await scripted.run([
		...install("working-setup", "claude,codex"),
		"--yes",
	]);
	assert.equal(kept.code, 0, kept.out);
	assert.equal(scripted.json(SETTINGS).effortLevel, "low");
	assert.match(scripted.read(CONFIG), /^model = "mine"$/m);
	const preview = previewText(kept.plan);
	assert.match(preview, /effortLevel: kept yours/);
	assert.match(preview, /model: kept yours/);
	assertNotesClaimNoChange(preview);
});

test("working-setup notes appear in the preview", async () => {
	const s = realSandbox();
	const r = await s.run([
		...install("working-setup", "claude,codex,antigravity"),
		...["--dry-run", "--yes"],
	]);
	const preview = previewText(r.plan);
	assert.match(preview, /raises usage/);
	assert.match(preview, /depends on your plan/);
	assert.match(preview, /author's own setup/);
	assertNotesClaimNoChange(preview);
});

// A note is printed also when the user's own value or file is kept, so none may say that
// something is changed.
function assertNotesClaimNoChange(preview) {
	const [, notes] = preview.split("\nNotes:\n");
	assert.doesNotMatch(notes, /becomes|that is set|gets the/);
}

test("working-setup renders one block per instruction file", async () => {
	const s = livedInHome(realSandbox());
	const local = ".creedify/preferences.local.json";
	s.write(
		local,
		JSON.stringify({ ...s.json(local), selectedProfile: "minimal" }),
	);
	const originals = AGENTS.map((agent) => s.read(INSTRUCTIONS[agent]));
	const r = await s.run(["--parts", "working-setup,ai-cortex", "--yes"]);
	assert.equal(r.code, 0, r.out);

	const { hard, conditional } = readJson(
		"preferences/profiles/personal.json",
	).preferences;
	assert.equal(hard.length, 19);
	AGENTS.forEach((agent, i) => {
		const text = s.read(INSTRUCTIONS[agent]);
		for (const marker of [BEGIN, END]) {
			assert.equal(text.split(marker).length, 2, agent);
		}
		const { before, body, after } = readBlock(text);
		assert.ok(before.startsWith(originals[i]), agent);
		assert.match(before.slice(originals[i].length), /^\n*$/);
		assert.match(after, /^\n?$/);
		for (const { rule } of [...hard, ...conditional]) {
			assert.ok(body.includes(rule), `${agent}: ${rule}`);
		}
		assert.ok(body.includes("~/.creedify/local-docs/<project-name>/"));
		assert.ok(!body.includes(".ai-pref-nsync"));
		assert.ok(body.includes("use ai-cortex for codebase search"), agent);
		assert.ok(body.includes("Mark-own-rule"), agent);
	});
});
