// Homes with the real or the fixture parts installed, built once for a test file and copied for
// each test that removes something.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseJson } from "../../src/json-settings.mjs";
import { SETTINGS, STATE } from "./install.mjs";
import { CREDENTIALS, livedInHome, realSandbox } from "./lived-in.mjs";
import { sandbox } from "./sandbox.mjs";

// Answers every conflict with creedify's side.
export const OURS_EVERYWHERE = new Proxy(
	{},
	{
		get(_, id) {
			if (typeof id !== "string" || !id.includes(":")) return undefined;
			return id.startsWith("skill:") ? "replace" : "ours";
		},
	},
);

// What the user can have set before creedify, each in a way that only its own text brings back.
export function conflictingValues(s) {
	const settings = s.json(SETTINGS);
	settings.effortLevel = "low";
	settings.env.CLAUDE_CODE_SUBAGENT_MODEL = "haiku";
	settings.autoMemoryEnabled = true;
	s.write(SETTINGS, `${JSON.stringify(settings, null, 2)}\n`);
	const config = s
		.read(".codex/config.toml")
		.replace(
			"# my own settings\n",
			"# my own settings\nmodel = 'my-model' # mine\n",
		)
		.replace("[features]\n", "[features]\njs_repl = true\n");
	// No final newline, which what is added and taken out below must not give it.
	s.write(
		".codex/config.toml",
		`${config}\n[mcp_servers.ai-cortex]\ncommand = 'old-cortex' # pinned`,
	);
	const claude = s.json(".claude.json");
	claude.mcpServers["ai-cortex"] = { command: "old-cortex", args: [] };
	s.write(".claude.json", `${JSON.stringify(claude, null, 2)}\n`);
	return s;
}

const copyOf = (from, to) =>
	cpSync(from, to, {
		recursive: true,
		verbatimSymlinks: true,
		filter: (path) => !CREDENTIALS.some((rel) => path.endsWith(rel)),
	});

// Returns a maker of sandboxes whose home is a copy of the one `build` left, with `before` as
// what that call returned.
export function sharedHome(makeSandbox, build) {
	let template;
	async function makeTemplate() {
		const s = makeSandbox();
		const before = await build(s);
		const home = mkdtempSync(join(tmpdir(), "k-"));
		copyOf(s.home, home);
		return {
			home,
			before,
			credentials: CREDENTIALS.filter((r) => s.exists(r)),
		};
	}
	return async () => {
		template ??= makeTemplate();
		const { home, before, credentials } = await template;
		const s = makeSandbox();
		copyOf(home, s.home);
		// A file that nobody may read cannot be copied.
		for (const rel of credentials) {
			writeFileSync(s.path(rel), "{}", { mode: 0o000 });
		}
		s.clearCalls();
		return { s, before };
	};
}

export async function runOk(s, argv, answers) {
	const run = await s.run(argv, answers);
	assert.equal(run.code, 0, run.out);
	return run;
}

// Every part, into a used home in which the user had values of their own.
export const fullHome = sharedHome(
	() => realSandbox(),
	async (s) => {
		conflictingValues(livedInHome(s));
		const before = s.contents();
		await runOk(s, [], OURS_EVERYWHERE);
		return before;
	},
);

export const fixtureHome = (parts, options = {}, prepare = () => {}) =>
	sharedHome(
		() => sandbox(options),
		async (s) => {
			await prepare(s);
			const before = s.contents();
			await runOk(
				s,
				["--parts", parts, "--targets", options.ticked ?? "claude,codex"],
				OURS_EVERYWHERE,
			);
			return before;
		},
	);

export const state = (s) => s.json(STATE);

export function editState(s, change) {
	const record = state(s);
	change(record);
	s.write(STATE, JSON.stringify(record));
}

export function editJson(s, file, change) {
	const { data } = parseJson(s.read(file));
	change(data);
	s.write(file, `${JSON.stringify(data, null, 2)}\n`);
}

const groupsOf = (settings) => Object.values(settings.hooks ?? {}).flat();
const hooksOf = (settings) =>
	groupsOf(settings).flatMap((group) => group.hooks);

export const hookCommands = (s) =>
	hooksOf(s.json(SETTINGS)).map((hook) => hook.command);

export const findHookBy = (s, command) =>
	hooksOf(s.json(SETTINGS)).find((hook) => hook.command === command);

export function editHook(s, command, change) {
	editJson(s, SETTINGS, (settings) =>
		change(hooksOf(settings).find((hook) => hook.command === command)),
	);
}

export const isCortex = (command) => command.includes("ai-cortex");
