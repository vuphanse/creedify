import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { test } from "node:test";
import { parse } from "smol-toml";
import { createBackup } from "../src/files.mjs";
import {
	claudeWouldDrop,
	differingFields,
	McpError,
	readEntry,
	restoreEntry,
	sameEntry,
	writeEntry,
} from "../src/mcp.mjs";
import { openRecord } from "../src/record.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

// smol-toml makes objects without a prototype, which a strict comparison tells apart.
const parsed = (text) => structuredClone(parse(text));

const TOKEN = "tk-SECRET-123";
const CONFIG = ".codex/config.toml";
const AGY = ".gemini/config/mcp_config.json";
const CLAUDE = ".claude.json";
const STATE = ".creedify/state.json";

const OURS = { command: "ai-cortex", args: ["mcp"] };
const HTTP = { type: "http", url: "https://example.com/mcp" };
const THEIRS = {
	command: "old-tool",
	args: ["serve", "--port", "7001"],
	env: { API_KEY: TOKEN },
};

function box({ env } = {}) {
	const s = sandbox({ targets: ["claude", "codex", "antigravity"] });
	Object.assign(s.env, env);
	const ctx = s.context();
	const open = () => ({
		store: openRecord(ctx),
		backup: createBackup(ctx),
		part: "ai-cortex",
	});
	const write = (target, name, entry) =>
		writeEntry(ctx, open(), target, name, entry);
	const restore = (target, name, prior) =>
		restoreEntry(ctx, open(), target, name, prior);
	const read = (target, name) => readEntry(ctx, target, name);
	const items = () => openRecord(ctx).data.items;
	return { s, ctx, open, write, restore, read, items };
}

const claudeFile = (s, mcpServers) =>
	s.write(CLAUDE, JSON.stringify({ mcpServers }));
const servers = (s) => s.json(CLAUDE).mcpServers;
const argsOf = (s) => s.calls("claude").map((call) => call.args);
const noToken = (value) => assert.ok(!JSON.stringify(value).includes(TOKEN));

function thrown(work) {
	let caught;
	assert.throws(work, (error) => {
		caught = error;
		return true;
	});
	return caught.message;
}

test("sameEntry ignores defaults only", () => {
	const full = { type: "stdio", command: "a", args: [], env: {} };
	assert.ok(sameEntry({ command: "a" }, full));
	assert.ok(
		sameEntry(
			{ command: "a", env: { B: "2", A: "1" } },
			{ env: { A: "1", B: "2" }, command: "a" },
		),
	);
	assert.ok(sameEntry(HTTP, { ...HTTP, headers: {} }));
	assert.ok(sameEntry(HTTP, { serverUrl: HTTP.url }));
	assert.ok(sameEntry({ entry: full, text: "" }, { command: "a" }));
	assert.ok(sameEntry(HTTP, { ...HTTP, type: "streamable-http" }));

	const base = { command: "a", args: ["x"], env: { A: "1" } };
	for (const [other, fields] of [
		[{ ...base, args: ["y"] }, ["args"]],
		[{ ...base, env: { A: "2" } }, ["env"]],
		[{ ...base, command: "b", args: [] }, ["args", "command"]],
		[{ ...base, cwd: "/tmp" }, ["cwd"]],
		[{ ...base, headers: {} }, ["headers"]],
	]) {
		assert.ok(!sameEntry(base, other), fields.join());
		assert.deepEqual(differingFields(base, other), fields);
	}
	assert.deepEqual(
		differingFields(HTTP, { ...HTTP, url: "https://example.com/other" }),
		["url"],
	);
	assert.ok(!sameEntry(HTTP, { url: HTTP.url }));
	assert.deepEqual(differingFields(THEIRS, OURS), ["args", "command", "env"]);
	assert.deepEqual(differingFields(OURS, full), ["args", "command"]);
});

test("claude entry is recorded before the command runs", () => {
	const fresh = box();
	fresh.write("claude", "ai-cortex", OURS);
	const [first] = fresh.s.claude.recordAt(1).items;
	assert.deepEqual(first, {
		kind: "mcp",
		target: "claude",
		location: "ai-cortex",
		part: "ai-cortex",
		value: OURS,
		prior: { present: false },
		before: { present: false },
		status: "pending",
	});
	assert.equal(fresh.items()[0].status, "done");
	assert.deepEqual(servers(fresh.s)["ai-cortex"], OURS);

	const { s, write, items } = box();
	claudeFile(s, { "ai-cortex": THEIRS });
	write("claude", "ai-cortex", OURS);
	const prior = { present: true, value: THEIRS };
	for (const call of [1, 2]) {
		assert.deepEqual(s.claude.recordAt(call).items[0].prior, prior);
		assert.equal(s.claude.recordAt(call).items[0].status, "pending");
	}
	assert.deepEqual(argsOf(s), [
		["mcp", "remove", "-s", "user", "ai-cortex"],
		["mcp", "add-json", "-s", "user", "ai-cortex", JSON.stringify(OURS)],
	]);
	assert.deepEqual(items()[0].prior, prior);
	assert.ok(!("before" in items()[0]));
	assert.deepEqual(
		openRecord(s.context()).data.commands.map((command) => command.argv),
		argsOf(s).map((args) => ["claude", ...args]),
	);
});

