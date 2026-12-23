import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const runner = fileURLToPath(new URL("run.mjs", import.meta.url));

// A stand-in test that writes what it was given to the file named by MARK.
const report = `
import { readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { test } from "node:test";
test("report", () => {
	const { HOME, TMPDIR, MARK, CLAUDE_CONFIG_DIR, CODEX_HOME } = process.env;
	writeFileSync(MARK, JSON.stringify({
		HOME, TMPDIR, tmp: tmpdir(), real: realpathSync(TMPDIR), inHome: readdirSync(HOME),
		agentDirs: [CLAUDE_CONFIG_DIR ?? null, CODEX_HOME ?? null],
		gitVars: Object.keys(process.env).filter((name) => name.startsWith("GIT_")),
	}));
});
`;

function project(files = {}) {
	const root = mkdtempSync(join(tmpdir(), "r-"));
	mkdirSync(join(root, "tests", "deep"), { recursive: true });
	copyFileSync(runner, join(root, "tests", "run.mjs"));
	for (const [name, text] of Object.entries(files))
		writeFileSync(join(root, "tests", name), text);
	const mark = join(root, "mark");
	const env = {
		...process.env,
		MARK: mark,
		CLAUDE_CONFIG_DIR: root,
		CODEX_HOME: root,
		GIT_DIR: root,
		GIT_INDEX_FILE: join(root, "index"),
		GIT_WORK_TREE: root,
	};
	return {
		root,
		mark,
		env,
		run: (...args) =>
			spawnSync(process.execPath, ["tests/run.mjs", ...args], {
				cwd: root,
				env,
				encoding: "utf8",
			}),
		seen: () => JSON.parse(readFileSync(mark, "utf8")),
	};
}

test("tests run with a short temporary root and an empty home that are removed", () => {
	const p = project({ "deep/a.test.mjs": report });
	const r = p.run();
	assert.equal(r.status, 0, r.stdout + r.stderr);
	const seen = p.seen();
	assert.equal(seen.tmp, seen.TMPDIR);
	assert.equal(seen.real, seen.TMPDIR);
	assert.ok(seen.HOME.startsWith(`${seen.TMPDIR}/`));
	assert.ok(basename(seen.TMPDIR).length <= 8, seen.TMPDIR);
	assert.ok(basename(seen.HOME).length <= 2, seen.HOME);
	assert.deepEqual(seen.inHome, []);
	assert.deepEqual(seen.agentDirs, [null, null]);
	assert.deepEqual(seen.gitVars, []);
	assert.ok(!existsSync(seen.TMPDIR));
});

test("named files run alone and a failing one fails the run", () => {
	const p = project({
		"a.test.mjs": report,
		"b.test.mjs": `throw new Error("boom");\n`,
	});
	assert.equal(p.run("tests/a.test.mjs").status, 0);
	assert.ok(!existsSync(p.seen().TMPDIR));
	assert.equal(p.run().status, 1);
	assert.ok(!existsSync(p.seen().TMPDIR));
});

test("a run that would test nothing, or misses a named file, fails", () => {
	const empty = project().run();
	assert.notEqual(empty.status, 0);
	assert.match(empty.stderr, /no test/i);

	const p = project({ "a.test.mjs": report });
	for (const missing of ["tests/gone.test.mjs", "tests/deep"]) {
		const r = p.run("tests/a.test.mjs", missing);
		assert.notEqual(r.status, 0);
		assert.ok(r.stderr.includes(missing), r.stderr);
	}
	assert.ok(!existsSync(p.mark));
});

test("an interrupted run removes its temporary root", async () => {
	const p = project({
		"a.test.mjs": `${report}
test("hang", async () => new Promise((done) => setTimeout(done, 20_000)));
`,
	});
	const child = spawn(process.execPath, ["tests/run.mjs"], {
		cwd: p.root,
		env: p.env,
		stdio: "ignore",
	});
	const closed = new Promise((done) => child.on("close", done));
	for (let i = 0; i < 200 && !existsSync(p.mark); i += 1) await sleep(50);
	const { TMPDIR } = p.seen();
	child.kill("SIGINT");
	assert.notEqual(await closed, 0);
	assert.ok(!existsSync(TMPDIR));
});
