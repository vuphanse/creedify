import assert from "node:assert/strict";
import { test } from "node:test";
import { parse } from "smol-toml";
import { SettingsError } from "../src/json-settings.mjs";
import {
	deleteToml,
	getToml,
	getTomlRaw,
	putBackTables,
	replaceTable,
	rewriteTables,
	setToml,
	spliceTables,
	tableBlock,
	tablesUnder,
	tableText,
} from "../src/toml-settings.mjs";
import { random } from "./helpers/random.mjs";

const COMMENTS = [
	"# my own settings",
	"# keep this one",
	"# inside the array",
	"# the server",
];

const SAMPLE = `# my own settings

model = "old" # keep this one
  approval_policy = 'never'
notify = [
	"a", # inside the array
	"b",
]
banner = """
[features]
model = "not this"
"""

[features]
multi_agent = true

[projects."/a.b"]
trust_level = "trusted"

# the server
[mcp_servers.one]
command = "one"
args = ["--x"]

[mcp_servers.one.tools.search]
approval_mode = "approve"
`;

const at = (data, path) => path.reduce((inner, key) => inner?.[key], data);

// A table left empty by the removal of its only key counts as gone.
function without(data, path) {
	const copy = structuredClone(data);
	const holders = [copy];
	for (const key of path.slice(0, -1)) holders.push(holders.at(-1)?.[key]);
	for (let i = path.length - 1; i >= 0; i--) {
		if (holders[i] === undefined) continue;
		const inner = holders[i][path[i]];
		if (i < path.length - 1 && Object.keys(inner ?? {}).length) break;
		delete holders[i][path[i]];
	}
	return copy;
}

const refuses = (work, pattern) =>
	assert.throws(work, (error) => {
		assert.ok(error instanceof SettingsError, String(error));
		assert.match(error.message, pattern);
		return true;
	});

test("TOML edits keep comments and other tables", () => {
	for (const [path, value] of [
		[["model"], "m"],
		[["features", "js_repl"], false],
		[["new", "k"], true],
		[["projects", "/a.b", "t"], "x"],
		[["notify"], ["a", "b", "c"]],
		[["personality"], "pragmatic"],
		[["count"], 3],
	]) {
		const { text, containers } = setToml(SAMPLE, path, value);
		assert.deepEqual(at(parse(text), path), value);
		assert.deepEqual(without(parse(text), path), without(parse(SAMPLE), path));
		// A replaced array takes the comment inside it along.
		for (const c of COMMENTS) {
			if (path[0] !== "notify" || c !== "# inside the array") {
				assert.ok(text.includes(c), `${path} lost ${c}`);
			}
		}
		if (!getToml(SAMPLE, path).present) {
			assert.equal(deleteToml(text, path, containers), SAMPLE);
		} else {
			const raw = getTomlRaw(SAMPLE, path);
			assert.equal(setToml(text, path, { tomlRaw: raw }).text, SAMPLE);
		}
	}
});

test("a new key goes above the first table, at the end of its table, or in a new table", () => {
	const text = "a = 1\n\n# about t\n[t]\nb = 2\n\n[u]\n";
	assert.equal(
		setToml(text, ["z"], 1).text,
		"a = 1\nz = 1\n\n# about t\n[t]\nb = 2\n\n[u]\n",
	);
	assert.equal(
		setToml(text, ["t", "z"], 1).text,
		"a = 1\n\n# about t\n[t]\nb = 2\nz = 1\n\n[u]\n",
	);
	assert.equal(setToml(text, ["u", "z"], 1).text, `${text}z = 1\n`);
	assert.deepEqual(setToml(text, ["v", "w x"], 1), {
		text: `${text}\n[v]\n"w x" = 1\n`,
		containers: [["v"]],
	});
	assert.equal(
		setToml("# top\n\n# about t\n[t]\n", ["z"], 1).text,
		"# top\n\nz = 1\n\n# about t\n[t]\n",
	);
});

test("an existing key keeps its indentation and trailing comment", () => {
	assert.ok(
		setToml(SAMPLE, ["model"], "m").text.includes(
			'\nmodel = "m" # keep this one\n',
		),
	);
	assert.ok(
		setToml(SAMPLE, ["approval_policy"], "x").text.includes(
			'\n  approval_policy = "x"\n',
		),
	);
});

test("a value that is already there is left as written", () => {
	assert.equal(setToml(SAMPLE, ["approval_policy"], "never").text, SAMPLE);
	assert.equal(setToml(SAMPLE, ["notify"], ["a", "b"]).text, SAMPLE);
});

