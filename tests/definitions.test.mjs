import assert from "node:assert/strict";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative } from "node:path";
import { test } from "node:test";
import {
	DefinitionError,
	loadParts,
	PUBLIC_FIELDS,
} from "../src/definitions.mjs";
import { BEGIN } from "../src/preferences/block.mjs";
import { isProtectedPath } from "../src/protected.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { repoFilePath } from "./helpers/test-paths.mjs";

const box = sandbox();
const ALL = ["claude", "codex", "antigravity"];
const SETTINGS = "~/.claude/settings.json";

const tempDir = () => mkdtempSync(join(tmpdir(), "d-"));

function writeFile(file, text) {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
}

const definition = (id, fields) => ({
	id,
	label: id,
	description: id,
	...fields,
});

// Writes one folder per part, named after its key.
function folderOf(parts, order) {
	const dir = tempDir();
	for (const [name, part] of Object.entries(parts)) {
		const text = typeof part === "string" ? part : JSON.stringify(part);
		writeFile(join(dir, name, "part.json"), text);
	}
	if (order) writeFile(join(dir, "order.json"), JSON.stringify(order));
	return dir;
}

function loadFolder(partsDir, extraDirs = []) {
	return loadParts(box.context({ partsDir }), extraDirs);
}

function loadMany(...parts) {
	const byId = Object.fromEntries(parts.map((part) => [part.id, part]));
	return loadFolder(folderOf(byId, Object.keys(byId)));
}

const load = (fields) => loadMany(definition("p", fields))[0];

function refused(run, field, problem) {
	assert.throws(run, (error) => {
		assert.ok(error instanceof DefinitionError, error.stack);
		assert.ok(isAbsolute(error.file), error.message);
		assert.ok(error.message.startsWith(`${error.file}: `), error.message);
		if (field !== undefined) assert.equal(error.field, field, error.message);
		if (problem) assert.match(error.message, problem);
		return true;
	});
}

const setting = (more) => ({
	target: "claude",
	file: SETTINGS,
	path: ["x"],
	value: 1,
	...more,
});
const list = (more) => ({
	target: "claude",
	file: SETTINGS,
	path: ["permissions", "ask"],
	add: ["a"],
	...more,
});
const hook = (more, command = "c") => ({
	event: "PreToolUse",
	hook: { type: "command", command },
	...more,
});
const mcp = (more) => ({
	target: "claude",
	name: "m",
	entry: { command: "c" },
	...more,
});
const cli = (more) => ({
	command: "c",
	package: "p",
	version: ["c", "--version"],
	install: ["i"],
	uninstall: ["u"],
	...more,
});

test("a definition with every field loads", () => {
	const partsDir = repoFilePath("tests/fixtures/parts");
	const raw = JSON.parse(
		readFileSync(join(partsDir, "full", "part.json"), "utf8"),
	);
	const [base, full] = loadFolder(partsDir);
	const expected = {
		...raw,
		skills: [{ ...raw.skills[0], targets: ["claude", "codex"] }, raw.skills[1]],
		dir: join(partsDir, "full"),
		source: "creedify",
	};
	assert.deepEqual(full, expected);
	assert.deepEqual(
		Object.keys(raw).sort(),
		[...PUBLIC_FIELDS, "rendersRules"].sort(),
	);
	assert.ok(!PUBLIC_FIELDS.includes("rendersRules"));
	assert.deepEqual(base, {
		id: "base",
		label: "Base",
		description: "The part the full one requires.",
		recommended: false,
		targets: ALL,
		requires: [],
		needs: [],
		cli: null,
		skills: [],
		skillCommand: null,
		settings: [],
		lists: [],
		hooks: [],
		mcp: [],
		rules: [],
		rendersRules: false,
		notes: [],
		dir: join(partsDir, "base"),
		source: "creedify",
	});
});

