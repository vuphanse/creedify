import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { repoFilePath } from "./test-paths.mjs";

export const moduleUrl = (file) => pathToFileURL(repoFilePath(file)).href;

// Runs module source in its own process, for what ends a process or depends on its signals.
export function startModule(source) {
	const child = spawn(process.execPath, ["--input-type=module", "-e", source], {
		stdio: ["ignore", "pipe", "pipe"],
	});
	let stdout = "";
	let stderr = "";
	child.stderr.on("data", (chunk) => (stderr += chunk));
	const done = new Promise((resolve) => {
		child.on("close", (code, signal) =>
			resolve({ code, signal, stdout, stderr }),
		);
	});
	const firstLine = new Promise((resolve, reject) => {
		child.stdout.on("data", (chunk) => {
			stdout += chunk;
			if (stdout.includes("\n")) resolve(stdout.slice(0, stdout.indexOf("\n")));
		});
		child.on("close", () => reject(new Error(`no output: ${stderr}`)));
	});
	firstLine.catch(() => {});
	return { child, done, firstLine };
}