test("line endings and a missing final newline are kept", () => {
	for (const original of [
		"a = 1",
		"a = 1\n",
		"a = 1\r\n[t]\r\nb = 2",
		"a = 1\r\n\r\n[t]\r\n",
		"[t]",
		"# only a comment",
		"a = 1\n\n",
		"\uFEFF[t]\n",
		"",
	]) {
		for (const path of [["z"], ["t", "z"], ["new", "z"]]) {
			const { text, containers } = setToml(original, path, ["q"]);
			assert.deepEqual(at(parse(text.replace("\uFEFF", "")), path), ["q"]);
			if (original.includes("\r\n")) assert.doesNotMatch(text, /(?<!\r)\n/);
			if (original) {
				assert.equal(text.endsWith("\n"), original.endsWith("\n"));
			}
			assert.equal(
				deleteToml(text, path, containers),
				original,
				JSON.stringify([original, path]),
			);
		}
	}
});

test("strings are written with escapes and read in every form", () => {
	const value = 'q" b\\ n\n t\t c\u0001 d\u007F é 😀';
	const { text } = setToml("", ["s"], value);
	assert.equal(parse(text).s, value);
	assert.equal(getToml(text, ["s"]).value, value);

	const forms = [
		'a = "x\\ty\\u00e9\\U0001F600"',
		"b = 'C:\\x # no comment'",
		'c = """\none \\\n   two""""',
		"d = '''\nraw \\ ''''",
		'"e f".g = "dotted" # comment',
		"h = 1_000_000",
		"i = 0x1F",
		"j = [ # first\n  'x',\n\n  \"]\", # last\n]",
		"k = false",
		"l = []",
	].join("\n");
	const parsed = parse(forms);
	for (const path of [..."abcd", ["e f", "g"], ..."hjkl"]) {
		const keys = [path].flat();
		assert.deepEqual(
			getToml(forms, keys),
			{ present: true, value: at(parsed, keys) },
			keys.join("."),
		);
	}
	assert.equal(getToml(forms, ["i"]).value, 31);
	assert.deepEqual(getToml(forms, ["nope"]), { present: false });
	assert.deepEqual(getToml(forms, ["a", "b"]), { present: false });
});

test("an unsupported value comes back as its own text and can be put back", () => {
	for (const raw of [
		"1.50",
		"1979-05-27 07:32:00Z",
		'{ a = 1, b = "}" }',
		"[1, 2]",
		"9007199254740993",
		"inf",
		'[\n  ["x"], # why\n]',
	]) {
		const original = `k = ${raw} # note\nz = 1\n`;
		const prior = getToml(original, ["k"]);
		assert.deepEqual(prior, { present: true, value: { tomlRaw: raw } });
		const { text } = setToml(original, ["k"], "x");
		assert.equal(text, 'k = "x" # note\nz = 1\n');
		assert.equal(setToml(text, ["k"], prior.value).text, original);
	}
	assert.equal(getTomlRaw("a = 1", ["b"]), null);
});

test("values the module cannot write are refused", () => {
	for (const value of [
		1.5,
		null,
		{},
		[1],
		2 ** 60,
		"\uD800",
		{ tomlRaw: "1\n[t]" },
		{ tomlRaw: "" },
	]) {
		refuses(() => setToml("", ["k"], value), /k/);
	}
});

test("TOML edits are not fooled by headers inside strings, or by # in values", () => {
	const text = [
		'a = "# not a comment" # real',
		"b = '''",
		"[t]",
		"x = 1",
		"'''",
		"c = [",
		'  "[t]", "#",',
		"]",
		"[t]",
		'y = "]"',
		"",
	].join("\n");
	assert.equal(getToml(text, ["a"]).value, "# not a comment");
	assert.deepEqual(getToml(text, ["t", "x"]), { present: false });
	assert.equal(
		setToml(text, ["a"], "n").text,
		text.replace('"# not a comment"', '"n"'),
	);
	assert.equal(setToml(text, ["t", "x"], 2).text, `${text}x = 2\n`);
	assert.equal(tableText(text, ["t"]), 'y = "]"\n');
});

