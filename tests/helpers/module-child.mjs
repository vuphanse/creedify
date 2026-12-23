import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { repoFilePath } from "./test-paths.mjs";

export const moduleUrl = (file) => pathToFileURL(repoFilePath(file)).href;

// Waits for a file that another process makes once it is ready.
export async function appears(path) {
	for (let tries = 0; !existsSync(path); tries++) {
		if (tries > 1000) throw new Error(`never appeared: ${path}`);
		await sleep(10);
	}
}

// Runs module source in its own process, for what ends a process or depends on its signals.
// With `detached` it leads its own process group, which can then be signalled whole.
export function startModule(source, { detached = false } = {}) {
	const child = spawn(process.execPath, ["--input-type=module", "-e", source], {
		stdio: ["ignore", "pipe", "pipe"],
		detached,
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
