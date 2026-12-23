import { spawn } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";

const testsDir = import.meta.dirname;
const repoRoot = resolve(testsDir, "..");

// Node reads the arguments as glob patterns and passes when one matches nothing, so each is checked first.
function testFiles(named) {
	const files = named.length
		? named.map((name) => resolve(name))
		: readdirSync(testsDir, { recursive: true })
				.filter((name) => name.endsWith(".test.mjs"))
				.map((name) => join(testsDir, name));
	if (!files.length) throw new Error(`no test file under ${testsDir}`);
	for (const [i, file] of files.entries()) {
		if (!statSync(file, { throwIfNoEntry: false })?.isFile()) {
			throw new Error(`not a test file: ${named[i] ?? file}`);
		}
	}
	return files.map((file) => relative(repoRoot, file));
}

function testEnv(root) {
	const home = join(root, "h");
	mkdirSync(home);
	const env = { ...process.env, TMPDIR: root, HOME: home };
	// These point an agent at a real folder whatever HOME says.
	delete env.CLAUDE_CONFIG_DIR;
	delete env.CODEX_HOME;
	// Inherited from an outer test run, this makes the inner one skip every file and pass.
	delete env.NODE_TEST_CONTEXT;
	// A git hook exports these, and they would turn a test's git commands on the repo being committed.
	for (const name of Object.keys(env)) {
		if (name.startsWith("GIT_")) delete env[name];
	}
	return env;
}

async function run(files) {
	// Short, because tests nest socket paths below it and macOS caps those at 104 bytes.
	const root = realpathSync(mkdtempSync(join(tmpdir(), "c-")));
	try {
		const child = spawn(process.execPath, ["--test", ...files], {
			cwd: repoRoot,
			stdio: "inherit",
			env: testEnv(root),
		});
		// Removal waits for the child, which could otherwise write into the root again.
		for (const signal of ["SIGINT", "SIGTERM"]) {
			process.on(signal, () => child.kill(signal));
		}
		return await new Promise((done, fail) => {
			child.on("error", fail);
			child.on("close", (code) => done(code ?? 1));
		});
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

try {
	process.exitCode = await run(testFiles(process.argv.slice(2)));
} catch (error) {
	console.error(error.message);
	process.exitCode = 1;
}