test("TOML forms the editor cannot change safely are refused", () => {
	const path = ["features", "js_repl"];
	for (const [text, reason] of [
		["features = { js_repl = true }\n", /features\.js_repl.*inline table/s],
		["features.js_repl = true\n", /features\.js_repl.*dotted/s],
		["features.other = true\n", /features\.js_repl.*dotted/s],
		["[[features]]\njs_repl = true\n", /features\.js_repl.*array of tables/s],
		["[features]\n[features]\n", /features.*twice/s],
		["[features]\njs_repl = 1\njs_repl = 2\n", /js_repl.*twice/s],
		["features = 1\n", /features\.js_repl.*not a table/s],
		["[features.js_repl]\n", /features\.js_repl.*table/s],
	]) {
		refuses(() => setToml(text, path, false), reason);
	}
	refuses(() => getToml("features = { js_repl = true }\n", path), /inline/);
	refuses(() => deleteToml("features.js_repl = true\n", path, []), /dotted/);
	assert.equal(getToml("features.js_repl = true\n", path).value, true);
	for (const broken of [
		"a =\n",
		'a = "open\n',
		'a = """open\n',
		"a = [1,\n",
		"a = hello\n",
		"a = 1 b = 2\n",
		"[t\n",
		"just words\n",
		"a = 1\n[a]\n",
		"a = 1\ra = 2",
	]) {
		refuses(() => getToml(broken, ["k"]), /line \d/);
	}
});

test("a repeated array of tables is not a repeated key", () => {
	const text = "[[a]]\nk = 1\n[a.sub]\n[[a]]\nk = 2\n[a.sub]\n[t]\nz = 1\n";
	assert.equal(getToml(text, ["t", "z"]).value, 1);
	assert.equal(
		setToml(text, ["t", "z"], 2).text,
		text.replace("z = 1", "z = 2"),
	);
});

test("a table is read and replaced without its subtables or the next one's comment", () => {
	const path = ["mcp_servers", "one"];
	const body = 'command = "one"\nargs = ["--x"]\n';
	assert.equal(tableText(SAMPLE, path), body);
	assert.equal(tableText(SAMPLE, ["mcp_servers", "two"]), null);
	const changed = replaceTable(SAMPLE, path, 'command = "new"\n');
	assert.equal(changed, SAMPLE.replace(body, 'command = "new"\n'));
	assert.equal(replaceTable(changed, path, body), SAMPLE);
	assert.equal(
		replaceTable(SAMPLE, path, null),
		SAMPLE.replace(`[mcp_servers.one]\n${body}`, ""),
	);
	assert.equal(replaceTable(SAMPLE, ["mcp_servers", "two"], null), SAMPLE);
});

test("a new table goes to the end and null takes it away again", () => {
	const path = ["mcp_servers", "two words"];
	for (const original of [SAMPLE, "a = 1", "a = 1\r\n", "", "[x]"]) {
		const text = replaceTable(original, path, 'command = "c"\n');
		assert.equal(at(parse(text), path).command, "c", JSON.stringify(original));
		assert.equal(tableText(text, path).trim(), 'command = "c"');
		if (original.includes("\r\n")) assert.doesNotMatch(text, /(?<!\r)\n/);
		assert.equal(replaceTable(text, path, null), original);
	}
});

test("a table body survives being swapped at the end of a file without a final newline", () => {
	for (const original of ["[t]\na = 1\nb = 2", "[t]", "[t]\n", "[t]\na=1\n"]) {
		for (const body of ["x = 1\n", ""]) {
			const changed = replaceTable(original, ["t"], body);
			assert.equal(changed.endsWith("\n"), original.endsWith("\n"));
			assert.equal(
				replaceTable(changed, ["t"], tableText(original, ["t"])),
				original,
				JSON.stringify([original, body]),
			);
		}
	}
});

test("a table that is not written as one is refused", () => {
	for (const text of [
		"[mcp_servers]\none = { command = 'x' }\n",
		"mcp_servers.one.command = 'x'\n",
		"[[mcp_servers]]\n",
	]) {
		refuses(() => tableText(text, ["mcp_servers", "one"]), /mcp_servers/);
		refuses(
			() => replaceTable(text, ["mcp_servers", "one"], null),
			/mcp_servers/,
		);
	}
	refuses(
		() => replaceTable("mcp_servers = 1\n", ["mcp_servers", "one"], "a = 1"),
		/mcp_servers\.one.*not a table/,
	);
	refuses(() => replaceTable("", ["t"], "[u]\n"), /t/);
	refuses(() => replaceTable("[t.env]\n", ["t"], "env = { A = '1' }\n"), /env/);
});

test("comments the user put on our lines outlive them", () => {
	const made = setToml("a = 1\n", ["t", "k"], 1);
	const edited = made.text
		.replace("[t]", "[t] # mine")
		.replace("k = 1", "k = 1 # also mine");
	assert.equal(
		deleteToml(edited, ["t", "k"], made.containers),
		"a = 1\n\n# mine\n# also mine\n",
	);
});