test("paths expand ~ and must stay under home", () => {
	const fileOf = (file) => load({ settings: [setting({ file })] }).settings[0];
	assert.equal(fileOf("~/x.json").file, "~/x.json");
	assert.equal(fileOf("~/a/./b/../x.toml").file, "~/a/x.toml");
	const outside = ["/etc/x.json", "~/../x.json", "~/a/../../x.json"];
	for (const file of [
		...outside,
		join(box.home, "x.json"),
		"x.json",
		"~",
		"~other/x.json",
	]) {
		refused(() => fileOf(file), "settings[0].file");
		refused(() => load({ lists: [list({ file })] }), "lists[0].file");
	}
	refused(() => fileOf("~/x.yaml"), "settings[0].file");
	refused(() => load({ lists: [list({ file: "~/x.toml" })] }), "lists[0].file");

	const extra = folderOf({ e: definition("e") });
	const none = folderOf({}, []);
	const ctx = box.context({ partsDir: none });
	writeFile(
		join(ctx.home, "mine", "e", "part.json"),
		JSON.stringify(definition("e")),
	);
	for (const [given, dir] of [
		["~/mine", join(ctx.home, "mine", "e")],
		[relative(process.cwd(), extra), join(extra, "e")],
	]) {
		assert.equal(loadParts(ctx, [given])[0].dir, dir);
	}
});

test("protected files are refused", () => {
	for (const file of [
		"~/.claude.json",
		"~/.Claude.json",
		"~/a/../.claude.json",
		"~/.codex/auth.json",
		"~/.claude/.credentials.json",
		"~/elsewhere/AUTH.json",
		"~/.claude/.credential\u017f.json",
		"~/.gemini/oauth_creds.json",
		"~/.gemini/mcp-oauth-tokens.json",
		"~/.gemini/a2a-oauth-tokens.json",
		"~/.gemini/A2A-OAuth-Tokens.json",
		"~/.gemini/gemini-credentials.json",
		"~/.codex/secrets/gateway_oauth.json",
		"~/.codex/saved-credential.json",
		"~/.codex/my-oauth-cache.json",
		"~/.codex/client_\u017fecret.json",
		"~/.codex/Token-cache.json",
		"~/.codex/Secrets/gateway.json",
		"~/.codex/secret\u017f/a/gateway.json",
		"~/.env",
		"~/work/.env.local",
		"~/work/.ENV.Production",
		"~/work/.env.json",
		"~/certs/server.pem",
		"~/certs/Server.KEY",
		"~/certs/client.p12",
		"~/certs/client.pfx",
		"~/.ssh/id_rsa",
		"~/.ssh/ID_DSA",
		"~/.ssh/id_ecdsa",
		"~/.ssh/id_ed25519",
		"~/.npmrc",
		"~/.netrc",
		"~/.pgpa\u017fs",
	]) {
		refused(
			() => load({ settings: [setting({ file })] }),
			"settings[0].file",
			/never/,
		);
		refused(() => load({ lists: [list({ file })] }), "lists[0].file", /never/);
	}
});

test("the agents' settings files are not taken for protected ones", () => {
	for (const file of [
		"~/.claude/settings.json",
		"~/.codex/config.toml",
		"~/.gemini/config/hooks.json",
		"~/.gemini/config/mcp_config.json",
		"~/.gemini/settings.json",
	]) {
		const part = load({ settings: [setting({ file })] });
		assert.equal(part.settings[0].file, file);
	}
});

test("the protected path check answers for absolute paths", () => {
	const real = realpathSync(tempDir());
	const link = join(tempDir(), "home");
	symlinkSync(real, link);
	const ctx = box.context({ home: link });
	for (const home of [link, real]) {
		assert.ok(isProtectedPath(ctx, join(home, ".claude.json")), home);
		assert.ok(!isProtectedPath(ctx, join(home, "work", ".claude.json")), home);
		assert.ok(!isProtectedPath(ctx, join(home, ".claude", "settings.json")));
		assert.ok(isProtectedPath(ctx, join(home, "Secrets", "a.json")), home);
	}
	for (const path of [
		"/elsewhere/Oauth_Creds.json",
		"/elsewhere/my-oauth-cache.json",
		"/elsewhere/Secrets/a.json",
	]) {
		assert.ok(isProtectedPath(ctx, path), path);
	}
	for (const name of [
		"settings.json",
		".env.example",
		".env.sample",
		".Env.Template",
		".environment",
		"monkey",
		"id_rsa.pub",
		"npmrc.md",
	]) {
		assert.ok(!isProtectedPath(ctx, `/elsewhere/${name}`), name);
	}

	const nested = box.context({ home: join(real, "secrets", "me") });
	const inNested = (name) => join(nested.home, ".codex", name);
	assert.ok(!isProtectedPath(nested, inNested("config.toml")));
	assert.ok(isProtectedPath(nested, inNested("auth.json")));
});

