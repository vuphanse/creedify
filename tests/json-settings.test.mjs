import assert from "node:assert/strict";
import { test } from "node:test";
import {
	addEntry,
	addHook,
	deleteAt,
	findHook,
	getAt,
	hasEntry,
	parseJson,
	printJson,
	removeEntry,
	removeHook,
	replaceHook,
	setAt,
	SettingsError,
} from "../src/json-settings.mjs";
import { random } from "./helpers/random.mjs";

const docOf = (data) => parseJson(JSON.stringify(data));

const ours = {
	event: "SessionStart",
	matcher: "",
	hook: { type: "command", command: "ai-cortex hook", timeout: 5 },
};
const ourGroup = { matcher: "", hooks: [ours.hook] };
const mine = {
	matcher: "startup",
	hooks: [{ type: "command", command: "echo mine" }],
};

const withHook = (hook, group = {}) =>
	docOf({ hooks: { SessionStart: [{ ...group, hooks: [hook] }] } });

const refuses = (work, pattern) =>
	assert.throws(work, (error) => {
		assert.ok(error instanceof SettingsError, String(error));
		assert.match(error.message, pattern);
		return true;
	});

test("a missing or blank file is an empty object with two spaces and a final newline", () => {
	for (const text of [null, "", " \n\t\n"]) {
		const doc = parseJson(text);
		assert.deepEqual(doc.data, {});
		setAt(doc, ["a", "b"], 1);
		assert.equal(printJson(doc), '{\n  "a": {\n    "b": 1\n  }\n}\n');
	}
});

test("printing keeps indentation, line endings, the final newline and a BOM", () => {
	for (const text of [
		'{\n\t"a": 1,\n\t"b": [\n\t\t"x"\n\t]\n}\n',
		'{\n    "a": 1\n}',
		'{\r\n  "a": 1\r\n}\r\n',
		'\uFEFF{\n  "a": 1\n}\n',
		'{"a":1,"b":{"c":[]}}',
		"{}\n",
	]) {
		assert.equal(printJson(parseJson(text)), text);
	}
});

test("invalid JSON and a top level that is not an object are refused", () => {
	refuses(() => parseJson("{ nope: 1 }"), /not valid JSON/);
	refuses(() => parseJson('{"a":1,}'), /not valid JSON/);
	for (const text of ["[]", "1", '"x"', "null", "true"]) {
		refuses(() => parseJson(text), /object/);
	}
});

test("a parse error does not quote the file", () => {
	// Node's message for this input repeats it, which it does not for most syntax errors.
	const text = '{"t": tk-ab}';
	assert.throws(() => JSON.parse(text), /tk-ab/);
	assert.throws(
		() => parseJson(text),
		(error) =>
			error instanceof SettingsError && !error.message.includes("tk-ab"),
	);
});

test("duplicate keys in one object are refused", () => {
	refuses(() => parseJson('{"a":1,"a":2}'), /"a" twice/);
	refuses(() => parseJson('{"x":[{"b":1,"\\u0062":2}]}'), /"b" twice/);
	assert.doesNotThrow(() =>
		parseJson('{"a":{"a":1},"b":[{"a":1},{"a":2}],"c":"\\"a\\":"}'),
	);
});

test("numbers that cannot be kept exactly are refused", () => {
	for (const number of [
		"9007199254740993",
		"1e400",
		"0.1000000000000000000001",
		"-0",
		"1e-400",
	]) {
		refuses(() => parseJson(`{"a":[${number}]}`), /number/);
	}
	for (const number of [
		"0",
		"0.0",
		"1.50",
		"1E3",
		"-2.5e-7",
		"9007199254740992",
		"1e21",
	]) {
		assert.doesNotThrow(() => parseJson(`{"a":${number}}`), number);
	}
});

test("__proto__ and constructor are plain data", () => {
	const text = '{\n  "__proto__": {\n    "a": 1\n  },\n  "constructor": 2\n}\n';
	const doc = parseJson(text);
	assert.equal(printJson(doc), text);
	assert.equal(getAt(doc, ["__proto__", "a"]).value, 1);
	assert.deepEqual(getAt(doc, ["toString"]), { present: false });

	const fresh = parseJson(null);
	assert.deepEqual(getAt(fresh, ["constructor", "name"]), { present: false });
	setAt(fresh, ["__proto__", "polluted"], true);
	setAt(fresh, ["constructor", "prototype", "polluted"], true);
	addEntry(fresh, ["x", "__proto__"], "y");
	assert.equal({}.polluted, undefined);
	assert.equal(Object.getPrototypeOf(fresh.data), Object.prototype);
	assert.equal(getAt(fresh, ["__proto__", "polluted"]).value, true);
	assert.ok(printJson(fresh).includes('"__proto__"'));
});