test("claude restore sends the earlier entry on stdin", () => {
	const { s, write, restore, items } = box();
	claudeFile(s, { x: THEIRS });
	write("claude", "x", OURS);
	const [{ prior }] = items();
	s.clearCalls();
	restore("claude", "x", prior);
	assert.deepEqual(servers(s).x, THEIRS);
	assert.deepEqual(argsOf(s), [
		["mcp", "remove", "-s", "user", "x"],
		["mcp", "add-json", "-s", "user", "x", "-"],
	]);
	assert.equal(s.claude.recordAt(1).items[0].status, "removing");
	assert.deepEqual(items(), []);
	noToken(argsOf(s));
	noToken(openRecord(s.context()).data.commands);
});

test("claude restore removes an entry where there was none", () => {
	const { s, write, restore, items } = box();
	claudeFile(s, { other: THEIRS });
	write("claude", "x", OURS);
	restore("claude", "x", { present: false });
	assert.deepEqual(servers(s), { other: THEIRS });
	assert.deepEqual(items(), []);
});

test("a refused claude command surfaces its message", () => {
	const { s, write, restore, items } = box({ env: { CLAUDECODE: "1" } });
	claudeFile(s, { x: THEIRS });
	write("claude", "x", OURS);
	const message = thrown(() =>
		restore("claude", "x", { present: true, value: THEIRS }),
	);
	assert.match(message, /refused inside a Claude Code session/);
	assert.match(message, /was put back/);
	assert.match(message, /state\.json/);
	noToken(message);
	noToken(argsOf(s));
	// Ours went back as an argument, which a session does not refuse.
	assert.deepEqual(servers(s).x, OURS);
	assert.equal(items()[0].status, "removing");
	assert.deepEqual(items()[0].prior.value, THEIRS);
});

test("a failed replacement puts the earlier entry back", () => {
	const { s, write, items } = box();
	claudeFile(s, { x: THEIRS });
	s.claude.fail(2, "boom\n{json}");
	const message = thrown(() => write("claude", "x", OURS));
	assert.equal(
		message,
		[
			"claude mcp add-json failed for x: exit code 1. The command's own message was left out, because it may repeat the entry. To see it, run `claude mcp add-json -s user x -` outside the agent session with the entry as input",
			"what was there before was put back",
			`the entry from before this change is kept in ~/${STATE} (this item's "before")`,
		].join("\n"),
	);
	assert.deepEqual(servers(s).x, THEIRS);
	assert.equal(argsOf(s)[2].at(-1), "-");
	noToken(argsOf(s));
	assert.equal(items()[0].status, "pending");
});