test("a definition that sets the forbidden key is refused", () => {
	const key = ["skipDangerousMode", "PermissionPrompt"].join("");
	for (const d of [
		{ path: [key], value: true },
		{ path: ["x"], value: { [key]: true } },
	])
		assert.throws(
			() =>
				load({
					settings: [
						{ target: "claude", file: "~/.claude/settings.json", ...d },
					],
				}),
			DefinitionError,
		);
	for (const fields of [
		{ settings: [setting({ path: [key.toUpperCase()] })] },
		{ settings: [setting({ value: [{ a: [{ [key]: 1 }] }] })] },
		{ settings: [setting({ value: `{"${key}":true}` })] },
		{ lists: [list({ add: [{ [key]: true }] })] },
		{ hooks: [hook({}, `set ${key} true`)] },
		{ mcp: [mcp({ entry: { command: "c", env: { [key]: "1" } } })] },
		{ cli: cli({ install: ["sh", "-c", `echo ${key}`] }) },
		{ [key]: true },
	]) {
		assert.throws(
			() => load(fields),
			(error) => {
				assert.ok(error instanceof DefinitionError);
				assert.match(error.message, /part\.json: .*never writes/);
				assert.ok(!error.message.toLowerCase().includes(key.toLowerCase()));
				return true;
			},
		);
	}
});

