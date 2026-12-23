import {
	chmodSync,
	linkSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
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

// The stand-ins are the same bytes in every sandbox, each linked from one file, because macOS
// checks a script it has not seen before on its first start, which takes a quarter of a second.
// What they act for therefore comes from the path they were started by.
const module = pathToFileURL(join(import.meta.dirname, "run.mjs")).href;
const NODE_STUB = `#!/usr/bin/env node
const { basename, dirname } = require("node:path");
const [, file] = process.argv;
import(${JSON.stringify(module)}).then(({ run }) => run(basename(file), dirname(dirname(file))));
`;

const quoted = (value) => `'${value.replaceAll("'", `'\\''`)}'`;

// Git alone is a shell script: a test starts it many times over, and Node is slow to start.
const gitStub = (realGit) => `#!/bin/sh
{ printf 'git\\037%s' "$HOME"
for arg in "$@"; do printf '\\037%s' "$arg"; done
printf '\\036'; } >> "\${0%/*}/../calls.jsonl"
exec ${quoted(realGit)} "$@"
`;

export function makeStubs(dir, realGit) {
	const write = (name, text) => {
		const file = join(dir, name);
		writeFileSync(file, text);
		chmodSync(file, 0o755);
		return file;
	};
	return {
		node: write("node-stub", NODE_STUB),
		git: write("git-stub", gitStub(realGit)),
	};
}

// A real file, not a link, so a caller that resolves it and runs it with node still finds its
// sandbox. `source` is any node stand-in: a shared one, or one already in the sandbox.
export function addCommand(root, cmd, source) {
	const file = join(boxPaths(root).bin, cmd);
	rmSync(file, { force: true });
	linkSync(source, file);
}

// One record per call, each closed by a record separator, which a shell can write too.
export const callRecord = (call) => `${JSON.stringify(call)}\x1e`;

export function readCalls(root) {
	return readFileSync(boxPaths(root).calls, "utf8")
		.split("\x1e")
		.filter(Boolean)
		.map((record) => {
			if (record.startsWith("{")) return JSON.parse(record);
			const [cmd, home, ...args] = record.split("\x1f");
			return { cmd, args, home };
		});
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
	const { installFailure, unreachable = [] } = readSettings(root);
	if (installFailure) return fail(installFailure);
	changeSettings(root, (settings) => delete settings.installed[command]);
	if (unreachable.includes(command)) return;
	addCommand(root, command, join(boxPaths(root).bin, cmd));
}

// Where a global install puts its commands, as the package managers tell it.
export const globalPrefix = (root) => join(root, "g");