test("a failed put-back says where the earlier entry is kept", () => {
	const { s, write, items } = box();
	claudeFile(s, { x: THEIRS });
	s.claude.fail(2, "first failure");
	// The put-back echoes what it was given, token and all.
	s.claude.fail(3, "second failure on\n{json}", { code: 7 });
	const message = thrown(() => write("claude", "x", OURS));
	assert.match(message, /^claude mcp add-json failed for x: exit code 1\./);
	assert.match(
		message,
		/\nputting the earlier entry back failed too: exit code 7\./,
	);
	assert.match(message, /~\/\.creedify\/state\.json/);
	assert.match(
		message,
		/\noutside the agent session, run `claude mcp add-json -s user x -` and give it that entry as input$/,
	);
	assert.doesNotMatch(message, /first failure|second failure/);
	assert.equal(servers(s).x, undefined);
	const earlier = { present: true, value: THEIRS };
	assert.deepEqual(items()[0].before, earlier);

	// A later run keeps the entry until its own change is done.
	s.clearCalls();
	s.claude.fail(1, "still failing");
	s.claude.fail(2, "unused");
	const retry = thrown(() => write("claude", "x", OURS));
	assert.match(retry, /still failing/);
	assert.match(retry, /state\.json \(this item's "before"\)/);
	assert.match(retry, /claude mcp add-json -s user x -/);
	assert.deepEqual(items()[0].before, earlier);
	assert.deepEqual(items()[0].prior, earlier);
});

test("a restore that finds nothing and fails still says where the entry is kept", () => {
	const { s, write, restore, items } = box({ env: { CLAUDECODE: "1" } });
	claudeFile(s, { x: THEIRS });
	write("claude", "x", OURS);
	claudeFile(s, {});
	const message = thrown(() => restore("claude", "x", items()[0].prior));
	assert.match(message, /refused inside a Claude Code session/);
	assert.match(message, /state\.json \(this item's "prior"\)/);
	assert.match(message, /claude mcp add-json -s user x -/);
	noToken(message);

	const partly = thrown(() => restore("claude", "x", found(WITH_SECRET)));
	assert.match(partly, /, which stores it without oauth\.clientSecret$/);
	noToken(partly);
});

test("our own earlier entry is put back as an argument", () => {
	const { s, write } = box({ env: { CLAUDECODE: "1" } });
	write("claude", "x", OURS);
	s.clearCalls();
	s.claude.fail(2, "boom");
	assert.throws(() => write("claude", "x", HTTP), /was put back/);
	assert.deepEqual(servers(s).x, OURS);
	assert.equal(argsOf(s)[2].at(-1), JSON.stringify(OURS));
});

const found = (value) => ({ present: true, value });
const withOauth = (oauth) => ({ ...HTTP, oauth });
// Claude Code does not store `cwd` or `clientSecret`, so no command can bring these back whole.
const WITH_CWD = { ...THEIRS, cwd: "/w" };
const WITH_SECRET = withOauth({ clientId: "c", clientSecret: TOKEN });
const PARTLY_STORED = [
	[WITH_CWD, THEIRS, "cwd"],
	[WITH_SECRET, withOauth({ clientId: "c" }), "oauth.clientSecret"],
];

test("claude refuses to replace an entry it could not put back", () => {
	assert.deepEqual(claudeWouldDrop({ ...THEIRS, timeout: 5 }), []);
	assert.deepEqual(claudeWouldDrop({ ...HTTP, type: "streamable-http" }), []);
	assert.deepEqual(claudeWouldDrop({ type: "sdk", name: "n" }), ["type"]);

	const { s, write } = box();
	for (const [entry, fields] of [
		[{ ...WITH_CWD, discoveryCache: {} }, "cwd, discoveryCache"],
		[{ ...HTTP, args: [] }, "args"],
		[{ ...WITH_SECRET, type: "ws" }, "oauth"],
		[{ ...WITH_SECRET, cwd: "/w" }, "cwd, oauth.clientSecret"],
		[{ type: "sdk", name: TOKEN }, "type"],
		[{ ...OURS, cwd: "/w" }, "cwd"],
	]) {
		claudeFile(s, { x: entry });
		const message = thrown(() => write("claude", "x", OURS));
		assert.ok(message.endsWith(`: ${fields}`), message);
		noToken(message);
		assert.deepEqual(servers(s).x, entry);
	}
	assert.deepEqual(s.calls("claude"), []);
	assert.equal(s.exists(STATE), false);
});

test("claude keeps the fields it is known to keep through a replacement", () => {
	for (const entry of [
		{ ...THEIRS, timeout: 5, alwaysLoad: true },
		{
			...HTTP,
			type: "streamable-http",
			headersHelper: "helper",
			oauth: {
				clientId: "c",
				callbackPort: 7002,
				authServerMetadataUrl: "https://example.com/meta",
				scopes: "read",
			},
			discoveryCache: {},
		},
		{ type: "sse", url: "https://example.com/sse", timeout: 5 },
	]) {
		const { s, write, restore, read, items } = box();
		claudeFile(s, { x: entry });
		write("claude", "x", OURS);
		assert.equal(restore("claude", "x", items()[0].prior), undefined);
		assert.ok(sameEntry(read("claude", "x").value, entry));
		assert.deepEqual(items(), []);
	}
});

test("a restore that cannot bring a field back says so once, then lets the item go", () => {
	for (const [whole, stored, field] of PARTLY_STORED) {
		const { s, write, restore, items } = box();
		write("claude", "x", OURS);
		const result = restore("claude", "x", found(whole));
		assert.deepEqual(result.missing, [field]);
		assert.ok(result.note.includes(`is back without ${field}, which`));
		assert.match(result.note, /~\/\.creedify\/state\.json/);
		noToken(result);
		assert.deepEqual(servers(s).x, stored);
		assert.equal(items().length, 1);

		s.clearCalls();
		assert.equal(restore("claude", "x", found(whole)), undefined);
		assert.deepEqual(s.calls("claude"), []);
		assert.deepEqual(servers(s).x, stored);
		assert.deepEqual(items(), []);
	}
});

test("an entry already back but for a dropped field is not touched again", () => {
	for (const [whole, stored, field] of PARTLY_STORED) {
		const { s, write, restore, items } = box({ env: { CLAUDECODE: "1" } });
		write("claude", "x", OURS);
		s.clearCalls();
		claudeFile(s, { x: stored });
		assert.deepEqual(restore("claude", "x", found(whole)).missing, [field]);
		restore("claude", "x", found(whole));
		assert.deepEqual(s.calls("claude"), []);
		assert.deepEqual(servers(s).x, stored);
		assert.deepEqual(items(), []);
	}
});

test("a field claude could have kept is put back, not passed over", () => {
	const { s, write, restore } = box();
	write("claude", "x", OURS);
	const prior = { ...OURS, env: THEIRS.env };
	restore("claude", "x", found(prior));
	assert.deepEqual(servers(s).x, prior);

	for (const oauth of [{}, { clientId: "other" }]) {
		write("claude", "x", OURS);
		claudeFile(s, { x: withOauth(oauth) });
		restore("claude", "x", found(WITH_SECRET));
		assert.deepEqual(servers(s).x, withOauth({ clientId: "c" }));
	}
});

test("a command that fails but did its work is judged by what is there", () => {
	const write = box();
	write.s.claude.fail(1, "boom", { applies: true });
	const message = thrown(() => write.write("claude", "x", OURS));
	assert.match(message, /boom/);
	assert.match(message, /holds creedify's entry all the same/);
	assert.equal(write.s.calls("claude").length, 1);
	assert.equal(openRecord(write.ctx).data.commands.length, 1);

	const { s, write: put, restore, items } = box();
	claudeFile(s, { x: THEIRS });
	put("claude", "x", OURS);
	s.clearCalls();
	s.claude.fail(2, "boom", { applies: true });
	restore("claude", "x", found(THEIRS));
	assert.deepEqual(servers(s).x, THEIRS);
	assert.equal(s.calls("claude").length, 2);
	assert.deepEqual(items(), []);
});

test("a put-back that claude reports as failed but did is reported as done", () => {
	const { s, write } = box();
	claudeFile(s, { x: THEIRS });
	s.claude.fail(2, "boom");
	s.claude.fail(3, "again", { applies: true });
	const message = thrown(() => write("claude", "x", OURS));
	assert.match(message, /was put back/);
	assert.doesNotMatch(message, /give it that entry|failed too/);
});

test("a failed remove that left the entry there changes nothing more", () => {
	const { s, write } = box();
	claudeFile(s, { x: THEIRS });
	s.claude.fail(1, "boom");
	const message = thrown(() => write("claude", "x", OURS));
	assert.equal(
		message,
		[
			"claude mcp remove failed for x: exit code 1. The command's own message was left out, because it may repeat the entry. To see it, run `claude mcp remove -s user x` outside the agent session",
			"what was there before is still there",
			`the entry from before this change is kept in ~/${STATE} (this item's "before")`,
		].join("\n"),
	);
	assert.equal(s.calls("claude").length, 1);
});

test("a put-back that loses a field names it and gives no advice", () => {
	for (const [whole, , field] of PARTLY_STORED) {
		const { s, write, restore } = box();
		write("claude", "x", OURS);
		claudeFile(s, { x: whole });
		s.clearCalls();
		s.claude.fail(2, "boom");
		const message = thrown(() => restore("claude", "x", found(THEIRS)));
		assert.ok(message.includes(`was put back without ${field}\n`), message);
		assert.doesNotMatch(message, /failed too|give it that entry/);
	}
});

test("a file that cannot be read after a failure hides neither", () => {
	for (const [call, step] of [
		[1, "claude mcp remove failed for x"],
		[2, "claude mcp add-json failed for x"],
		[3, "putting the earlier entry back failed too"],
	]) {
		const { s, write } = box();
		claudeFile(s, { x: THEIRS });
		s.claude.fail(2, "boom");
		s.claude.fail(call, "boom", { breaks: true });
		const message = thrown(() => write("claude", "x", OURS));
		assert.ok(message.includes(`${step}: exit code 1.`), message);
		assert.match(message, /~\/\.claude\.json: is not valid JSON/);
		assert.match(message, /state\.json \(this item's "before"\)/);
		noToken(message);
	}
});

// Short runs, symbols and a number too: nothing in them tells that they are private.
const VALUES = [
	"x9$Kq!2v^",
	"p@ss!w0$d",
	"12-34-56",
	"!@#$%^&*",
	"a1-b2-c3",
	"cmdSECRET99",
	48.85,
];
const PLAIN = VALUES.map((_, i) => `plain${i}`);

const named = (values) =>
	Object.fromEntries(values.map((value, i) => [`K${i}`, value]));
// For each kind of entry, how each field that can hold a value would hold them all.
const STDIO_FIELDS = {
	command: (values) => `sh -c TOKEN=${values.join(" TOKEN=")}`,
	args: (values) => values,
	env: named,
	timeout: (values) => values.at(-1),
};
const HTTP_FIELDS = {
	url: (values) => `https://example.com/mcp?k=${values.join("&k=")}`,
	headers: (values) => ({
		...named(values),
		Authorization: `Bearer ${values.join()}`,
	}),
	headersHelper: (values) => `helper ${values.join(" ")}`,
	oauth: (values) => ({ clientId: values.join(), scopes: values.join(" ") }),
};
const fill = (fields, values) =>
	Object.fromEntries(
		Object.entries(fields).map(([field, make]) => [field, make(values)]),
	);

const echoOf = (values) =>
	[
		...values.flatMap((value) => [
			String(value),
			`bad: ${value}`,
			`invalid token ${value}`,
			`bad query k=${value}`,
			`Invalid configuration: env.${value}: expected string`,
		]),
		"{json}",
	].join("\n");

// Each puts `entry` in the way of a change of x, and returns that change.
const CHANGES = {
	write({ s, write }, entry) {
		claudeFile(s, { x: entry });
		return () => write("claude", "x", OURS);
	},
	restore({ write, restore }, entry) {
		write("claude", "x", OURS);
		return () => restore("claude", "x", found(entry));
	},
	"removal of an edited entry"({ s, write, restore }, entry) {
		write("claude", "x", OURS);
		claudeFile(s, { x: entry });
		return () => restore("claude", "x", { present: false });
	},
};

// The error when the given claude calls (1 removes, 2 adds, 3 puts back) fail and repeat `values`.
function errorText(change, calls, entry, values) {
	const b = box();
	const work = CHANGES[change](b, entry);
	b.s.clearCalls();
	for (const call of calls) b.s.claude.fail(call, echoOf(values));
	const text = thrown(work);
	assert.equal(b.s.calls("claude").length, calls.at(-1));
	return text;
}
const plainText = (change, calls) =>
	errorText(change, calls, fill(STDIO_FIELDS, PLAIN), PLAIN);

for (const [change, calls, step] of [
	["write", [1], "remove"],
	["write", [2, 3], "add-json"],
	["restore", [1], "remove"],
	["restore", [2, 3], "add-json"],
	["removal of an edited entry", [1], "remove"],
]) {
	test(`the error of a failed ${step} on ${change} is the same whatever the entry holds`, () => {
		const plain = plainText(change, calls);
		for (const entry of [
			fill(STDIO_FIELDS, VALUES),
			{ type: "http", ...fill(HTTP_FIELDS, VALUES) },
		]) {
			assert.equal(errorText(change, calls, entry, VALUES), plain);
		}
		assert.ok(
			plain.startsWith(`claude mcp ${step} failed for x: exit code 1. `),
			plain,
		);
		assert.equal(/failed too: exit code 1\. /.test(plain), calls.length > 1);
	});
}

test("no field of an entry is taken to be free of private values", () => {
	const plain = plainText("write", [1]);
	const shown = [];
	for (const [base, fields] of [
		[{ command: "npx" }, STDIO_FIELDS],
		[HTTP, HTTP_FIELDS],
	]) {
		for (const [field, make] of Object.entries(fields)) {
			const entry = { ...base, [field]: make(VALUES) };
			if (errorText("write", [1], entry, VALUES) !== plain) shown.push(field);
		}
	}
	assert.deepEqual(shown, []);
});

const KNOWN = [
	"Reading the JSON from stdin is refused inside a Claude Code session, because its permission prompt would not show the server. Run the command outside the session.",
	"MCP server x already exists in user config",
	'No MCP server named "x" in user scope',
];

test("a known message is shown only when its line holds nothing else", () => {
	const textFor = (said) => {
		const { s, write } = box();
		claudeFile(s, { x: THEIRS });
		s.claude.fail(1, said);
		return thrown(() => write("claude", "x", OURS)).split("\n");
	};
	const leftOut = textFor("boom");
	assert.equal(textFor("")[0], "claude mcp remove failed for x: exit code 1");
	for (const known of KNOWN) {
		const [first, ...rest] = textFor(known);
		assert.equal(first, `claude mcp remove failed for x: ${known}`);
		assert.deepEqual(rest, leftOut.slice(1));

		const mixed = textFor(`bad ${TOKEN}\n${known}\n${TOKEN}`);
		assert.equal(mixed[0], first);
		assert.match(
			mixed[1],
			/^exit code 1\. The rest of the command's own message was left out/,
		);
		noToken(mixed);
	}
	const spoiled = [
		...KNOWN.flatMap((known) => [
			`${known} ${TOKEN}`,
			`${TOKEN} ${known}`,
			known.replace(" in", ` ${TOKEN} in`),
		]),
		...KNOWN.slice(1).map((known) => known.replace("x", TOKEN)),
	];
	assert.deepEqual(textFor(spoiled.join("\n")), leftOut);
});

test("a failure among our own entries alone shows the command's message as it is", () => {
	const said = 'Invalid configuration: command "ai-cortex"\nsecond line';
	const fresh = box();
	fresh.s.claude.fail(1, said);
	assert.equal(
		thrown(() => fresh.write("claude", "x", OURS)),
		`claude mcp add-json failed for x: ${said}`,
	);

	for (const change of [
		({ write }) => write("claude", "x", HTTP),
		({ restore }) => restore("claude", "x", { present: false }),
	]) {
		const b = box();
		b.write("claude", "x", OURS);
		b.s.clearCalls();
		b.s.claude.fail(1, said);
		const message = thrown(() => change(b));
		assert.ok(message.startsWith(`claude mcp remove failed for x: ${said}\n`));
	}
});

test("a session's refusal comes through for an ordinary entry", () => {
	for (const entry of [
		{ command: "npx", args: ["some-tool", "serve"] },
		{ command: "npx", args: ["-y", "@modelcontextprotocol/server-github"] },
		{ ...HTTP, headers: { Authorization: `Bearer ${TOKEN}` } },
	]) {
		const { s, write, restore, items } = box({ env: { CLAUDECODE: "1" } });
		claudeFile(s, { x: entry });
		write("claude", "x", OURS);
		assert.throws(
			() => restore("claude", "x", items()[0].prior),
			/refused inside a Claude Code session, because its permission prompt would not show the server\. Run the command outside the session\./,
		);
	}
});

test("readEntry returns the named entry only", () => {
	const { s, read } = box();
	assert.deepEqual(read("claude", "x"), { present: false });
	s.write(
		CLAUDE,
		JSON.stringify({
			oauthAccount: { token: TOKEN },
			mcpServers: { x: OURS, other: THEIRS },
			projects: { "/p": { mcpServers: { y: THEIRS } } },
		}),
	);
	assert.deepEqual(read("claude", "x"), { present: true, value: OURS });
	assert.deepEqual(read("claude", "y"), { present: false });
	assert.deepEqual(read("claude", "constructor"), { present: false });

	s.write(
		CONFIG,
		`[mcp_servers.x]\ncommand = "a"\n\n[mcp_servers.other.env]\nK = "${TOKEN}"\n`,
	);
	s.write(AGY, JSON.stringify({ mcpServers: { x: OURS, other: THEIRS } }));
	for (const target of ["codex", "antigravity"]) {
		const found = read(target, "x");
		assert.equal(found.present, true);
		noToken(found);
		assert.ok(!JSON.stringify(found).includes("other"));
	}
});

test("a file that cannot be understood is named and not quoted", () => {
	const { s, read, write } = box();
	for (const [rel, target, text] of [
		[CLAUDE, "claude", `{"t": ${TOKEN}`],
		[CLAUDE, "claude", `["${TOKEN}"]`],
		[CLAUDE, "claude", `{"mcpServers": "${TOKEN}"}`],
		[CLAUDE, "claude", `{"mcpServers": {"x": "${TOKEN}"}}`],
		[AGY, "antigravity", `{"t": ${TOKEN}`],
		[AGY, "antigravity", `{"mcpServers": ["${TOKEN}"]}`],
		[CONFIG, "codex", `a = ${TOKEN}\n`],
	]) {
		s.write(rel, text);
		for (const work of [
			() => read(target, "x"),
			() => write(target, "x", OURS),
		]) {
			const message = thrown(work);
			assert.ok(message.includes(`~/${rel}`), message);
			assert.ok(!message.includes("tk-"), message);
		}
		assert.equal(s.read(rel), text);
	}
	assert.equal(s.exists(STATE), false);
	assert.deepEqual(s.calls("claude"), []);
});

test("a name that could not be a key or an argument is refused", () => {
	const { s, write, restore } = box();
	for (const name of ["x.y", "-x", "--help", 'a"b', "a b", ""]) {
		for (const target of ["claude", "codex", "antigravity"]) {
			assert.throws(() => write(target, name, OURS), McpError, name);
			assert.throws(
				() => restore(target, name, { present: false }),
				McpError,
				name,
			);
		}
	}
	assert.deepEqual(s.calls("claude"), []);
	for (const rel of [STATE, CONFIG, AGY]) assert.equal(s.exists(rel), false);
});

const TOOLS = `[mcp_servers.x.tools.a]
approval_mode = "approve"
`;
const EXISTING = `model = "m" # mine

[mcp_servers.x] # my server
# runs the old one
command = "old-tool"
args = [
  "serve", # why
]
startup_timeout_sec = 20.0

# its secret
[mcp_servers.x.env]
API_KEY = "${TOKEN}"

${TOOLS}
[profiles.p]
model = "n"
`;

test("codex entry keeps nested tool tables", () => {
	const { s, write, restore, read, items } = box();
	s.write(CONFIG, EXISTING);
	const before = read("codex", "x").value;
	assert.deepEqual(before.entry, {
		command: "old-tool",
		args: ["serve"],
		startup_timeout_sec: { tomlRaw: "20.0" },
		env: { API_KEY: TOKEN },
	});
	assert.ok(before.text.startsWith("[mcp_servers.x] # my server\n"));
	assert.ok(before.text.endsWith(`API_KEY = "${TOKEN}"\n`));

	write("codex", "x", OURS);
	assert.equal(
		s.read(CONFIG),
		`model = "m" # mine

[mcp_servers.x]
command = "ai-cortex"
args = ["mcp"]

${TOOLS}
[profiles.p]
model = "n"
`,
	);
	assert.ok(sameEntry(read("codex", "x").value, OURS));
	const [item] = items();
	assert.deepEqual(item.value, OURS);
	assert.deepEqual(item.prior, { present: true, value: before });
	assert.equal(readdirSync(s.path(".creedify/backups")).length, 1);

	restore("codex", "x", item.prior);
	assert.equal(s.read(CONFIG), EXISTING);
	assert.deepEqual(items(), []);
});

test("codex restores a file with mixed line endings byte for byte", () => {
	const text = `a = 1\r\n\n[mcp_servers.x]\r\ncommand = 'old'\n  # inside\r\n[mcp_servers.x.env]\nA = "1"\r\n\r\n[other]\nb = 2`;
	const { s, write, restore, items } = box();
	s.write(CONFIG, text);
	write("codex", "x", { ...OURS, env: { B: "2" } });
	restore("codex", "x", items()[0].prior);
	assert.equal(s.read(CONFIG), text);
});

test("codex keeps a file without a final newline as it was", () => {
	for (const text of ['a = 1\n\n[mcp_servers.x]\ncommand = "old"', "a = 1"]) {
		const { s, write, restore, items } = box();
		s.write(CONFIG, text);
		write("codex", "x", OURS);
		assert.ok(!s.read(CONFIG).endsWith("\n"));
		restore("codex", "x", items()[0].prior);
		assert.equal(s.read(CONFIG), text);
	}
});

test("codex reads inline tables and gathers tables that stood apart", () => {
	const inline = `[mcp_servers.x]\nurl = "https://example.com/a"\nhttp_headers = { "X-Key" = "${TOKEN}" }\nenv_http_headers = {}\n`;
	const { s, write, restore, read, items } = box();
	s.write(CONFIG, inline);
	assert.deepEqual(read("codex", "x").value.entry, {
		type: "http",
		url: "https://example.com/a",
		http_headers: { "X-Key": TOKEN },
	});
	write("codex", "x", OURS);
	restore("codex", "x", items()[0].prior);
	assert.equal(s.read(CONFIG), inline);

	const apart = `[mcp_servers.x]\ncommand = "old"\n\n${TOOLS}\n[mcp_servers.x.env]\nA = "1"\n`;
	s.write(CONFIG, apart);
	const value = read("codex", "x");
	write("codex", "x", OURS);
	restore("codex", "x", value);
	assert.deepEqual(parsed(s.read(CONFIG)), parsed(apart));
});

test("codex changes transport without leaving a table that does not fit", () => {
	const stdio = `[mcp_servers.x]\ncommand = "old"\n\n[mcp_servers.x.env]\nA = "1"\n\n${TOOLS}`;
	const { s, write, restore, items } = box();
	s.write(CONFIG, stdio);
	write("codex", "x", HTTP);
	assert.deepEqual(parsed(s.read(CONFIG)).mcp_servers.x, {
		url: HTTP.url,
		tools: { a: { approval_mode: "approve" } },
	});
	restore("codex", "x", items()[0].prior);
	assert.equal(s.read(CONFIG), stdio);

	const http = `[mcp_servers.x]\nurl = "${HTTP.url}"\n\n[mcp_servers.x.http_headers]\nA = "1"\n\n[mcp_servers.x.env_http_headers]\nB = "C"\n`;
	s.write(CONFIG, http);
	write("codex", "x", { ...OURS, env: { E: "1" } });
	assert.deepEqual(parsed(s.read(CONFIG)).mcp_servers.x, {
		...OURS,
		env: { E: "1" },
	});
	restore("codex", "x", items()[0].prior);
	assert.equal(s.read(CONFIG), http);
});

test("codex removes tool approvals added after our entry", () => {
	const original = 'model = "m"\n\n[mcp_servers.x2]\ncommand = "keep"\n';
	const { s, write, restore, items } = box();
	s.write(CONFIG, original);
	write("codex", "x", { ...OURS, env: { E: "1" } });
	s.write(CONFIG, `${s.read(CONFIG)}\n${TOOLS}`);
	restore("codex", "x", items()[0].prior);
	assert.equal(s.read(CONFIG), original);
});

test("servers whose names share a prefix are left alone", () => {
	const others = `[mcp_servers.x2]\ncommand = "two"\n\n[mcp_servers."x.y"]\ncommand = "dot"\n\n[mcp_servers."x.y".env]\nA = "1"\n`;
	const { s, write, restore, read, items } = box();
	s.write(CONFIG, others);
	claudeFile(s, { x2: THEIRS, "x.y": THEIRS });
	s.write(AGY, JSON.stringify({ mcpServers: { x2: OURS, "x.y": OURS } }));
	for (const target of ["claude", "codex", "antigravity"]) {
		assert.deepEqual(read(target, "x"), { present: false });
		write(target, "x", OURS);
		restore(target, "x", items()[0].prior);
	}
	assert.equal(s.read(CONFIG), others);
	assert.deepEqual(servers(s), { x2: THEIRS, "x.y": THEIRS });
	assert.deepEqual(s.json(AGY), { mcpServers: { x2: OURS, "x.y": OURS } });
});

test("codex refuses what it cannot change safely before writing", () => {
	const { s, write, read } = box();
	for (const [text, reason] of [
		['mcp_servers.x.command = "a"\n', /dotted/],
		['[mcp_servers]\nx = { command = "a" }\n', /inline table/],
		['mcp_servers = { x = { command = "a" } }\n', /inline table/],
		['[[mcp_servers.x]]\ncommand = "a"\n', /array/],
		['[mcp_servers.x]\ncommand = "a"\nenv.A = "1"\n', /dotted/],
		['[mcp_servers.x]\ncommand = "a"\ntools = {}\n', /tools/],
		['[mcp_servers.x]\ncommand = "a"\nenv = "no"\n', /env/],
		["[mcp_servers.x]\nenv = { A = 1 }\n", /env/],
		["[mcp_servers.x.env]\nA = 1\n", /env/],
		['[mcp_servers.x.env.A]\nB = "1"\n', /env/],
	]) {
		s.write(CONFIG, text);
		for (const work of [
			() => read("codex", "x"),
			() => write("codex", "x", OURS),
		]) {
			assert.throws(work, (error) => {
				assert.ok(error instanceof McpError);
				assert.match(error.message, /MCP server x\b/);
				assert.match(error.message, reason);
				return true;
			});
		}
		assert.equal(s.read(CONFIG), text);
	}
	// A table this module does not know stays, unless the transport it may belong to goes.
	const unknown =
		'[mcp_servers.x]\nurl = "https://example.com/a"\n\n[mcp_servers.x.oauth]\nid = "1"\n';
	s.write(CONFIG, unknown);
	assert.throws(() => write("codex", "x", OURS), /oauth/);
	assert.equal(s.read(CONFIG), unknown);
	assert.equal(s.exists(STATE), false);
	write("codex", "x", HTTP);
	assert.deepEqual(parsed(s.read(CONFIG)).mcp_servers.x.oauth, { id: "1" });
});

test("codex and antigravity entries round-trip when there was none", () => {
	const toml = 'model = "m"\n# end\n';
	const json = { theme: "dark", mcpServers: { other: OURS } };
	const { s, write, restore, items } = box();
	s.write(CONFIG, toml);
	s.write(AGY, JSON.stringify(json));
	for (const target of ["codex", "antigravity"]) {
		write(target, "x", { ...OURS, env: { E: "1" } });
		restore(target, "x", items()[0].prior);
	}
	assert.equal(s.read(CONFIG), toml);
	assert.deepEqual(s.json(AGY), json);

	const fresh = box();
	for (const [target, rel] of [
		["codex", CONFIG],
		["antigravity", AGY],
	]) {
		fresh.write(target, "x", OURS);
		assert.ok(fresh.s.exists(rel));
		fresh.restore(target, "x", fresh.items()[0].prior);
		assert.equal(fresh.s.exists(rel), false, rel);
	}

	const empty = box();
	for (const [target, rel] of [
		["codex", CONFIG],
		["antigravity", AGY],
	]) {
		empty.s.write(rel, "");
		empty.write(target, "x", OURS);
		empty.restore(target, "x", empty.items()[0].prior);
		assert.ok(empty.s.exists(rel), rel);
	}
});

test("antigravity names an http address serverUrl", () => {
	const { s, write, restore, read, items } = box();
	const theirs = { url: "https://example.com/old", headers: { A: TOKEN } };
	s.write(AGY, JSON.stringify({ mcpServers: { x: theirs } }));
	write("antigravity", "x", HTTP);
	assert.deepEqual(s.json(AGY).mcpServers.x, { serverUrl: HTTP.url });
	assert.ok(sameEntry(read("antigravity", "x").value, HTTP));
	restore("antigravity", "x", items()[0].prior);
	assert.deepEqual(s.json(AGY).mcpServers.x, theirs);
});

test("claude takes an http entry", () => {
	const { s, write, read } = box();
	write("claude", "x", HTTP);
	assert.deepEqual(servers(s).x, HTTP);
	assert.ok(sameEntry(read("claude", "x").value, HTTP));
});