test("two parts declaring the same key, hook, list entry or MCP name are refused", () => {
	const two = (a, b) => () => loadMany(definition("a", a), definition("b", b));
	const keys = (a, b) =>
		two({ settings: [setting(a)] }, { settings: [setting(b)] });
	const clash = /already declared in .*\/a\/part\.json, /;

	refused(keys({}, { value: 2 }), "settings[0]", clash);
	refused(
		keys({}, { file: "~/.claude/./settings.json" }),
		"settings[0]",
		clash,
	);
	refused(keys({ path: ["x", "y"] }, {}), "settings[0]", clash);
	refused(keys({}, { path: ["x", "y"] }), "settings[0]", clash);
	assert.doesNotThrow(keys({}, { path: ["y"] }));
	refused(keys({}, { target: "codex" }), "settings[0]", clash);
	refused(keys({}, { file: "~/.claude/Settings.json" }), "settings[0]", clash);
	assert.doesNotThrow(keys({}, { file: "~/other.json" }));

	const lists = (a, b) => two({ lists: [list(a)] }, { lists: [list(b)] });
	refused(lists({}, { add: ["b", "a"] }), "lists[0].add[1]", clash);
	refused(
		lists({ add: [{ a: 1, b: 2 }] }, { add: [{ b: 2, a: 1 }] }),
		"lists[0].add[0]",
		clash,
	);
	refused(lists({}, { path: ["permissions"] }), "lists[0].add[0]", clash);
	refused(lists({}, { target: "codex" }), "lists[0].add[0]", clash);
	refused(
		lists({}, { file: "~/.claude/Settings.json" }),
		"lists[0].add[0]",
		clash,
	);
	assert.doesNotThrow(lists({}, { add: ["b"] }));
	assert.doesNotThrow(lists({}, { path: ["permissions", "deny"] }));
	refused(
		two(
			{ settings: [setting({ path: ["permissions"] })] },
			{ lists: [list()] },
		),
		"lists[0].add[0]",
		clash,
	);
	refused(
		two({ hooks: [hook()] }, { settings: [setting({ path: ["hooks"] })] }),
		"settings[0]",
		/already declared in .*\/a\/part\.json, hooks\[0\]/,
	);

	const hooks = (a, b) => two({ hooks: [hook(...a)] }, { hooks: [hook(...b)] });
	for (const [a, b] of [
		[undefined, ""],
		["*", undefined],
		["", "*"],
		["Edit", "Edit"],
	]) {
		const other = { type: "command", command: "c", timeout: 9 };
		refused(
			hooks([{ matcher: a }], [{ matcher: b, hook: other }]),
			"hooks[0]",
			clash,
		);
	}
	assert.doesNotThrow(hooks([{ matcher: "Edit" }], [{ matcher: "Write" }]));
	assert.doesNotThrow(hooks([{}], [{ event: "SessionEnd" }]));
	assert.doesNotThrow(hooks([{}], [{}, "d"]));

	const entries = (a, b) => two({ mcp: [mcp(a)] }, { mcp: [mcp(b)] });
	refused(entries({}, { entry: { command: "d" } }), "mcp[0]", clash);
	assert.doesNotThrow(entries({}, { target: "codex" }));
	assert.doesNotThrow(entries({}, { name: "n" }));

	for (const [target, file, servers] of [
		["codex", "~/.codex/config.toml", "mcp_servers"],
		["antigravity", "~/.gemini/config/mcp_config.json", "mcpServers"],
	]) {
		const server = { mcp: [mcp({ target })] };
		const under = (...path) => ({
			settings: [setting({ target, file, path })],
		});
		for (const path of [
			[servers],
			[servers, "m"],
			[servers, "m", "command"],
			[servers, "m", "not_in_the_entry"],
			[servers, "m", "env", "A"],
			[servers, "m", "tools", "a", "approval_mode"],
		]) {
			refused(two(server, under(...path)), "settings[0]", clash);
			refused(two(under(...path), server), "mcp[0]", clash);
		}
		refused(
			() => load({ ...server, ...under(servers, "m", "command") }),
			"mcp[0]",
			/already declared in .*\/p\/part\.json, settings\[0\]/,
		);
		assert.doesNotThrow(two(server, under(servers, "n", "command")));
		assert.doesNotThrow(two(server, under("m", "command")));
		assert.doesNotThrow(two({ mcp: [mcp()] }, under(servers, "m", "command")));
	}
	refused(
		two(
			{ mcp: [mcp({ target: "antigravity" })] },
			{
				lists: [
					list({
						file: "~/.gemini/config/mcp_config.json",
						path: ["mcpServers", "m", "args"],
					}),
				],
			},
		),
		"lists[0].add[0]",
		clash,
	);

	const skill = { skills: [{ from: "corpus", name: "s" }] };
	assert.doesNotThrow(two(skill, skill));

	refused(
		() => load({ mcp: [mcp(), mcp()] }),
		"mcp[1]",
		/already declared in .*\/p\/part\.json, mcp\[0\]/,
	);
	refused(
		() => load({ skills: [...skill.skills, ...skill.skills] }),
		"skills[1].name",
	);
});