test("a created table that the user added to stays", () => {
	const made = setToml("", ["t", "k"], 1);
	const edited = `${made.text}mine = 2\n`;
	assert.equal(
		deleteToml(edited, ["t", "k"], made.containers),
		"[t]\nmine = 2\n",
	);
});

const NAMES = ["a", "b", "c d", "e.f"];
const written = (key) => (/^[\w-]+$/.test(key) ? key : JSON.stringify(key));
const RAW = [
	'"s # [t]"',
	"'lit'",
	"1_000",
	"2.5",
	"true",
	'["x", "y"]',
	'[\n  "x", # c\n]',
	'"""\n[a]\nb = 1\n"""',
	"{ a = 1 }",
];
const NEW_VALUES = ["v", 'q"\n', 7, false, [], ["m", "n"]];

function randomDocument(r) {
	const lines = [];
	const noise = () => {
		if (r.chance(0.3)) lines.push("# note");
		if (r.chance(0.3)) lines.push("");
	};
	const keys = () => {
		for (const name of NAMES) {
			noise();
			if (!r.chance(0.3)) continue;
			const comment = r.chance(0.3) ? " # why" : "";
			lines.push(
				`${r.pick(["", "  "])}${written(name)} = ${r.pick(RAW)}${comment}`,
			);
		}
	};
	keys();
	for (const table of ["t", "u v", "t.sub"]) {
		if (!r.chance(0.4)) continue;
		noise();
		lines.push(`[${table === "u v" ? '"u v"' : table}]`);
		keys();
	}
	noise();
	const eol = r.pick(["\n", "\r\n"]);
	const text = lines.join("\n").replaceAll("\n", eol);
	return text && r.chance(0.7) ? text + eol : text;
}

// Applies one random edit, checks that nothing else moved, and returns its inverse.
function randomEdit(r, text) {
	const table = r.pick([[], ["t"], ["u v"], ["t", "sub"], ["n"], ["n", "m"]]);
	const path = [...table, r.pick(NAMES)];
	const raw = getTomlRaw(text, path);
	const value = r.pick(NEW_VALUES);
	const { text: next, containers } = setToml(text, path, value);
	const data = parse(next);
	assert.deepEqual(at(data, path), value);
	assert.deepEqual(without(data, path), without(parse(text), path));
	const undo = (now) =>
		raw === null
			? deleteToml(now, path, containers)
			: setToml(now, path, { tomlRaw: raw }).text;
	return { text: next, undo };
}

test("random edits undone in reverse order give back the original text", () => {
	const r = random(20261223);
	let edits = 0;
	for (let round = 0; round < 1000; round++) {
		const original = randomDocument(r);
		let text = original;
		const undo = [];
		for (let i = 0; i < 6; i++) {
			const edit = randomEdit(r, text);
			text = edit.text;
			undo.push(edit.undo);
		}
		if (tableText(text, ["srv"]) === null) {
			const before = text;
			text = replaceTable(text, ["srv"], 'command = "c"\n');
			undo.push((now) => replaceTable(now, ["srv"], null));
			assert.deepEqual(
				without(parse(text), ["srv"]),
				structuredClone(parse(before)),
			);
		}
		edits += undo.length;
		for (const inverse of undo.reverse()) text = inverse(text);
		assert.equal(text, original, `round ${round}`);
	}
	assert.ok(edits > 5000);
});

const SERVER = `a = 1

[s.x] # own
k = { "q r" = "1", n = 2, d.e = "3" }
[s.x.env]
A = "1"

[s.xx]
B = "2"

[[s.x.list]]
[other]
`;

test("the tables under a path are listed with what they hold", () => {
	const { tables, eol } = tablesUnder(SERVER, ["s", "x"]);
	assert.equal(eol, "\n");
	assert.deepEqual(
		tables.map(({ path, array }) => [path, array]),
		[
			[[], false],
			[["env"], false],
			[["list"], true],
		],
	);
	assert.equal(
		SERVER.slice(tables[0].start, tables[1].end),
		'[s.x] # own\nk = { "q r" = "1", n = 2, d.e = "3" }\n[s.x.env]\nA = "1"\n',
	);
	assert.deepEqual(tables[0].entries[0].pairs, [
		[["q r"], "1"],
		[["n"], 2],
		[["d", "e"], "3"],
	]);
	assert.deepEqual(tables[1].entries, [
		{ key: ["A"], value: "1", pairs: undefined, raw: '"1"' },
	]);
	assert.deepEqual(tablesUnder("", ["s", "x"]).tables, []);
});

