import { spawnSync } from "node:child_process";
import {
	accessSync,
	constants,
	mkdtempSync,
	realpathSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve, sep } from "node:path";

// Each of these points an agent at a folder other than the one in the home being set up.
const OVERRIDES = ["CLAUDE_CONFIG_DIR", "CODEX_HOME"];
const SIGNAL_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };
const MAX_OUTPUT = 64 * 1024 * 1024;

const pending = new Set();
let listening = false;

function finish() {
	for (const task of [...pending]) {
		pending.delete(task);
		try {
			task();
		} catch (error) {
			console.error(error.message);
		}
	}
}

// Runs `task` however the process ends, and returns a call that withdraws it.
// The listeners are shared, so any number of tasks adds one of each.
export function onProcessEnd(task) {
	if (!listening) {
		listening = true;
		// Also emitted after an uncaught error.
		process.on("exit", finish);
		for (const [signal, code] of Object.entries(SIGNAL_CODES)) {
			process.on(signal, () => process.exit(code));
		}
	}
	pending.add(task);
	return () => pending.delete(task);
}

function isInside(path, folder) {
	return path === folder || path.startsWith(join(folder, sep));
}

export function realPath(path) {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
}

function makeTmp(home, env) {
	let base = realPath(env.TMPDIR || tmpdir());
	if (isInside(base, realPath(home))) base = realPath("/tmp");
	return realpathSync(mkdtempSync(join(base, "cf-")));
}

function isExecutableFile(path) {
	try {
		accessSync(path, constants.X_OK);
		return statSync(path).isFile();
	} catch {
		return false;
	}
}

// `problem` is our own word on what went wrong, apart from the command's output, which a caller
// may have to hold back.
function run(argv, { env, input, cwd }) {
	const [command, ...args] = argv;
	if (!command || argv.some((arg) => arg.includes("\0"))) {
		const problem =
			"cannot run a command with an empty name or a NUL character in it";
		return { code: 127, stdout: "", stderr: "", problem };
	}
	const result = spawnSync(command, args, {
		env,
		input,
		cwd,
		encoding: "utf8",
		maxBuffer: MAX_OUTPUT,
	});
	// Ctrl-C reaches the command too, and our own handler cannot run until this stack unwinds,
	// by which time the next change would be made. 130 is how a command says it was interrupted.
	if (result.signal === "SIGINT" || result.status === SIGNAL_CODES.SIGINT) {
		process.exit(SIGNAL_CODES.SIGINT);
	}
	const stdout = result.stdout ?? "";
	const stderr = result.stderr ?? "";
	if (result.error) {
		const problem = `cannot run ${command}: ${result.error.message}`;
		return { code: 127, stdout, stderr, problem };
	}
	if (result.signal) {
		const problem = `${command} was stopped by ${result.signal}`;
		return { code: 1, stdout, stderr, problem };
	}
	return { code: result.status, stdout, stderr };
}

export function createContext({
	home: givenHome,
	env: givenEnv,
	repoRoot,
	partsDir = join(repoRoot, "parts"),
	isTTY = false,
	prompter = null,
	out = (line) => process.stdout.write(`${line}\n`),
	now = () => new Date(),
	onPlan,
}) {
	const home = resolve(givenHome);
	// A command that is only asked something must not leave Node's compile cache under home.
	const env = { ...givenEnv, HOME: home, NODE_DISABLE_COMPILE_CACHE: "1" };
	const ignoredEnv = OVERRIDES.filter((name) => env[name] !== undefined);
	for (const name of ignoredEnv) delete env[name];

	let folder = null;
	let withdraw = null;
	const removeTmp = () => {
		if (folder) rmSync(folder, { recursive: true, force: true });
		folder = null;
	};

	return {
		home,
		env,
		ignoredEnv,
		repoRoot,
		partsDir,
		isTTY,
		prompter,
		out,
		now,
		onPlan,
		expand(path) {
			if (path === "~") return home;
			return path.startsWith("~/") ? join(home, path.slice(2)) : path;
		},
		tilde(path) {
			return isInside(path, home) ? `~${path.slice(home.length)}` : path;
		},
		tmp() {
			if (!folder) {
				folder = makeTmp(home, env);
				withdraw = onProcessEnd(removeTmp);
			}
			return folder;
		},
		cleanup() {
			withdraw?.();
			removeTmp();
		},
		which(command) {
			const candidates = command.includes(sep)
				? [command]
				: (env.PATH ?? "")
						.split(delimiter)
						.filter(Boolean)
						.map((dir) => join(dir, command));
			return candidates.find(isExecutableFile) ?? null;
		},
		// A variable given as undefined is one the command does not get.
		run(argv, { env: extra, input, cwd } = {}) {
			return run(argv, { env: { ...env, ...extra }, input, cwd });
		},
	};
}