test("unknown fields, unknown targets, unknown requires and duplicate ids are refused", () => {
	const http = { type: "http", url: "https://example.com" };
	for (const [fields, field] of [
		[{ extra: 1 }, ""],
		[{ dir: "/x" }, ""],
		[{ needs: [{ command: "c", hint: "h", os: "x" }] }, "needs[0]"],
		[{ cli: cli({ upgrade: ["u"] }) }, "cli"],
		[{ skills: [{ from: "corpus", name: "s", as: "t" }] }, "skills[0]"],
		[{ skillCommand: { run: ["{target}"], cwd: "." } }, "skillCommand"],
		[{ settings: [setting({ mode: "x" })] }, "settings[0]"],
		[{ lists: [list({ value: 1 })] }, "lists[0]"],
		[{ hooks: [hook({ target: "claude" })] }, "hooks[0]"],
		[
			{ hooks: [hook({ hook: { type: "command", command: "c", x: 1 } })] },
			"hooks[0].hook",
		],
		[{ mcp: [mcp({ scope: "user" })] }, "mcp[0]"],
		[{ mcp: [mcp({ entry: { command: "c", url: "u" } })] }, "mcp[0].entry"],
		[{ mcp: [mcp({ entry: { ...http, headers: {} } })] }, "mcp[0].entry"],
		[{ rules: [{ id: "r", category: "c", rule: "r", x: 1 }] }, "rules[0]"],
		[{ notes: [{ text: "t", level: 1 }] }, "notes[0]"],
	]) {
		refused(() => load(fields), field, /unknown field, number \d of \d/);
	}
	for (const [fields, field] of [
		[{ targets: ["claude", "cursor"] }, "targets[1]"],
		[{ needs: [{ command: "c", hint: "h", target: "x" }] }, "needs[0].target"],
		[
			{ skills: [{ from: "corpus", name: "s", targets: ["x"] }] },
			"skills[0].targets[0]",
		],
		[
			{ skillCommand: { run: ["{target}"], targetNames: { x: "y" } } },
			"skillCommand.targetNames[0]",
		],
		[{ settings: [setting({ target: "x" })] }, "settings[0].target"],
		[{ mcp: [mcp({ target: "x" })] }, "mcp[0].target"],
		[{ notes: [{ text: "t", target: "x" }] }, "notes[0].target"],
		[{ requires: ["nope"] }, "requires[0]"],
	]) {
		refused(() => load(fields), field);
	}

	const targets = ["codex"];
	for (const [fields, field] of [
		[{ settings: [setting()] }, "settings[0].target"],
		[{ lists: [list()] }, "lists[0].target"],
		[{ mcp: [mcp()] }, "mcp[0].target"],
		[{ hooks: [hook()] }, "hooks"],
		[{ notes: [{ text: "t", target: "claude" }] }, "notes[0].target"],
	]) {
		refused(() => load({ targets, ...fields }), field, /does not apply to/);
	}

	const same = definition("a");
	const builtIn = folderOf({ a: same }, ["a"]);
	refused(
		() => loadFolder(builtIn, [folderOf({ b: same })]),
		"id",
		/already used by .*\/a\/part\.json$/,
	);
});

test("a value of the wrong shape is refused and its field named", () => {
	const rule = { id: "r", category: "c", rule: "r" };
	for (const [fields, field] of [
		[{ id: "A b" }, "id"],
		[{ id: undefined }, "id"],
		[{ label: "" }, "label"],
		[{ description: 1 }, "description"],
		[{ recommended: "yes" }, "recommended"],
		[{ targets: "claude" }, "targets"],
		[{ targets: [] }, "targets"],
		[{ requires: "base" }, "requires"],
		[{ needs: [null] }, "needs[0]"],
		[{ needs: [{ command: "c" }] }, "needs[0].hint"],
		[{ cli: [] }, "cli"],
		[{ cli: cli({ version: [] }) }, "cli.version"],
		[{ cli: cli({ install: ["a", ""] }) }, "cli.install[1]"],
		[{ cli: cli({ uninstall: ["a\0"] }) }, "cli.uninstall[0]"],
		[{ cli: cli({ uninstall: undefined }) }, "cli.uninstall"],
		[{ cli: cli({ minVersion: "1.x" }) }, "cli.minVersion"],
		[{ skills: [{ from: "web", name: "s" }] }, "skills[0].from"],
		...["a/b", ".", "..", ".hidden", ""].map((name) => [
			{ skills: [{ from: "corpus", name }] },
			"skills[0].name",
		]),
		[{ skills: [{ from: "part", name: "absent" }] }, "skills[0].name"],
		[{ skillCommand: { run: ["tool"] } }, "skillCommand.run"],
		[
			{ skillCommand: { run: ["{target}"], targetNames: { codex: "" } } },
			"skillCommand.targetNames[0]",
		],
		[{ settings: {} }, "settings"],
		[{ settings: [setting({ path: [] })] }, "settings[0].path"],
		[{ settings: [setting({ path: [1] })] }, "settings[0].path[0]"],
		[{ settings: [setting({ value: undefined })] }, "settings[0].value"],
		[
			{ settings: [setting({ file: "~/c.toml", value: [{ a: null }] })] },
			"settings[0].value",
		],
		[{ lists: [list({ add: "a" })] }, "lists[0].add"],
		[{ lists: [list({ add: [] })] }, "lists[0].add"],
		[{ hooks: [hook({ event: "" })] }, "hooks[0].event"],
		[{ hooks: [hook({ matcher: 1 })] }, "hooks[0].matcher"],
		[{ hooks: [hook({ hook: "c" })] }, "hooks[0].hook"],
		[{ hooks: [hook({ hook: { command: "c" } })] }, "hooks[0].hook.type"],
		[{ hooks: [hook({ hook: { type: "command" } })] }, "hooks[0].hook.command"],
		[
			{
				hooks: [
					hook({ hook: { type: "command", command: "c", timeout: "1" } }),
				],
			},
			"hooks[0].hook.timeout",
		],
		[{ mcp: [mcp({ name: "a b" })] }, "mcp[0].name"],
		[{ mcp: [mcp({ name: "-s" })] }, "mcp[0].name"],
		[{ mcp: [mcp({ entry: {} })] }, "mcp[0].entry.command"],
		[
			{ mcp: [mcp({ entry: { command: "c", args: [1] } })] },
			"mcp[0].entry.args[0]",
		],
		[
			{ mcp: [mcp({ entry: { command: "c", env: { A: 1 } } })] },
			"mcp[0].entry.env[0]",
		],
		[{ mcp: [mcp({ entry: { type: "sse", url: "u" } })] }, "mcp[0].entry.type"],
		[
			{ mcp: [mcp({ entry: { type: "http", url: "ftp://x" } })] },
			"mcp[0].entry.url",
		],
		[{ rules: [{ ...rule, category: undefined }] }, "rules[0].category"],
		[{ rules: [{ ...rule, appliesWhen: "x" }] }, "rules[0].appliesWhen"],
		[{ rules: [{ ...rule, rule: `a ${BEGIN}` }] }, "rules[0].rule"],
		[{ notes: [{}] }, "notes[0].text"],
	]) {
		refused(() => load(fields), field);
	}
});

