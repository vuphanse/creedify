// Edits TOML text in place, because parsing and printing it again would drop the user's comments.
import { isDeepStrictEqual } from "node:util";
import { SettingsError } from "./json-settings.mjs";

const BOM = "\uFEFF";
const SPACE = /[ \t]*/y;
const FILLER = /(?:[ \t]|\r?\n|#[^\r\n]*)*/y;
const COMMENT = /#[^\r\n]*/y;
const NEWLINE = /\r?\n/y;
const BARE_KEY = /[A-Za-z0-9_-]+/y;
const BARE_VALUE = /[^\r\n#,\]}]*/y;
// Longest opening first, so that three quotes are not read as an empty string.
const STRINGS = [
	{
		quote: '"""',
		pattern: /"""((?:[^"\\]|\\[\s\S]|"{1,2}(?!"))*"{0,2})"""/y,
		escapes: true,
		multiline: true,
	},
	{
		quote: "'''",
		pattern: /'''((?:[^']|'{1,2}(?!'))*'{0,2})'''/y,
		multiline: true,
	},
	{
		quote: '"',
		pattern: /"([^"\\\r\n]*(?:\\.[^"\\\r\n]*)*)"/y,
		escapes: true,
	},
	{ quote: "'", pattern: /'([^'\r\n]*)'/y },
];
const ESCAPE =
	/\\(?:([ \t]*\r?\n[ \t\r\n]*)|u([0-9A-Fa-f]{4})|U([0-9A-Fa-f]{8})|([\s\S]))/g;
const ESCAPED = {
	b: "\b",
	t: "\t",
	n: "\n",
	f: "\f",
	r: "\r",
	'"': '"',
	"\\": "\\",
};
const INTEGER =
	/^(?:[+-]?(?:0|[1-9](?:_?\d)*)|0x[\da-fA-F](?:_?[\da-fA-F])*|0o[0-7](?:_?[0-7])*|0b[01](?:_?[01])*)$/;
const FLOAT =
	/^[+-]?(?:inf|nan|(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*(?:[eE][+-]?\d(?:_?\d)*)?|[eE][+-]?\d(?:_?\d)*))$/;
const DATE =
	/^(?:\d{4}-\d\d-\d\d(?:[Tt ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:[Zz]|[+-]\d\d:\d\d)?)?|\d\d:\d\d(?::\d\d(?:\.\d+)?)?)$/;

const matchAt = (pattern, text, at) => {
	pattern.lastIndex = at;
	return pattern.exec(text);
};
const skip = (pattern, text, at) =>
	matchAt(pattern, text, at) ? pattern.lastIndex : at;

const formatString = (value) =>
	JSON.stringify(value).replaceAll("\u007F", "\\u007F");
const formatKey = (key) => (/^[\w-]+$/.test(key) ? key : formatString(key));
const shown = (path) => path.map(formatKey).join(".");
const idOf = (path) => JSON.stringify(path);

function syntaxError(text, at, problem = "is not TOML that creedify can read") {
	const line = text.slice(0, at).split("\n").length;
	return new SettingsError(`line ${line} ${problem}`);
}

function unescape(text, at, body) {
	return body.replace(ESCAPE, (all, fold, short, long, single) => {
		if (fold !== undefined) return "";
		const hex = short ?? long;
		if (hex === undefined) {
			if (Object.hasOwn(ESCAPED, single)) return ESCAPED[single];
		} else {
			const code = Number.parseInt(hex, 16);
			if (code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)) {
				return String.fromCodePoint(code);
			}
		}
		throw syntaxError(text, at, "holds an escape that TOML does not have");
	});
}

// Null when no string starts at `at`.
function readString(text, at) {
	const form = STRINGS.find(({ quote }) => text.startsWith(quote, at));
	if (!form) return null;
	const match = matchAt(form.pattern, text, at);
	if (!match) throw syntaxError(text, at, "holds a string that is not closed");
	let value = match[1];
	if (form.multiline) value = value.replace(/^\r?\n/, "");
	if (form.escapes) value = unescape(text, at, value);
	return { end: form.pattern.lastIndex, value, multiline: !!form.multiline };
}

function readKey(text, at) {
	const keys = [];
	for (;;) {
		at = skip(SPACE, text, at);
		const string = readString(text, at);
		if (string && !string.multiline) {
			keys.push(string.value);
			at = string.end;
		} else {
			const bare = !string && matchAt(BARE_KEY, text, at);
			if (!bare) throw syntaxError(text, at);
			keys.push(bare[0]);
			at = BARE_KEY.lastIndex;
		}
		at = skip(SPACE, text, at);
		if (text[at] !== ".") return { keys, end: at };
		at++;
	}
}

function expect(text, at, wanted) {
	if (!text.startsWith(wanted, at)) throw syntaxError(text, at);
	return at + wanted.length;
}

// Reads the items between brackets, over as many lines as they take, and the comments among them.
function readItems(text, at, close, readItem) {
	const comments = [];
	const pass = (from) => {
		const end = skip(FILLER, text, from);
		comments.push(...(text.slice(from, end).match(/#[^\r\n]*/g) ?? []));
		return end;
	};
	at = pass(at + 1);
	while (text[at] !== close) {
		const item = readItem(at);
		comments.push(...(item.comments ?? []));
		at = pass(item.end);
		if (text[at] === ",") at = pass(at + 1);
		else if (text[at] !== close) throw syntaxError(text, at);
	}
	return { end: at + 1, comments };
}

// `value` is left undefined for what the module cannot write itself.
function readValue(text, at) {
	const string = readString(text, at);
	if (string) return string;
	if (text[at] === "[") {
		const items = [];
		const read = readItems(text, at, "]", (from) => {
			const item = readValue(text, from);
			items.push(item.value);
			return item;
		});
		const strings = items.every((item) => typeof item === "string");
		return { ...read, value: strings ? items : undefined };
	}
	if (text[at] === "{") {
		const pairs = [];
		const read = readItems(text, at, "}", (from) => {
			const key = readKey(text, from);
			const start = skip(SPACE, text, expect(text, key.end, "="));
			const item = readValue(text, start);
			pairs.push([key.keys, item.value]);
			return item;
		});
		return { ...read, inline: true, pairs };
	}
	const bare = matchAt(BARE_VALUE, text, at)[0].trimEnd();
	const end = at + bare.length;
	if (bare === "true" || bare === "false") {
		return { end, value: bare === "true" };
	}
	if (INTEGER.test(bare)) {
		const number = Number(bare.replaceAll("_", ""));
		// Adding zero turns -0 into 0.
		return {
			end,
			value: Number.isSafeInteger(number) ? number + 0 : undefined,
		};
	}
	if (FLOAT.test(bare) || DATE.test(bare)) return { end };
	throw syntaxError(text, at);
}

// The rest of a line after a header or a value.
function readLineEnd(text, at) {
	at = skip(SPACE, text, at);
	const comment = text[at] === "#" ? at : null;
	if (comment !== null) at = skip(COMMENT, text, at);
	const end = skip(NEWLINE, text, at);
	if (end === at && at < text.length) throw syntaxError(text, at);
	return { comment, end };
}

// What is defined at each path: a "value", a "table" under its own header, a table that a header
// only passes through ("implicit"), one made by dotted keys ("dotted") or an "array" of tables.
function define(doc, path, kind, at) {
	const id = idOf(path);
	const before = doc.defs.get(id);
	const allowed =
		before === undefined ||
		(kind === "array" && before === "array") ||
		(kind === "table" && before === "implicit") ||
		(kind === "dotted" && (before === "dotted" || before === "implicit"));
	if (!allowed) {
		throw syntaxError(doc.text, at, `defines ${shown(path)} twice`);
	}
	doc.defs.set(id, kind);
}

function definePassed(doc, path, from, kind, at) {
	for (let i = from; i < path.length; i++) {
		const prefix = path.slice(0, i);
		const before = doc.defs.get(idOf(prefix));
		if (kind === "dotted") define(doc, prefix, kind, at);
		else if (before === "value") {
			throw syntaxError(doc.text, at, `defines ${shown(prefix)} twice`);
		} else if (before === undefined) doc.defs.set(idOf(prefix), kind);
	}
}

// The next element of an array of tables may name everything the last one did.
function forgetBelow(doc, path) {
	const below = `${idOf(path).slice(0, -1)},`;
	for (const map of [doc.defs, doc.values]) {
		for (const id of map.keys()) if (id.startsWith(below)) map.delete(id);
	}
}

function readHeader(doc, start, at) {
	const { text } = doc;
	const array = text[at + 1] === "[";
	const close = array ? "]]" : "]";
	const key = readKey(text, at + close.length);
	const line = readLineEnd(text, expect(text, key.end, close));
	const path = key.keys;
	definePassed(doc, path, 1, "implicit", at);
	define(doc, path, array ? "array" : "table", at);
	if (array) forgetBelow(doc, path);
	doc.headers.push({ path, array, start, ...line });
	return line.end;
}

function readEntry(doc, start, at) {
	const { text } = doc;
	const key = readKey(text, at);
	const valueStart = skip(SPACE, text, expect(text, key.end, "="));
	const value = readValue(text, valueStart);
	const line = readLineEnd(text, value.end);
	const table = doc.headers.at(-1)?.path ?? [];
	const path = [...table, ...key.keys];
	definePassed(doc, path, table.length + 1, "dotted", at);
	define(doc, path, "value", at);
	const entry = {
		header: doc.headers.length - 1,
		key: key.keys,
		pairs: value.pairs,
		start,
		valueStart,
		valueEnd: value.end,
		value: value.value,
		inline: value.inline,
		inside: value.comments ?? [],
		...line,
	};
	doc.entries.push(entry);
	doc.values.set(idOf(path), entry);
	return line.end;
}

function scan(text) {
	const bom = text.startsWith(BOM) ? BOM.length : 0;
	const doc = {
		text,
		bom,
		eol: /\r?\n/.exec(text)?.[0] ?? "\n",
		headers: [],
		entries: [],
		comments: new Set(),
		defs: new Map(),
		values: new Map(),
	};
	let at = bom;
	while (at < text.length) {
		const start = at;
		at = skip(SPACE, text, at);
		if (text[at] === "[") at = readHeader(doc, start, at);
		else if (at < text.length && !"#\r\n".includes(text[at])) {
			at = readEntry(doc, start, at);
		} else {
			const line = readLineEnd(text, at);
			if (line.comment !== null) doc.comments.add(start);
			at = line.end;
		}
	}
	return doc;
}

function refusal(path, reason) {
	return new SettingsError(`${shown(path)} cannot be changed: ${reason}`);
}

// Refuses a path that leads through something that is not a table with a header of its own.
// Returns false when a plain value is in the way of a path that is only being read.
function walkTo(doc, path, writing) {
	for (let i = 1; i < path.length; i++) {
		const prefix = path.slice(0, i);
		const kind = doc.defs.get(idOf(prefix));
		if (kind === "array") {
			throw refusal(path, `${shown(prefix)} is an array of tables`);
		}
		if (kind === "value") {
			if (doc.values.get(idOf(prefix)).inline) {
				throw refusal(path, `${shown(prefix)} is an inline table`);
			}
			if (writing) {
				throw refusal(path, `${shown(prefix)} is a value, not a table`);
			}
			return false;
		}
		if (kind === "dotted" && writing) {
			throw refusal(path, `${shown(prefix)} is defined by dotted keys`);
		}
	}
	return true;
}

// The line that sets `path`, or undefined when nothing does.
function findEntry(doc, path, writing) {
	if (!walkTo(doc, path, writing)) return undefined;
	const kind = doc.defs.get(idOf(path));
	if (kind === undefined) return undefined;
	if (kind === "array") throw refusal(path, "it is an array of tables");
	if (kind !== "value") throw refusal(path, "it is a table");
	return doc.values.get(idOf(path));
}

const isRaw = (value) =>
	typeof value?.tomlRaw === "string" && Object.keys(value).length === 1;

// Text from a record goes into the file as it is, so it has to be exactly one value.
function isOneValue(text) {
	try {
		return readValue(text, 0).end === text.length;
	} catch (error) {
		if (error instanceof SettingsError) return false;
		throw error;
	}
}

function formatValue(value, path) {
	const isText = (item) => typeof item === "string" && item.isWellFormed();
	if (isText(value)) return formatString(value);
	if (typeof value === "boolean" || Number.isSafeInteger(value)) {
		return String(value);
	}
	if (Array.isArray(value) && value.every(isText)) {
		return `[${value.map(formatString).join(", ")}]`;
	}
	if (isRaw(value) && isOneValue(value.tomlRaw)) return value.tomlRaw;
	throw refusal(path, "creedify cannot write this kind of value in TOML");
}

export function getToml(text, path) {
	const entry = findEntry(scan(text), path, false);
	if (!entry) return { present: false };
	const value = entry.value ?? {
		tomlRaw: text.slice(entry.valueStart, entry.valueEnd),
	};
	return { present: true, value };
}

export function getTomlRaw(text, path) {
	const entry = findEntry(scan(text), path, false);
	return entry ? text.slice(entry.valueStart, entry.valueEnd) : null;
}

const endsWithNewline = (text) => text.endsWith("\n");
const trimNewline = (text) => text.replace(/\r?\n$/, "");

// Inserts whole lines where a line starts, or at the end. A file without a final newline stays so.
function insertLines(doc, at, lines) {
	const { text, eol } = doc;
	const whole = lines.map((line) => line + eol).join("");
	const unterminated = text.length > doc.bom && !endsWithNewline(text);
	if (at === text.length && unterminated) {
		return text + eol + trimNewline(whole);
	}
	return text.slice(0, at) + whole + text.slice(at);
}

function appendTable(doc, path, lines) {
	const separator = doc.text.length > doc.bom ? [""] : [];
	return insertLines(doc, doc.text.length, [
		...separator,
		`[${shown(path)}]`,
		...lines,
	]);
}

// Where the line before the one starting at `at` starts.
const lineBefore = (doc, at) =>
	Math.max(doc.bom, at < 2 ? 0 : doc.text.lastIndexOf("\n", at - 2) + 1);

// Takes the blank line above along, since a new table is written with one.
function withBlankAbove(doc, at) {
	const above = lineBefore(doc, at);
	return /^[ \t]*\r?\n$/.test(doc.text.slice(above, at)) ? above : at;
}

// Removes the lines from `start` to `end`; `kept` is a comment of the user's to leave there.
function cut(doc, start, end, kept = "") {
	const { text } = doc;
	const out = text.slice(0, start) + kept + text.slice(end);
	const atEnd = !kept && end === text.length && !endsWithNewline(text);
	return atEnd ? trimNewline(out) : out;
}

const commentOf = (doc, line) =>
	line.comment === null ? "" : doc.text.slice(line.comment, line.end);

function aboveComments(doc, at) {
	while (at > doc.bom && doc.comments.has(lineBefore(doc, at))) {
		at = lineBefore(doc, at);
	}
	return at;
}

const headerOf = (doc, path) =>
	doc.headers.findIndex(
		(header) => !header.array && isDeepStrictEqual(header.path, path),
	);

const entriesOf = (doc, header) =>
	doc.entries.filter((entry) => entry.header === header);

// Scanning the result is the last guard against writing a file that no longer reads.
function checked(text) {
	scan(text);
	return text;
}

function addKey(doc, path, value) {
	const line = `${formatKey(path.at(-1))} = ${value}`;
	const table = path.slice(0, -1);
	const header = table.length ? headerOf(doc, table) : -1;
	if (table.length && header === -1) {
		return { text: appendTable(doc, table, [line]), containers: [table] };
	}
	let at = entriesOf(doc, header).at(-1)?.end ?? doc.headers[header]?.end;
	const lines = [line];
	if (at === undefined && doc.headers.length) {
		at = aboveComments(doc, doc.headers[0].start);
		lines.push("");
	}
	return {
		text: insertLines(doc, at ?? doc.text.length, lines),
		containers: [],
	};
}

export function setToml(text, path, value) {
	const doc = scan(text);
	const entry = findEntry(doc, path, true);
	const formatted = formatValue(value, path);
	if (!entry) {
		const added = addKey(doc, path, formatted);
		return { ...added, text: checked(added.text) };
	}
	// Rewriting an equal value would only change how the user spelled it.
	if (isDeepStrictEqual(entry.value, value)) return { text, containers: [] };
	const next =
		text.slice(0, entry.valueStart) + formatted + text.slice(entry.valueEnd);
	return { text: checked(next), containers: [] };
}

function deleteEntry(doc, entry) {
	const kept = commentOf(doc, entry);
	let { end } = entry;
	// The only key above the first table was written with a blank line after it.
	const alone = entry.header === -1 && entriesOf(doc, -1).length === 1;
	if (!kept && alone && doc.headers.length) {
		end = skip(/[ \t]*\r?\n/y, doc.text, end);
	}
	return cut(doc, entry.start, end, kept);
}

// The text without the header of `table`, the same text when there is none, or null when the
// table holds a key.
function withoutEmptyTable(text, table) {
	const doc = scan(text);
	const index = headerOf(doc, table);
	if (index === -1) return text;
	if (entriesOf(doc, index).length) return null;
	const header = doc.headers[index];
	const kept = commentOf(doc, header);
	const start = kept ? header.start : withBlankAbove(doc, header.start);
	return cut(doc, start, header.end, kept);
}

export function deleteToml(text, path, containers) {
	const doc = scan(text);
	const entry = findEntry(doc, path, true);
	let next = entry ? deleteEntry(doc, entry) : text;
	for (const table of containers.toReversed()) {
		const without = withoutEmptyTable(next, table);
		if (without === null) break;
		next = without;
	}
	return checked(next);
}

// Removes each of `tables` that holds no key. They are all that were ever made in a file, so one
// that stays says nothing about the others.
export function pruneToml(text, tables) {
	let next = text;
	for (const table of tables.toSorted((a, b) => b.length - a.length)) {
		next = withoutEmptyTable(next, table) ?? next;
	}
	return checked(next);
}

// The same as `isEmptyJson`: `trim` would take a byte order mark for a blank.
export const isEmptyToml = (text) => /^[ \t\r\n]*$/.test(text);

// Whether the table has a header of its own, which is what `setToml` makes for one.
export const hasTable = (text, path) => headerOf(scan(text), path) !== -1;

// A table's header and its own lines, without its subtables or what follows its last key.
function findTable(text, path) {
	const doc = scan(text);
	if (!walkTo(doc, path, false)) {
		throw refusal(path, "something on the way to it is not a table");
	}
	const kind = doc.defs.get(idOf(path));
	if (kind === "value" || kind === "array" || kind === "dotted") {
		throw refusal(path, "it is not written as a table with its own header");
	}
	const index = headerOf(doc, path);
	if (index === -1) return { doc, header: null };
	const header = doc.headers[index];
	const bodyEnd = entriesOf(doc, index).at(-1)?.end ?? header.end;
	return { doc, header, bodyEnd };
}

export function tableText(text, path) {
	const { header, bodyEnd } = findTable(text, path);
	return header ? text.slice(header.end, bodyEnd) : null;
}

function bodyLines(path, body) {
	if (scan(body).headers.length) {
		throw refusal(path, "the new table holds a header of another one");
	}
	return body === "" ? [] : trimNewline(body).split(/\r?\n/);
}

export function replaceTable(text, path, body) {
	const { doc, header, bodyEnd } = findTable(text, path);
	if (body === null) {
		if (!header) return text;
		const kept = commentOf(doc, header);
		const start = kept ? header.start : withBlankAbove(doc, header.start);
		return checked(cut(doc, start, bodyEnd, kept));
	}
	const lines = bodyLines(path, body);
	if (!header) return checked(appendTable(doc, path, lines));
	let head = text.slice(0, header.end);
	if (lines.length && !endsWithNewline(head)) head += doc.eol;
	let next = head + lines.map((line) => line + doc.eol).join("");
	if (bodyEnd === text.length && !endsWithNewline(text)) {
		next = trimNewline(next);
	}
	return checked(next + text.slice(bodyEnd));
}

// Every table at or below `path`, in file order, its path given from there. A table runs from its
// header to its last key.
export function tablesUnder(text, path) {
	const doc = scan(text);
	// One key further, so that `path` itself has to be a table too.
	walkTo(doc, [...path, ""], true);
	const tables = doc.headers.flatMap((header, index) => {
		if (!isDeepStrictEqual(header.path.slice(0, path.length), path)) return [];
		const entries = entriesOf(doc, index);
		return [
			{
				index,
				path: header.path.slice(path.length),
				array: header.array,
				start: header.start,
				end: entries.at(-1)?.end ?? header.end,
				entries: entries.map((entry) => ({
					key: entry.key,
					value: entry.value,
					pairs: entry.pairs,
					raw: text.slice(entry.valueStart, entry.valueEnd),
				})),
			},
		];
	});
	return { eol: doc.eol, tables };
}

// The lines from `start` to `end` that hold nothing but a comment, as they are written.
const commentLines = (doc, start, end) =>
	[...doc.comments]
		.filter((at) => at >= start && at < end)
		.map((at) => matchAt(/[^\r\n]*/y, doc.text, at)[0]);

// The comment after a header or a value, with the space before it.
function commentAfter(doc, { comment, end }) {
	if (comment === null) return "";
	let start = comment;
	while (/[ \t]/.test(doc.text[start - 1])) start--;
	return trimNewline(doc.text.slice(start, end));
}

// How many of `tables` follow one another from the first on.
const runOf = (tables) => {
	const apart = tables.findIndex(
		({ index }, i) => index !== tables[0].index + i,
	);
	return apart === -1 ? tables.length : apart;
};

// The comments that go when something takes the place of `tables`, for each header and key by its id:
// those on the lines `above`, those `inside` the value and the one `after` it.
function commentsIn(doc, tables) {
	const run = runOf(tables);
	return tables.flatMap(({ index, start }, i) => {
		const header = doc.headers[index];
		let from = i > 0 && i < run ? tables[i - 1].end : start;
		return [header, ...entriesOf(doc, index)].map((line) => {
			const above = commentLines(doc, from, line.start);
			from = line.end;
			return {
				id: idOf([...header.path, ...(line.key ?? [])]),
				above,
				inside: line.inside ?? [],
				after: commentAfter(doc, line),
			};
		});
	});
}

// The same comments, each as a line of its own.
const asLines = (comments) =>
	comments.flatMap(({ above, inside, after }) => [
		...above,
		...inside,
		...(after ? [after.trimStart()] : []),
	]);

// Every comment in a text.
export function commentsOf(text) {
	const doc = scan(text);
	const lines = [...doc.headers, ...doc.entries];
	return [
		...commentLines(doc, 0, text.length),
		...lines.map((line) => commentAfter(doc, line)),
		...commentsInside(text),
	]
		.map((comment) => comment.trim())
		.filter(Boolean);
}

// Those between the brackets of a value, which have no place outside of it.
export const commentsInside = (text) =>
	scan(text).entries.flatMap(({ inside }) => inside);

// Tells of one comment after another whether it is new beside those of `known`. One that is there twice
// and in `known` once is new once.
export function newBeside(known) {
	const left = known.map((comment) => comment.trim());
	return (comment) => {
		const at = left.indexOf(comment.trim());
		if (at !== -1) left.splice(at, 1);
		return at === -1;
	};
}

// `comments` without the ones that `text` holds.
function notIn(text, comments) {
	const isNew = newBeside(commentsOf(text));
	return comments.map(({ id, above, inside, after }) => ({
		id,
		above: above.filter(isNew),
		inside: inside.filter(isNew),
		after: after && isNew(after) ? after : "",
	}));
}

// New tables as text, from `{ path, pairs }` for each. `comments` stay with their header or key. Those
// of a line that is gone come before the next one that is not, or at the end.
export function tableBlock(tables, eol, comments = []) {
	const ids = new Set(
		tables.flatMap(({ path, pairs }) => [
			idOf(path),
			...pairs.map(([key]) => idOf([...path, key])),
		]),
	);
	const placed = new Map();
	let loose = [];
	for (const comment of comments) {
		if (ids.has(comment.id)) {
			const above = [...loose, ...comment.above, ...comment.inside];
			placed.set(comment.id, { above, after: comment.after });
			loose = [];
		} else loose.push(...asLines([comment]));
	}
	const withComments = (path, line) => {
		const { above = [], after = "" } = placed.get(idOf(path)) ?? {};
		return [...above, line + after];
	};
	const blocks = tables.map(({ path, pairs }) => [
		...withComments(path, `[${shown(path)}]`),
		...pairs.flatMap(([key, value]) => {
			const at = [...path, key];
			return withComments(at, `${formatKey(key)} = ${formatValue(value, at)}`);
		}),
	]);
	blocks.at(-1).push(...loose);
	return blocks
		.map((lines) => lines.map((line) => line + eol).join(""))
		.join(eol);
}

// Ranges to remove for `tables`, each with the blank line above it, neighbours joined. With `keeps`,
// the comments in them are left as lines of their own, and the blank line above those too.
function rangesOf(doc, tables, keeps) {
	const ranges = [];
	for (const table of tables) {
		const { start, end } = table;
		const kept = keeps ? asLines(commentsIn(doc, [table])) : [];
		const from = kept.length ? start : withBlankAbove(doc, start);
		const last = ranges.at(-1);
		if (last?.end >= from) {
			last.end = end;
			last.kept.push(...kept);
		} else ranges.push({ start: from, end, kept });
	}
	return ranges;
}

// Puts new tables, as `tableBlock` takes them, in the place of `before`. The comments in those stay,
// except the ones that `returning` holds, a text that is to come back later.
export function rewriteTables(text, before, tables, returning) {
	const doc = scan(text);
	const comments = notIn(returning, commentsIn(doc, before));
	return spliceTables(text, before, tableBlock(tables, doc.eol, comments));
}

// Puts `block`, tables as they once were, in the place of `before`. The comments in those that the
// block does not have come above it.
export function putBackTables(text, before, block) {
	const doc = scan(text);
	const added = asLines(notIn(block, commentsIn(doc, before)));
	const above = added.map((line) => line + doc.eol).join("");
	return spliceTables(text, before, above + block, { verbatim: true });
}

// Puts `block` where `tables` begin, or at the end when there are none. It takes the place of the
// first of them and those that follow it directly, with all that lies between; the rest are
// removed. A null block removes them all, but not the comments in them. `verbatim` leaves the
// block's final newline alone; otherwise a file that ended without one still does.
export function spliceTables(text, tables, block, { verbatim = false } = {}) {
	const doc = scan(text);
	const terminated = text.length <= doc.bom || endsWithNewline(text);
	const trim = (out) => (terminated ? out : trimNewline(out));

	if (!tables.length) {
		if (block === null) return text;
		const separator = text.length > doc.bom ? doc.eol : "";
		const out = text + (terminated ? "" : doc.eol) + separator + block;
		return checked(verbatim ? out : trim(out));
	}

	const run = block === null ? 0 : runOf(tables);
	const cuts = rangesOf(doc, tables.slice(run), block === null);
	let at = run ? tables[run - 1].end : cuts[0].start;
	const head = text.slice(0, run ? tables[0].start : at);
	let tail = "";
	for (const { start, end, kept } of cuts) {
		tail += text.slice(at, start);
		tail += kept.map((line) => line + doc.eol).join("");
		at = end;
	}
	tail += text.slice(at);

	let middle = block ?? "";
	if (middle && tail && !endsWithNewline(middle)) middle += doc.eol;
	if (middle && !tail && !verbatim) middle = trim(middle);
	const out = head + middle + tail;
	return checked(cuts.at(-1)?.end === text.length ? trim(out) : out);
}