// A server's tables with a numbered comment in each place that can have one, among the user's own, which
// can stand between them.
function randomServer(r, eol) {
	const lines = [];
	let count = 0;
	const comment = () => `# note ${count++}`;
	const after = () =>
		r.chance(0.4) ? `${r.pick([" ", "\t", ""])}${comment()}` : "";
	const above = () => {
		if (r.chance(0.3)) lines.push("");
		if (r.chance(0.4)) lines.push(`${r.pick(["", "  "])}${comment()}`);
	};
	const put = (line) => {
		above();
		lines.push(line + after());
	};
	const list = () =>
		r.chance(0.5) ? '["a"]' : `[ ${comment()}${eol}"a", ${comment()}${eol}]`;
	if (r.chance(0.5)) put("model = 1");
	put("[s.x]");
	for (const key of ["k", "l"]) if (r.chance(0.7)) put(`${key} = ${list()}`);
	for (const table of ["[mine]", "[s.x.env]", "[s.x.tools.t]", "[s.x.more]"]) {
		if (!r.chance(0.6)) continue;
		put(table);
		if (r.chance(0.7)) put('A = "1"');
	}
	above();
	return lines.join(eol) + r.pick(["", eol]);
}

test("no comment is lost or doubled when a server is taken out, changed or put back", () => {
	const r = random(20261225);
	const notes = (text) => (text.match(/# note \d+/g) ?? []).sort();
	const isOwned = ({ path }) => path.length === 0 || path[0] !== "tools";
	const rest = (text) => {
		const data = structuredClone(parse(text));
		for (const key of ["k", "l", "n", "env", "more"]) delete data.s?.x?.[key];
		return [data.model, data.mine, data.s?.x?.tools];
	};
	for (let round = 0; round < 2000; round++) {
		const eol = r.pick(["\n", "\r\n"]);
		const text = randomServer(r, eol);
		const what = JSON.stringify(text);
		const owned = tablesUnder(text, ["s", "x"]).tables.filter(isOwned);
		const tables = [
			{ path: ["s", "x"], pairs: r.pick([[["k", 1]], [["n", 1]], []]) },
			...(r.chance(0.5)
				? [{ path: ["s", "x", "env"], pairs: [["A", "2"]] }]
				: []),
		];
		const was = `[s.x] # was${eol}k = 0${eol}`;
		const all = notes(text);
		const results = [
			spliceTables(text, owned, null),
			rewriteTables(text, owned, tables, ""),
			putBackTables(text, owned, was),
		];
		for (const result of results) {
			assert.deepEqual(notes(result), all, what);
			assert.deepEqual(rest(result), rest(text), what);
		}
		assert.ok(results[2].includes(was), what);

		// What comes back later goes now, and what the text to put back has too does not come twice.
		const inside = owned.map(({ start, end }) => text.slice(start, end));
		const [one] = notes(inside.join(eol));
		if (!one) continue;
		const held = `[s.x] ${one}${eol}`;
		const gone = notes(rewriteTables(text, owned, tables, held));
		assert.deepEqual([...gone, one].sort(), all, what);
		assert.deepEqual(notes(putBackTables(text, owned, held)), all, what);
	}
});

test("a path that is not made of plain tables is refused", () => {
	for (const text of [
		"s.x.k = 1\n",
		"s = { x = {} }\n",
		"[s]\nx = 1\n",
		"[[s.x]]\n",
		"[s]\nx.k = 1\n",
	]) {
		assert.throws(() => tablesUnder(text, ["s", "x"]), SettingsError, text);
	}
});

test("splicing puts a text in as it is and takes its tables out again", () => {
	const block = tableBlock(
		[
			{ path: ["s", "x y"], pairs: [["k", ["1"]]] },
			{ path: ["s", "x y", "env"], pairs: [["A B", "c"]] },
		],
		"\n",
	);
	assert.equal(block, '[s."x y"]\nk = ["1"]\n\n[s."x y".env]\n"A B" = "c"\n');
	for (const text of ["", "a = 1\n", "a = 1", "[t]\r\nb = 2\r\n\n"]) {
		const added = spliceTables(text, [], block);
		const { tables } = tablesUnder(added, ["s", "x y"]);
		assert.equal(spliceTables(added, tables, null), text);
	}
	const text = "[s.x]\r\nk = 1\n\n[t]\n";
	const { tables } = tablesUnder(text, ["s", "x"]);
	assert.equal(
		spliceTables(text, tables, "[s.x]\r\nk = 2", { verbatim: true }),
		"[s.x]\r\nk = 2\r\n\n[t]\n",
	);
});