test("rules get the profile defaults and argument lists may be empty", () => {
	const part = load({
		rules: [{ id: "r", category: "c", rule: "r" }],
		mcp: [mcp({ entry: { command: "c", args: [] } })],
		skillCommand: { run: ["tool", "--to={target}"] },
	});
	assert.deepEqual(part.rules, [
		{ id: "r", category: "c", rule: "r", scope: "global", appliesWhen: [] },
	]);
	assert.deepEqual(part.mcp[0].entry, { command: "c", args: [] });
	assert.deepEqual(part.skillCommand.targetNames, {});
});

test("parts load in the listed order, then extra ones by folder name", () => {
	const partsDir = folderOf(
		{ a: definition("a"), b: definition("b"), unlisted: definition("u") },
		["b", "a"],
	);
	const extra = folderOf({
		2: definition("two", { requires: ["a", "one"] }),
		1: definition("one"),
	});
	writeFile(join(extra, "README.md"), "not a part");
	mkdirSync(join(extra, "empty"));
	const parts = loadFolder(partsDir, [extra]);
	assert.deepEqual(
		parts.map((part) => [part.id, part.source]),
		[
			["b", "creedify"],
			["a", "creedify"],
			["one", "extra"],
			["two", "extra"],
		],
	);
	refused(
		() =>
			loadFolder(partsDir, [
				folderOf({ x: definition("x", { rendersRules: false }) }),
			]),
		"rendersRules",
	);
});

test("a folder or file that cannot be read as parts is refused", () => {
	const part = definition("a");
	const good = folderOf({ a: part }, ["a"]);
	refused(() => loadFolder(folderOf({ a: part })), undefined, /order\.json/);
	refused(() => loadFolder(folderOf({ a: part }, ["a", "gone"])), "[1]");
	refused(() => loadFolder(folderOf({ a: part }, ["a", "a"])), "[1]");
	refused(() => loadFolder(folderOf({ a: part }, ["../a"])), "[0]");
	refused(() => loadFolder(folderOf({ a: part }, { a: 1 })), "");
	refused(() => loadFolder(good, [join(good, "gone")]), "", /does not exist/);
	refused(() => loadFolder(good, [tempDir()]), "", /holds no part/);
	refused(
		() => loadFolder(folderOf({ a: "{ nope" }, ["a"])),
		"",
		/not valid JSON/,
	);
	const flat = folderOf(
		{ a: { ...part, skills: [{ from: "part", name: "s" }] } },
		["a"],
	);
	writeFile(join(flat, "a", "skills", "s"), "a file, not a folder");
	refused(() => loadFolder(flat), "skills[0].name");
	for (const text of ["{ nope", "[]", "null"]) {
		const dir = folderOf({ a: text }, ["a"]);
		refused(() => loadFolder(dir), "");
		assert.throws(() => loadFolder(dir), {
			message: new RegExp(`^${join(dir, "a", "part.json")}: `),
		});
	}
});

