// Runs of the two preference scripts, each as a process of its own in a sandbox's home.
import { execFile, fork } from "node:child_process";
import { moduleUrl } from "./module-child.mjs";
import { scriptPath } from "./test-paths.mjs";

export const LOCAL = ".creedify/preferences.local.json";

export function startScript(s, name, args = []) {
	return new Promise((done) => {
		execFile(
			process.execPath,
			[scriptPath(name), ...args],
			{ env: { ...s.env, HOME: s.home } },
			(error, stdout, stderr) =>
				done({ code: error ? error.code : 0, stdout, stderr }),
		);
	});
}

// Starts a script that stops where it waits for a lock. `waits` tells whether it got there, or
// ended without. `goOn` lets it try the lock again, and gives what startScript does.
export function startHeld(s, name, args = []) {
	const child = fork(scriptPath(name), args, {
		env: { ...s.env, HOME: s.home },
		execArgv: ["--import", moduleUrl("tests/helpers/hold-script.mjs")],
		silent: true,
	});
	let stdout = "";
	let stderr = "";
	child.stdout.on("data", (chunk) => (stdout += chunk));
	child.stderr.on("data", (chunk) => (stderr += chunk));
	const done = new Promise((resolve) => {
		child.on("close", (code) => resolve({ code, stdout, stderr }));
	});
	let held = true;
	// The script can be gone by then, which `done` tells.
	const tryAgain = () => child.connected && child.send("again", () => {});
	const waits = new Promise((resolve) => {
		child.on("message", () => (held ? resolve(true) : tryAgain()));
		done.then(() => resolve(false));
	});
	const goOn = () => {
		held = false;
		tryAgain();
		return done;
	};
	return { waits, goOn };
}

// `start` is one of the two above, whose result these give.
export const render = (s, args, start = startScript) =>
	start(s, "render-preferences.mjs", args);

export const memorize = (
	s,
	id,
	rule = `Rule ${id}.`,
	more = [],
	start = startScript,
) =>
	start(s, "memorize-preference.mjs", [
		...["--kind", "hard", "--id", id, "--category", "testing"],
		...["--rule", rule, ...more],
	]);
