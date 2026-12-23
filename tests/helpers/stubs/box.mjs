import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const STAND_INS = [
	"claude",
	"npm",
	"bun",
	"whisper",
	"ai-cortex",
	"shakespii",
];
export const RELEASES = {
	whisper: "0.24.0",
	"ai-cortex": "0.20.0",
	shakespii: "0.3.2",
};

export function boxPaths(root) {
	return {
		home: join(root, "h"),
		bin: join(root, "b"),
		calls: join(root, "calls.jsonl"),
		settings: join(root, "settings.json"),
		violation: join(root, "violation"),
		npmRoot: join(root, "g", "lib", "node_modules"),
	};
}

// Where the claude stand-in puts the record it saw, outside the home under test.
export const stateCopy = (root, call) =>
	join(root, `claude-state-${call}.json`);

export function readSettings(root) {
	return JSON.parse(readFileSync(boxPaths(root).settings, "utf8"));
}

export function changeSettings(root, change) {
	const settings = readSettings(root);
	change(settings);
	writeFileSync(boxPaths(root).settings, JSON.stringify(settings));
}

export const versionOf = (root, cmd) => {
	const { installed, releases } = readSettings(root);
	return installed[cmd] ?? releases[cmd];
};

// A real file, not a link, so a caller that resolves it and runs it with node still finds its sandbox.
export function addCommand(root, cmd) {
	const file = join(boxPaths(root).bin, cmd);
	const module = pathToFileURL(join(import.meta.dirname, "run.mjs")).href;
	const call = `run(${JSON.stringify(cmd)}, ${JSON.stringify(root)})`;
	writeFileSync(
		file,
		`#!/usr/bin/env node\nimport(${JSON.stringify(module)}).then(({ run }) => ${call});\n`,
	);
	chmodSync(file, 0o755);
}

export function fail(message, code = 1) {
	process.stderr.write(`${message}\n`);
	process.exitCode = code;
}

export function unsupported(cmd, args) {
	fail(`stand-in ${cmd}: unsupported arguments: ${args.join(" ")}`);
}

// For the commands a stand-in answers only with its version.
export function versionOnly(cmd, args, root, format = (version) => version) {
	if (args.join(" ") !== "--version") return unsupported(cmd, args);
	process.stdout.write(`${format(versionOf(root, cmd))}\n`);
}

export function installStandIn(cmd, args, root, packages) {
	const command = packages[args.at(-1)];
	if (!command) return unsupported(cmd, args);
	changeSettings(root, (settings) => delete settings.installed[command]);
	addCommand(root, command);
}
