// Runs of the two preference scripts, each as a process of its own in a sandbox's home.
import { execFile } from "node:child_process";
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

export const render = (s, args) =>
	startScript(s, "render-preferences.mjs", args);

export const memorize = (s, id, rule = `Rule ${id}.`, more = []) =>
	startScript(s, "memorize-preference.mjs", [
		...["--kind", "hard", "--id", id, "--category", "testing"],
		...["--rule", rule, ...more],
	]);