test("setAt touches only the named key", () => {
	const original = {
		env: { KEEP: "1", deep: { list: [1, { a: null }] } },
		permissions: { ask: ["a"] },
		model: "m",
	};
	const doc = docOf(original);
	for (const path of [
		["env", "NEW"],
		["env", "deep", "added"],
		["other", "nested", "key"],
	]) {
		const containers = setAt(doc, path, "v");
		assert.equal(getAt(doc, path).value, "v");
		assert.deepEqual(getAt(doc, ["env", "KEEP"]).value, "1");
		deleteAt(doc, path, containers);
		assert.deepEqual(doc.data, original);
	}
	assert.deepEqual(setAt(doc, ["other", "nested", "key"], 1), [
		["other"],
		["other", "nested"],
	]);
});

test("updating a key keeps its place", () => {
	const doc = docOf({ a: 1, b: 2, c: 3 });
	assert.deepEqual(setAt(doc, ["b"], { d: 4 }), []);
	assert.deepEqual(Object.keys(doc.data), ["a", "b", "c"]);
});

test("values going in and out are copies", () => {
	const doc = parseJson(null);
	const value = { list: ["a"] };
	setAt(doc, ["k"], value);
	value.list.push("b");
	getAt(doc, ["k"]).value.list.push("c");
	assert.deepEqual(doc.data, { k: { list: ["a"] } });
});

test("list and hook edits only append", () => {
	const doc = docOf({
		permissions: { ask: ["b", "a", "b"] },
		hooks: { SessionStart: [mine] },
	});
	assert.deepEqual(addEntry(doc, ["permissions", "ask"], "a"), []);
	assert.deepEqual(addEntry(doc, ["permissions", "ask"], "c"), []);
	assert.deepEqual(getAt(doc, ["permissions", "ask"]).value, [
		"b",
		"a",
		"b",
		"c",
	]);
	assert.deepEqual(addHook(doc, ours), []);
	assert.deepEqual(addHook(doc, ours), []);
	assert.deepEqual(getAt(doc, ["hooks", "SessionStart"]).value, [
		mine,
		ourGroup,
	]);
});

test("a hook without a matcher gets a group without one", () => {
	const doc = parseJson(null);
	addHook(doc, { event: "Stop", hook: ours.hook });
	assert.deepEqual(doc.data, { hooks: { Stop: [{ hooks: [ours.hook] }] } });
});

test("entries are compared by deep equality", () => {
	const doc = docOf({ l: [{ a: 1, b: 2 }] });
	assert.ok(hasEntry(doc, ["l"], { b: 2, a: 1 }));
	assert.ok(!hasEntry(doc, ["l"], { a: 1 }));
	assert.ok(!hasEntry(doc, ["missing"], "a"));
	addEntry(doc, ["l"], { b: 2, a: 1 });
	assert.equal(doc.data.l.length, 1);
	assert.equal(removeEntry(doc, ["l"], { a: 9 }), false);
	assert.equal(removeEntry(doc, ["l"], { b: 2, a: 1 }), true);
	assert.deepEqual(doc.data, { l: [] });
});

test("a hook is found by event, matcher and command, and compared whole", () => {
	const edited = { ...ours.hook, timeout: 99 };
	for (const group of [{}, { matcher: "" }, { matcher: "*" }]) {
		for (const matcher of [undefined, "", "*"]) {
			const found = findHook(withHook(edited, group), { ...ours, matcher });
			assert.deepEqual(found, { present: true, value: edited });
		}
	}
	const doc = withHook(edited);
	for (const other of [
		{ ...ours, event: "Stop" },
		{ ...ours, matcher: "startup" },
		{ ...ours, hook: { ...ours.hook, command: "else" } },
	]) {
		assert.deepEqual(findHook(doc, other), { present: false });
	}
	const before = structuredClone(doc.data);
	assert.deepEqual(addHook(doc, ours), []);
	assert.equal(removeHook(doc, ours), false);
	assert.deepEqual(doc.data, before);
});

test("of two hooks with one command, the equal one is found first", () => {
	const edited = { ...ours.hook, timeout: 99 };
	const doc = docOf({
		hooks: {
			SessionStart: [{ hooks: [edited] }, { hooks: [ours.hook] }],
		},
	});
	assert.deepEqual(findHook(doc, ours).value, ours.hook);
});

test("replaceHook changes the hook where it is", () => {
	const other = { type: "command", command: "other" };
	const doc = docOf({
		hooks: { SessionStart: [{ hooks: [ours.hook, other] }, mine] },
	});
	const newer = { ...ours.hook, timeout: 30 };
	assert.equal(replaceHook(doc, ours, newer), true);
	assert.deepEqual(doc.data.hooks.SessionStart, [
		{ hooks: [newer, other] },
		mine,
	]);
	assert.equal(replaceHook(doc, { ...ours, event: "Stop" }, newer), false);
});

test("removeHook takes only our hook out of a group the user added to", () => {
	const doc = parseJson(null);
	const containers = addHook(doc, ours);
	const theirs = { type: "command", command: "theirs" };
	doc.data.hooks.SessionStart[0].hooks.push(theirs);
	assert.equal(removeHook(doc, ours, containers), true);
	assert.deepEqual(doc.data, {
		hooks: { SessionStart: [{ matcher: "", hooks: [theirs] }] },
	});
});

