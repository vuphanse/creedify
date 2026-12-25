import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, sep } from "node:path";
import { test } from "node:test";
import { createContext } from "../src/context.mjs";
import { detectTargets, TARGETS } from "../src/targets.mjs";
import { appears, moduleUrl, startModule } from "./helpers/module-child.mjs";
import { repoFilePath, repoRoot } from "./helpers/test-paths.mjs";

const tempDir = () => realpathSync(mkdtempSync(join(tmpdir(), "x-")));

function context(given = {}) {
	const home = given.home ?? tempDir();
	const env = { PATH: dirname(process.execPath), ...given.env };
	return createContext({ repoRoot, ...given, home, env });
}

const inside = (path, folder) =>
	path === folder || path.startsWith(folder + sep);

test("target table", () =>
	assert.deepEqual(TARGETS, [
		{
			id: "claude",
			label: "Claude Code",
			detect: "~/.claude",
			skillsDir: "~/.claude/skills",
			instructions: "~/.claude/CLAUDE.md",
			mcp: { file: "~/.claude.json", key: "mcpServers" },
		},
		{
			id: "codex",
			label: "Codex",
			detect: "~/.codex",
			skillsDir: "~/.codex/skills",
			instructions: "~/.codex/AGENTS.md",
			mcp: { file: "~/.codex/config.toml", key: "mcp_servers" },
		},
		{
			id: "antigravity",
			label: "Antigravity",
			detect: "~/.gemini/config",
			skillsDir: "~/.gemini/config/skills",
			instructions: "~/.gemini/AGENTS.md",
			mcp: { file: "~/.gemini/config/mcp_config.json", key: "mcpServers" },
		},
	]));

test("detects exactly the targets whose folder exists", () => {
	const detected = (folders, files = []) => {
		const ctx = context();
		for (const folder of folders)
			mkdirSync(join(ctx.home, folder), { recursive: true });
		for (const file of files) writeFileSync(join(ctx.home, file), "");
		return detectTargets(ctx).map((target) => target.id);
	};
	assert.deepEqual(detected([]), []);
	assert.deepEqual(detected([".claude"]), ["claude"]);
	assert.deepEqual(detected([".codex"]), ["codex"]);
	assert.deepEqual(detected([".claude", ".codex", ".gemini/config"]), [
		"claude",
		"codex",
		"antigravity",
	]);
	assert.deepEqual(detected([".gemini"]), []);
	assert.deepEqual(detected([], [".claude", ".gemini"]), []);
});

test("child processes get the home being set up and no config overrides", () => {
	const home = tempDir();
	const other = tempDir();
	const ctx = context({
		home,
		env: { HOME: "/elsewhere", CLAUDE_CONFIG_DIR: other, CODEX_HOME: other },
	});
	const env = JSON.parse(
		ctx.run([process.execPath, "-p", "JSON.stringify(process.env)"]).stdout,
	);
	assert.equal(env.HOME, home);
	assert.ok(!("CLAUDE_CONFIG_DIR" in env) && !("CODEX_HOME" in env));
	assert.equal(ctx.env.HOME, home);
	assert.deepEqual(ctx.ignoredEnv, ["CLAUDE_CONFIG_DIR", "CODEX_HOME"]);
	assert.deepEqual(context({ env: { CODEX_HOME: other } }).ignoredEnv, [
		"CODEX_HOME",
	]);
	assert.deepEqual(context().ignoredEnv, []);
});

test("run passes input and extra environment, and never uses a shell", () => {
	const ctx = context({ env: { KEPT: "kept" } });
	const script = `process.stdin.on("data", (d) => process.stdout.write(d + " " + process.env.HOME + " " + process.env.KEPT));`;
	const other = tempDir();
	const piped = ctx.run([process.execPath, "-e", script], {
		input: "in",
		env: { HOME: other },
	});
	assert.deepEqual(piped, { code: 0, stdout: `in ${other} kept`, stderr: "" });
	const literal = "$HOME; echo *";
	assert.equal(
		ctx.run([process.execPath, "-p", "process.argv[1]", literal]).stdout,
		`${literal}\n`,
	);
});

test("run reports failure without throwing and takes large output", () => {
	const ctx = context();
	const missing = ctx.run(["no-such-command-here"]);
	assert.equal(missing.code, 127);
	assert.match(missing.problem, /cannot run no-such-command-here/);
	assert.equal(missing.stderr, "");
	const failed = ctx.run([
		process.execPath,
		"-e",
		`process.stderr.write("bad"); process.exit(3)`,
	]);
	assert.deepEqual(failed, { code: 3, stdout: "", stderr: "bad" });
	const killed = ctx.run([
		process.execPath,
		"-e",
		`process.kill(process.pid, "SIGKILL")`,
	]);
	assert.notEqual(killed.code, 0);
	assert.match(killed.problem, /stopped by SIGKILL/);
	for (const argv of [[""], [], ["echo", "a\0b"], ["e\0cho"]]) {
		const refused = ctx.run(argv);
		assert.equal(refused.code, 127, JSON.stringify(argv));
		assert.match(refused.problem, /cannot run/);
	}
	const large = ctx.run([
		process.execPath,
		"-e",
		`process.stdout.write("a".repeat(3 * 1024 * 1024))`,
	]);
	assert.equal(large.code, 0, large.stderr);
	assert.equal(large.stdout.length, 3 * 1024 * 1024);
});

