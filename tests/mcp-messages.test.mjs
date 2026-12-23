// What an error says when the claude command fails.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	box,
	claudeFile,
	found,
	HTTP,
	noToken,
	OURS,
	THEIRS,
	thrown,
	TOKEN,
} from "./helpers/mcp.mjs";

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

test("that the command is missing is said beside an earlier entry too", () => {
	const { s, ctx, write } = box();
	claudeFile(s, { x: THEIRS });
	ctx.env.PATH = "";
	const message = thrown(() => write("claude", "x", OURS));
	assert.match(
		message,
		/^claude mcp remove failed for x: cannot run claude: spawnSync claude ENOENT\n/,
	);
	noToken(message);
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
