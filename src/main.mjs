// An old Node must be able to parse this file to say what is wrong: no newer syntax and no static import of the rest.
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const NODE_MAJOR = 22;

export function nodeProblem(version) {
	if (parseInt(version, 10) >= NODE_MAJOR) return null;
	return `creedify needs Node ${NODE_MAJOR} or newer, and this is Node ${version}. Get a newer one from https://nodejs.org`;
}

async function install(argv) {
	const [{ main }, { createContext }, { createTerminalPrompter }] =
		await Promise.all([
			import("./cli.mjs"),
			import("./context.mjs"),
			import("./prompt.mjs"),
		]);
	const isTTY = Boolean(process.stdin.isTTY && process.stdout.isTTY);
	const ctx = createContext({
		home: process.env.HOME || homedir(),
		env: process.env,
		repoRoot: fileURLToPath(new URL("..", import.meta.url)),
		isTTY,
		prompter: isTTY
			? createTerminalPrompter(process.stdin, process.stdout)
			: null,
	});
	return main(argv, ctx);
}

function start() {
	const problem = nodeProblem(process.versions.node);
	if (problem) {
		console.error(problem);
		process.exitCode = 1;
		return;
	}
	install(process.argv.slice(2))
		.then((code) => {
			process.exitCode = code;
		})
		.catch((error) => {
			console.error(error);
			process.exitCode = 1;
		});
}

if (
	process.argv[1] &&
	realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	start();
}