test("which finds only executable files on the context's PATH", () => {
	const first = tempDir();
	const second = tempDir();
	writeFileSync(join(first, "tool"), "", { mode: 0o644 });
	mkdirSync(join(first, "folder"));
	writeFileSync(join(second, "tool"), "", { mode: 0o755 });
	const ctx = context({ env: { PATH: [first, second].join(delimiter) } });
	assert.equal(ctx.which("tool"), join(second, "tool"));
	assert.equal(ctx.which("folder"), null);
	assert.equal(ctx.which("node"), null);
	assert.equal(ctx.which(join(second, "tool")), join(second, "tool"));
	assert.equal(context({ env: { PATH: "" } }).which("tool"), null);
});

test("expand and tilde stand for the home being set up", () => {
	const ctx = context();
	const { home } = ctx;
	assert.equal(ctx.expand("~"), home);
	assert.equal(ctx.expand("~/.claude/skills"), join(home, ".claude/skills"));
	assert.equal(ctx.expand("/etc/x"), "/etc/x");
	assert.equal(ctx.expand("~other/x"), "~other/x");
	assert.equal(ctx.tilde(home), "~");
	assert.equal(ctx.tilde(join(home, "a/b")), "~/a/b");
	assert.equal(ctx.tilde(`${home}-other/a`), `${home}-other/a`);
});

test("parts come from the clone unless another folder is given", () => {
	assert.equal(context().partsDir, join(repoRoot, "parts"));
	assert.equal(context({ partsDir: "/p" }).partsDir, "/p");
});

test("the temporary folder is made once, when first asked for", () => {
	const base = tempDir();
	const ctx = context({ env: { TMPDIR: base } });
	assert.deepEqual(readdirSync(base), []);
	const first = ctx.tmp();
	assert.equal(ctx.tmp(), first);
	assert.equal(dirname(first), base);
	assert.ok(basename(first).length <= 9, first);
	writeFileSync(join(first, "file"), "");
	ctx.cleanup();
	assert.ok(!existsSync(first));
	ctx.cleanup();
});

test("the temporary folder is outside home even when TMPDIR is inside it", () => {
	const home = tempDir();
	mkdirSync(join(home, "tmp"));
	for (const TMPDIR of [join(home, "tmp"), home]) {
		const ctx = context({ home, env: { TMPDIR } });
		try {
			assert.ok(!inside(ctx.tmp(), home), ctx.tmp());
			assert.equal(dirname(ctx.tmp()), realpathSync("/tmp"));
		} finally {
			ctx.cleanup();
		}
	}
});

test("many contexts add no more process listeners than one", () => {
	const counts = () =>
		["exit", "SIGINT", "SIGTERM", "SIGHUP"].map((name) =>
			process.listenerCount(name),
		);
	const made = [context()];
	made[0].tmp();
	const one = counts();
	for (let i = 0; i < 20; i += 1) {
		made.push(context());
		made.at(-1).tmp();
	}
	assert.deepEqual(counts(), one);
	for (const ctx of made) ctx.cleanup();
});

// Prints the temporary folder, then does what `then` says.
const owner = (then) => `
import { createContext } from ${JSON.stringify(moduleUrl("src/context.mjs"))};
const ctx = createContext({ home: ${JSON.stringify(tempDir())}, env: process.env, repoRoot: "/r" });
process.stdout.write(ctx.tmp() + "\\n");
${then}
`;

test("the temporary folder goes at exit and after an uncaught error", async () => {
	for (const [then, code] of [
		["", 0],
		[`throw new Error("boom");`, 1],
		[`Promise.reject(new Error("boom"));`, 1],
	]) {
		const run = startModule(owner(then));
		const path = await run.firstLine;
		assert.equal((await run.done).code, code, then);
		assert.ok(!existsSync(path), then);
	}
});

test("the temporary folder goes on a signal", async () => {
	for (const [signal, code] of [
		["SIGINT", 130],
		["SIGTERM", 143],
		["SIGHUP", 129],
	]) {
		const run = startModule(owner("setInterval(() => {}, 1000);"));
		const path = await run.firstLine;
		assert.ok(existsSync(path));
		run.child.kill(signal);
		assert.equal((await run.done).code, code, signal);
		assert.ok(!existsSync(path), signal);
	}
});

test("Ctrl-C while a command runs ends the run at once", async () => {
	// The terminal signals the whole group. One command dies of it, the other exits as if it had.
	for (const command of [
		`: > "$1"; exec sleep 30`,
		`trap 'exit 130' INT; : > "$1"; sleep 30`,
	]) {
		const folder = tempDir();
		const ready = join(folder, "ready");
		const after = join(folder, "after");
		const argv = JSON.stringify(["/bin/sh", "-c", command, "sh", ready]);
		const run = startModule(
			owner(`
import { writeFileSync } from "node:fs";
ctx.run(${argv});
writeFileSync(${JSON.stringify(after)}, "");`),
			{ detached: true },
		);
		const path = await run.firstLine;
		await appears(ready);
		process.kill(-run.child.pid, "SIGINT");
		assert.equal((await run.done).code, 130, command);
		assert.ok(!existsSync(after), command);
		assert.ok(!existsSync(path), command);
	}
});

test("main.mjs builds a context from the real environment", () => {
	const home = tempDir();
	const r = spawnSync(process.execPath, [repoFilePath("src/main.mjs")], {
		env: { PATH: dirname(process.execPath), HOME: home },
		encoding: "utf8",
	});
	assert.equal(r.status, 2, r.stderr);
	assert.match(r.stdout, /^.*no terminal to ask in.*--yes.*\n$/);
});