test("what is wrong with a definition is said by its place, and nothing in it is quoted", () => {
	const mark = "mark-in-the-file";
	const key = ["skipDangerousMode", "PermissionPrompt"].join("");
	const silent = (run, field, problem) => {
		refused(run, field, problem);
		assert.throws(run, (error) => !error.message.includes(mark));
	};
	for (const [text, place] of [
		[mark, "line 1, column 1"],
		[`{"id": "${mark}",}`, "line 1, column 27"],
		[`{\n\t"id": ${mark}\n}`, "line 2, column 8"],
		[`{\n\t"id": "a"\n\t"${mark}": 1 }`, "line 3, column 2"],
		[`{} "${mark}"`, "line 1, column 4"],
		[`["${mark}`, "line 1, column 2"],
	]) {
		const problem = new RegExp(`is not valid JSON at ${place}$`);
		silent(() => loadFolder(folderOf({ a: text }, ["a"])), "", problem);
		const dir = folderOf({});
		writeFile(join(dir, "order.json"), text);
		silent(() => loadFolder(dir), "", problem);
	}

	const env = { A: "", [mark]: 1 };
	const targetNames = { [mark]: "x" };
	for (const [fields, field, problem] of [
		[{ [mark]: 1 }, "", /unknown field, number 4 of 4/],
		[{ needs: [{ command: "c", [mark]: 1, hint: "h" }] }, "needs[0]", /2 of 3/],
		[{ mcp: [mcp({ entry: { command: "c", env } })] }, "mcp[0].entry.env[1]"],
		[
			{ skillCommand: { run: ["{target}"], targetNames } },
			"skillCommand.targetNames[0]",
		],
		[
			{ skills: [{ from: "corpus", name: `ai-14all-${mark}` }] },
			"skills[0].name",
		],
		[{ skills: [{ from: "part", name: mark }] }, "skills[0].name"],
		[{ requires: [mark] }, "requires[0]"],
		[{ targets: [mark] }, "targets[0]"],
		[{ settings: [setting({ file: `/${mark}` })] }, "settings[0].file"],
		[
			{ settings: [setting(), setting({ value: { [mark]: [key] } })] },
			"settings[1]",
		],
		[{ [mark]: key }, ""],
	]) {
		silent(() => load(fields), field, problem);
	}

	// The folders have names of their own, because a path is what a message may show.
	const misnamed = definition(`${mark}!`);
	silent(() => loadFolder(folderOf({ a: misnamed }, ["a"])), "id");
	const one = definition(mark, { settings: [setting()] });
	const other = { ...one, id: "b" };
	const builtIn = folderOf({ a: one }, ["a"]);
	silent(() => loadFolder(builtIn, [folderOf({ b: one })]), "id");
	silent(() => loadFolder(builtIn, [folderOf({ b: other })]), "settings[0]");
	silent(() => loadFolder(folderOf({ a: one }, [mark])), "[0]");
	const loop = definition(mark, { requires: [mark] });
	silent(() => loadFolder(folderOf({ a: loop }, ["a"])), "requires", /a -> a/);
});

test("parts that require each other are refused", () => {
	const needs = (id, ...requires) => definition(id, { requires });
	refused(() => loadMany(needs("a", "a")), "requires", /a -> a/);
	refused(
		() => loadMany(needs("a", "b"), needs("b", "c"), needs("c", "a")),
		"requires",
		/a -> b -> c -> a/,
	);
	assert.doesNotThrow(() =>
		loadMany(needs("a", "b", "c"), needs("b", "c"), needs("c")),
	);
});