test("an emptied group the user gave another field is kept", () => {
	const doc = withHook(ours.hook, { matcher: "", note: "mine" });
	assert.equal(removeHook(doc, ours), true);
	assert.deepEqual(doc.data.hooks.SessionStart, [
		{ matcher: "", note: "mine", hooks: [] },
	]);
});

test("a scalar where an object is needed is an error, not an overwrite", () => {
	const doc = docOf({ env: "x", l: {}, hooks: { SessionStart: "y" } });
	const before = structuredClone(doc.data);
	refuses(() => setAt(doc, ["env", "A"], "1"), /env/);
	refuses(() => addEntry(doc, ["env", "A"], "1"), /env/);
	refuses(() => addEntry(doc, ["l"], "1"), /l is not a list/);
	refuses(() => addHook(doc, ours), /hooks\.SessionStart/);
	refuses(() => hasEntry(doc, ["l"], "1"), /l is not a list/);
	refuses(() => addHook(docOf({ hooks: [] }), ours), /hooks/);
	assert.deepEqual(getAt(doc, ["env", "A"]), { present: false });
	assert.deepEqual(doc.data, before);
});

test("containers we created disappear when empty, the user's empty ones stay", () => {
	for (const original of [{}, { hooks: {} }, { env: {}, permissions: {} }]) {
		const doc = docOf(original);
		const keyMade = setAt(doc, ["env", "A"], "1");
		const listMade = addEntry(doc, ["permissions", "ask"], "a");
		const hookMade = addHook(doc, ours);
		assert.equal(removeHook(doc, ours, hookMade), true);
		assert.equal(removeEntry(doc, ["permissions", "ask"], "a", listMade), true);
		deleteAt(doc, ["env", "A"], keyMade);
		assert.deepEqual(doc.data, original);
	}
});

test("pruning stops at the first container that is not empty", () => {
	const doc = parseJson(null);
	const containers = setAt(doc, ["a", "b", "c"], 1);
	setAt(doc, ["a", "other"], 2);
	deleteAt(doc, ["a", "b", "c"], containers);
	assert.deepEqual(doc.data, { a: { other: 2 } });
});

const KEYS = ["a", "b", "env", "hooks", "__proto__", "x y"];
const SCALARS = ["s", "", 0, 1.5, true, false, null];

function randomValue(r, depth = 0) {
	if (depth > 2 || r.chance(0.5)) return r.pick(SCALARS);
	if (r.chance(0.3)) {
		return Array.from({ length: r.int(3) }, () => randomValue(r, depth + 1));
	}
	return JSON.parse(
		`{${Array.from({ length: r.int(3) }, (_, i) => `${JSON.stringify(KEYS[i])}:${JSON.stringify(randomValue(r, depth + 1))}`).join(",")}}`,
	);
}

// Applies one random edit and returns its inverse, or null when the document has no room for it.
function randomEdit(r, doc) {
	const path = Array.from({ length: 1 + r.int(3) }, () => r.pick(KEYS));
	const kind = r.pick(["key", "entry", "hook"]);
	try {
		if (kind === "key") {
			const prior = getAt(doc, path);
			const made = setAt(doc, path, randomValue(r));
			return () =>
				prior.present
					? setAt(doc, path, prior.value)
					: deleteAt(doc, path, made);
		}
		if (kind === "entry") {
			const entry = randomValue(r);
			if (hasEntry(doc, path, entry)) return null;
			const made = addEntry(doc, path, entry);
			return () => assert.ok(removeEntry(doc, path, entry, made));
		}
		const hook = {
			event: r.pick(["a", "Stop"]),
			matcher: r.pick([undefined, "", "Edit"]),
			hook: { type: "command", command: r.pick(["one", "two"]) },
		};
		if (findHook(doc, hook).present) return null;
		const made = addHook(doc, hook);
		return () => assert.ok(removeHook(doc, hook, made));
	} catch (error) {
		if (error instanceof SettingsError) return null;
		throw error;
	}
}

test("random edits undone in reverse order give back the original", () => {
	const r = random(20261223);
	let edits = 0;
	for (let round = 0; round < 500; round++) {
		const original = {};
		for (const key of KEYS) {
			if (r.chance(0.4)) {
				Object.defineProperty(original, key, {
					value: randomValue(r),
					enumerable: true,
					writable: true,
					configurable: true,
				});
			}
		}
		const text = `${JSON.stringify(original, null, "\t")}\n`;
		const doc = parseJson(text);
		const undo = [];
		for (let i = 0; i < 6; i++) {
			const inverse = randomEdit(r, doc);
			if (inverse) undo.push(inverse);
		}
		edits += undo.length;
		assert.doesNotThrow(() => parseJson(printJson(doc)));
		for (const inverse of undo.reverse()) inverse();
		assert.equal(printJson(doc), text, `round ${round}`);
	}
	assert.ok(edits > 1000, `only ${edits} edits were made`);
});
