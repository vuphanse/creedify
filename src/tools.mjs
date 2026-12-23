// What a part needs on the machine: other commands, and its own CLI, which is installed or
// upgraded only after a yes.
import { closeSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { realPath } from "./context.mjs";

export class InstallError extends Error {
	name = "InstallError";
}

const VERSION = /(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?/;
const SHOWN_LINES = 10;

export function missingNeeds(ctx, part, targets) {
	const ticked = targets.filter((id) => part.targets.includes(id));
	const needs = part.needs.filter(
		(need) => !need.target || ticked.includes(need.target),
	);
	// Its entry is added with Claude Code's own command, whether or not the part says so.
	const addsToClaude =
		ticked.includes("claude") &&
		part.mcp.some((entry) => entry.target === "claude");
	if (addsToClaude && !needs.some((need) => need.command === "claude")) {
		needs.push({
			command: "claude",
			hint: "get Claude Code from claude.com/claude-code",
		});
	}
	return needs
		.filter((need) => !ctx.which(need.command))
		.map(({ command, hint }) => ({ command, hint }));
}

// A pre-release is older than the release it leads to.
function isOlder(version, minimum) {
	const [, ...found] = VERSION.exec(version);
	const wanted = minimum.split(".").map(Number);
	const at = wanted.findIndex((number, i) => Number(found[i]) !== number);
	return at === -1 ? Boolean(found[3]) : Number(found[at]) < wanted[at];
}

// Only reads. A CLI that will not say its version is there all the same.
export function checkCli(ctx, cli) {
	if (!ctx.which(cli.command)) {
		return { found: false, version: null, tooOld: false };
	}
	const { code, stdout, stderr } = ctx.run(cli.version);
	const version =
		code === 0 ? (VERSION.exec(`${stdout}\n${stderr}`)?.[0] ?? null) : null;
	const tooOld =
		Boolean(cli.minVersion) &&
		(version === null || isOlder(version, cli.minVersion));
	return { found: true, version, tooOld };
}

function namesNode(file) {
	const start = Buffer.alloc(256);
	const handle = openSync(file, "r");
	let length;
	try {
		length = readSync(handle, start);
	} finally {
		closeSync(handle);
	}
	const [line] = start.toString("utf8", 0, length).split("\n");
	if (!line.startsWith("#!")) return false;
	const words = line.slice(2).trim().split(/\s+/);
	const program =
		basename(words[0]) === "env"
			? words.slice(1).find((word) => !word.startsWith("-"))
			: words[0];
	return ["node", "nodejs"].includes(basename(program ?? ""));
}

const isFile = (path) =>
	statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

const isNodeScript = (file) =>
	isFile(file) && (/\.[cm]?js$/.test(file) || namesNode(file));

// npm makes its cache folder and leaves a log there even when it is only asked where something
// is, which must not happen under home.
function askNpm(ctx, ...args) {
	const cache = join(ctx.tmp(), "npm");
	const own = {
		npm_config_cache: cache,
		npm_config_logs_dir: join(cache, "_logs"),
		npm_config_update_notifier: "false",
	};
	// npm reads these names in any case, so the user's spellings of them have to go.
	const theirs = Object.keys(ctx.env)
		.filter((name) => Object.hasOwn(own, name.toLowerCase()))
		.map((name) => [name, undefined]);
	return ctx.run(["npm", ...args], {
		env: { ...Object.fromEntries(theirs), ...own },
	});
}

// The file that a package installed with npm names for `command`, or null.
function packageEntry(ctx, command, pkg) {
	if (!pkg || !ctx.which("npm")) return null;
	const { code, stdout } = askNpm(ctx, "root", "-g");
	if (code !== 0 || !stdout.trim()) return null;
	const folder = join(stdout.trim(), pkg);
	let bin;
	try {
		({ bin } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")));
	} catch {
		return null;
	}
	const named = typeof bin === "string" ? bin : bin?.[command];
	if (typeof named !== "string") return null;
	const entry = join(folder, named);
	return isFile(entry) ? realPath(entry) : null;
}

// How to start a CLI so that a version manager's shim, which needs the real home, is passed by.
export function nodeEntry(ctx, command, pkg) {
	const found = ctx.which(command);
	const real = found && realPath(found);
	const script =
		real && isNodeScript(real) ? real : packageEntry(ctx, command, pkg);
	return script ? [process.execPath, script] : [command];
}

const lastLines = (text) =>
	text.trim().split("\n").slice(-SHOWN_LINES).join("\n");

// What a command that failed said, for a reason that names it.
export function commandFailure(argv, { code, stdout, stderr, problem }) {
	const said = lastLines(stderr.trim() ? stderr : stdout);
	const how = problem ?? `exit ${code}`;
	return `\`${argv.join(" ")}\` failed (${how})${said ? `:\n${said}` : ""}`;
}

export function runInstall(ctx, argv) {
	const result = ctx.run(argv);
	if (result.code !== 0) throw new InstallError(commandFailure(argv, result));
}

// Where a global install puts commands, when the package manager can tell.
function globalFolder(ctx, [manager]) {
	const asks = {
		npm: () => askNpm(ctx, "prefix", "-g"),
		// Only asked after an install with bun, which has made its folders by then.
		bun: () => ctx.run(["bun", "pm", "bin", "-g"]),
	};
	if (!asks[manager]) return null;
	const { code, stdout } = asks[manager]();
	const folder = stdout.trim();
	if (code !== 0 || !folder) return null;
	return manager === "npm" ? join(folder, "bin") : folder;
}

// Why the part cannot use its CLI although the install succeeded, or null when it can.
export function stillLacking(ctx, cli) {
	const { found, version, tooOld } = checkCli(ctx, cli);
	if (!found) {
		const folder = globalFolder(ctx, cli.install);
		const add = folder ? `; add ${folder} to it` : "";
		return `${cli.command} was installed, but not on your PATH${add}, then run ./install.sh again`;
	}
	if (!tooOld) return null;
	return `${cli.command} is still ${version ?? "of an unknown version"} after the install, and ${cli.minVersion} or later is needed (the one on PATH is ${ctx.tilde(ctx.which(cli.command))})`;
}

const commandLine = (cli) => cli.install.join(" ");

function question(part, cli, { found, version }) {
	const run = commandLine(cli);
	let text = `${cli.command} is not installed, and ${part.label} needs it. Install it with: ${run}?`;
	if (found) {
		const have = version ?? "of an unknown version";
		text = `${cli.command} is ${have}, and ${part.label} needs ${cli.minVersion} or later. Upgrade it with: ${run}?`;
	}
	return {
		id: `cli:-:${cli.command}`,
		type: "cli",
		part: part.id,
		target: null,
		location: cli.command,
		text,
		options: [
			{ id: "no", label: "No: skip what needs it" },
			{ id: "yes", label: `Yes: run ${run}` },
		],
	};
}

function declined(cli, { found, version }) {
	const run = commandLine(cli);
	if (!found) {
		return `it needs ${cli.command}, which is not installed; install it with: ${run}`;
	}
	const have = version ?? "of an unknown version";
	return `it needs ${cli.command} ${cli.minVersion} or later, and yours is ${have}; upgrade it with: ${run}`;
}

async function answer(command, ctx, asked) {
	if (command.installClis) return "yes";
	if (command.yes) return "no";
	return ctx.prompter.choose(asked);
}

// Looks at what each of `parts`, required ones first, needs, and asks about its CLI. Gives the
// parts that cannot be installed, with why, the installs to run once the run is confirmed, every
// part that is left out of the run, and those of them that the user's own answer left out.
export async function checkTools(command, ctx, parts, targets) {
	const refused = new Set();
	const unmet = new Map();
	const installs = [];
	const decisions = new Map();
	const reported = new Set();
	// Parts left out, also those that only follow one that is; the plan says why for these.
	const out = new Set();
	const leaveOut = (part, why) => {
		unmet.set(part.id, why);
		out.add(part.id);
	};

	for (const part of parts) {
		const ticked = targets.filter((id) => part.targets.includes(id));
		if (!ticked.length || part.requires.some((id) => out.has(id))) {
			// Chosen again, it would pull in the CLI that was declined.
			if (part.requires.some((id) => refused.has(id))) refused.add(part.id);
			out.add(part.id);
			continue;
		}
		const missing = missingNeeds(ctx, part, targets);
		if (missing.length) {
			const each = missing.map(
				(need) => `${need.command}, which is missing (${need.hint})`,
			);
			leaveOut(part, `it needs ${each.join(" and ")}`);
			continue;
		}
		const { cli } = part;
		if (!cli) continue;
		const state = checkCli(ctx, cli);
		const { found, version, tooOld } = state;
		if (found && !reported.has(cli.command)) {
			reported.add(cli.command);
			const shown = version ?? "of an unknown version";
			ctx.out(
				tooOld
					? `Warning: ${cli.command} ${shown} is installed, older than the ${cli.minVersion} that is needed.`
					: `${cli.command} ${shown} is installed.`,
			);
		}
		if (found && !tooOld) continue;
		const [manager] = cli.install;
		if (!ctx.which(manager)) {
			leaveOut(
				part,
				`${declined(cli, state)} (${manager}, which that needs, is missing)`,
			);
			continue;
		}
		if (!decisions.has(cli.command)) {
			const asked = question(part, cli, state);
			decisions.set(cli.command, await answer(command, ctx, asked));
		}
		if (decisions.get(cli.command) !== "yes") {
			if (!command.yes && !command.installClis) refused.add(part.id);
			leaveOut(part, declined(cli, state));
			continue;
		}
		const planned = installs.find((other) => other.command === cli.command);
		if (planned) planned.parts.push(part.id);
		else {
			installs.push({
				command: cli.command,
				argv: cli.install,
				upgradeFrom: found ? (version ?? "an unknown version") : null,
				parts: [part.id],
			});
		}
	}
	return { unmet, installs, out, refused };
}
