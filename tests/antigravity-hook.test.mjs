// What Antigravity gets from the session hook, run as the part's definition says to run it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readJson } from "./helpers/install.mjs";
import { repoRoot } from "./helpers/test-paths.mjs";

const RULES = "Workflow rules: always run the tests.";
const CLAUDE_SHAPE = JSON.stringify({
	hookSpecificOutput: {
		hookEventName: "SessionStart",
		additionalContext: RULES,
	},
});

// The command as the definition has it, read when a test needs it.
function hookCommand() {
	const { settings } = readJson("parts/ai-cortex/part.json");
	const { value } = settings.find((s) => s.target === "antigravity");
	return value.SessionStart[0].hooks[0];
}

const PLAIN_RULES = "## Workflow rules — 1 active\n- always run the tests";

// As ai-cortex answers: JSON only when "hook" is the argument after "--format", and otherwise, the
// "--format=hook" spelling included, plain text.
const AI_CORTEX = `case "$*" in
"memory list-workflow-rules --format hook") printf '%s' '${CLAUDE_SHAPE}' ;;
*) printf '%s\\n' '${PLAIN_RULES}' ;;
esac`;

// A home whose repo link leads to this clone, and a PATH with `aiCortex` as a shell script.
function hookHome(aiCortex) {
	const root = mkdtempSync(join(tmpdir(), "a-"));
	const [home, bin, project] = ["h", "b", "p"].map((name) => join(root, name));
	for (const folder of [join(home, ".creedify"), bin, project]) {
		mkdirSync(folder, { recursive: true });
	}
	symlinkSync(repoRoot, join(home, ".creedify", "repo"));
	symlinkSync(process.execPath, join(bin, "node"));
	const calls = join(root, "calls");
	if (aiCortex !== null) {
		const file = join(bin, "ai-cortex");
		writeFileSync(
			file,
			`#!/bin/sh\necho "$PWD $*" >> '${calls}'\n${aiCortex}\n`,
		);
		chmodSync(file, 0o755);
	}
	return { home, bin, project, calls };
}

function runHook({ home, bin, project }) {
	const input = {
		hookEventName: "SessionStart",
		conversationId: "c",
		cwd: project,
		workspacePaths: [project],
	};
	const started = Date.now();
	const result = spawnSync("/bin/sh", ["-c", hookCommand().command], {
		cwd: home,
		env: { HOME: home, PATH: `${bin}:/bin` },
		input: JSON.stringify(input),
		encoding: "utf8",
	});
	return { ...result, took: Date.now() - started };
}

function injected({ status, stdout, stderr }) {
	assert.equal(status, 0, stderr);
	assert.equal(stderr, "");
	const output = JSON.parse(stdout);
	const [step] = output.injectSteps;
	const text = step.systemMessage.systemMessage;
	assert.deepEqual(output, {
		injectSteps: [{ systemMessage: { systemMessage: text } }],
	});
	return text;
}

function assertOrientation(text) {
	assert.match(text, /^RULE: Before any/);
	assert.match(text, /rehydrate_project/);
	assert.doesNotMatch(text, /ToolSearch|mcp__/);
}

test("the hook gives the orientation rule and the workflow rules", () => {
	const box = hookHome(AI_CORTEX);
	const text = injected(runHook(box));
	assertOrientation(text);
	assert.ok(text.endsWith(`\n\n${RULES}`), text);
	assert.equal(
		readFileSync(box.calls, "utf8"),
		`${realpathSync(box.project)} memory list-workflow-rules --format hook\n`,
	);
});

test("rules that do not come as JSON are passed on as they are", () => {
	const box = hookHome(`printf '%s\\n' '${PLAIN_RULES}'`);
	const text = injected(runHook(box));
	assertOrientation(text);
	assert.ok(text.endsWith(`\n\n${PLAIN_RULES}`), text);
});

test("the orientation rule comes out whatever ai-cortex does", () => {
	const failures = {
		missing: null,
		fails: `printf '%s' '${CLAUDE_SHAPE}'; echo broken >&2; exit 1`,
		silent: "exit 0",
		"blank lines": "printf '\\n\\n'",
		"another shape": `echo '{"other":1}'`,
		null: "echo null",
	};
	for (const [name, script] of Object.entries(failures)) {
		const text = injected(runHook(hookHome(script)));
		assertOrientation(text);
		assert.ok(!text.includes(RULES), name);
		assert.ok(!text.includes("\n\n"), name);
	}
});

test("an ai-cortex that hangs is given up on before the hook's time is over", () => {
	// It ignores the polite signal, and leaves a child that holds its output open.
	const box = hookHome(`trap '' TERM; /bin/sleep 30`);
	const run = runHook(box);
	assertOrientation(injected(run));
	assert.ok(run.took < hookCommand().timeout * 1000 - 1000, `${run.took} ms`);
});
