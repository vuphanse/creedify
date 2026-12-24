import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	copyFileSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { nodeProblem } from "../src/main.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const tempDir = () => mkdtempSync(join(tmpdir(), "w-"));
const nodeEnv = (home) => ({ PATH: dirname(process.execPath), HOME: home });

function snapshot(folder) {
	const entries = readdirSync(folder, { recursive: true }).sort();
	return [".", ...entries].map((name) => {
		const stat = lstatSync(join(folder, name));
		const hash = stat.isFile()
			? createHash("sha256")
					.update(readFileSync(join(folder, name)))
					.digest("hex")
			: "";
		return `${name} ${stat.mode} ${stat.mtimeMs} ${hash}`;
	});
}

test("wrapper without node explains and changes nothing", () => {
	const home = tempDir();
	const emptyDir = tempDir();
	writeFileSync(join(home, "kept"), "as it was\n");
	const before = snapshot(home);
	for (const argv of [["./install.sh"], ["/bin/sh", "install.sh"]]) {
		const r = spawnSync(argv[0], argv.slice(1), {
			cwd: repoRoot,
			env: { PATH: emptyDir, HOME: home },
			encoding: "utf8",
		});
		assert.notEqual(r.status, 0);
		assert.match(r.stderr, /Node/);
		assert.match(r.stderr, /https:\/\/nodejs\.org/);
	}
	assert.deepEqual(snapshot(home), before);
});

test("wrapper works from another folder and passes arguments and the exit code through", () => {
	const env = nodeEnv(tempDir());
	const real = spawnSync(join(repoRoot, "install.sh"), ["--nope"], {
		cwd: "/",
		env,
		encoding: "utf8",
	});
	assert.equal(real.status, 2, real.stderr);

	// The real installer cannot show what it received, so a stand-in reports it from a clone path with a space.
	const clone = join(tempDir(), "a clone");
	mkdirSync(join(clone, "src"), { recursive: true });
	copyFileSync(join(repoRoot, "install.sh"), join(clone, "install.sh"));
	writeFileSync(
		join(clone, "src", "main.mjs"),
		"process.stdout.write(JSON.stringify(process.argv.slice(2)));\nprocess.exitCode = 7;\n",
	);
	const args = ["--parts", "a b", "", "*"];
	for (const [command, cwd, first] of [
		["/bin/sh", clone, ["install.sh"]],
		["/bin/sh", "/", [join(clone, "install.sh")]],
		["/bin/sh", dirname(clone), ["a clone/install.sh"]],
	]) {
		const r = spawnSync(command, [...first, ...args], {
			cwd,
			env,
			encoding: "utf8",
		});
		assert.equal(r.status, 7, r.stderr);
		assert.deepEqual(JSON.parse(r.stdout), args);
	}
});

test("the wrapper lets Node write no cache on a dry run or a run without changes", () => {
	const s = sandbox();
	const flags = ["--parts", "ai-cortex,ai-whisper", "--targets", "codex"];
	const install = (...more) => {
		const r = spawnSync(
			join(repoRoot, "install.sh"),
			[...flags, "--yes", ...more],
			{
				env: { ...s.env, NODE_COMPILE_CACHE: s.path(".cache", "node") },
				encoding: "utf8",
			},
		);
		assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
		return r.stdout;
	};
	const before = s.snapshot();
	assert.match(install("--dry-run"), /^Changes:$/m);
	assert.deepEqual(s.snapshot(), before);

	install();
	const installed = s.snapshot();
	assert.match(install(), /^Nothing to change\.$/m);
	assert.deepEqual(s.snapshot(), installed);
	s.assertClean();
});

test("an old Node is refused with the version needed", () => {
	assert.match(nodeProblem("20.1.0"), /22/);
	assert.equal(nodeProblem("22.0.0"), null);
	assert.equal(nodeProblem("100.0.0"), null);
});
