import { isDeepStrictEqual } from "node:util";

export class SettingsError extends Error {
	name = "SettingsError";
}

// Claude Code reads an absent matcher, "" and "*" all as "every tool".
export const matcherKey = (matcher) => (matcher === "*" ? "" : (matcher ?? ""));

const BOM = "\uFEFF";
// Only what tells keys and numbers apart; the text is already known to be valid JSON.
const TOKEN = /"[^"\\]*(?:\\.[^"\\]*)*"|-?\d[\d.eE+-]*|[{}[\]:]/g;

// One spelling for each number, so that two texts of the same value compare equal.
function decimal(text) {
	const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(text);
	if (!match) return null;
	const [, sign, whole, fraction = "", power = "0"] = match;
	let digits = `${whole}${fraction}`.replace(/^0+/, "");
	let exponent = Number(power) - fraction.length;
	while (digits.endsWith("0")) {
		digits = digits.slice(0, -1);
		exponent++;
	}
	return digits ? `${sign}${digits}e${exponent}` : `${sign}0`;
}

// Parsing keeps the last of two equal keys and rounds long numbers, and printing would make that permanent.
function refuseLoss(text) {
	const open = [];
	let string = null;
	for (const [token] of text.matchAll(TOKEN)) {
		if (token === ":") {
			const key = JSON.parse(string);
			const keys = open.at(-1);
			if (keys.has(key)) {
				throw new SettingsError(
					`holds the key ${JSON.stringify(key)} twice in one object`,
				);
			}
			keys.add(key);
		} else if (token === "{") open.push(new Set());
		else if (token === "[") open.push(null);
		else if (token === "}" || token === "]") open.pop();
		else if (token.startsWith('"')) string = token;
		else if (decimal(token) !== decimal(JSON.stringify(Number(token)))) {
			throw new SettingsError(
				"holds a number that cannot be written back exactly",
			);
		}
	}
}

const isObject = (value) =>
	value !== null && typeof value === "object" && !Array.isArray(value);

export function parseJson(text) {
	const given = text ?? "";
	const bom = given.startsWith(BOM) ? BOM : "";
	const body = given.slice(bom.length);
	const eol = body.includes("\r\n") ? "\r\n" : "\n";
	if (!body.trim()) {
		return { data: {}, bom, eol, indent: "  ", newline: eol };
	}
	let data;
	try {
		data = JSON.parse(body);
	} catch {
		// The parser's message quotes the file, which may hold a token.
		throw new SettingsError("is not valid JSON");
	}
	if (!isObject(data)) {
		throw new SettingsError("does not hold an object at its top level");
	}
	refuseLoss(body);
	const indented = /\n([ \t]+)\S/.exec(body)?.[1];
	const oneLine = !body.trim().includes("\n") && Object.keys(data).length > 0;
	return {
		data,
		bom,
		eol,
		indent: indented ?? (oneLine ? "" : "  "),
		newline: body.endsWith("\n") ? eol : "",
	};
}

export function printJson({ data, bom, eol, indent, newline }) {
	const text = JSON.stringify(data, null, indent).replaceAll("\n", eol);
	return `${bom}${text}${newline}`;
}

// Whether a file has nothing in it. creedify writes no byte order mark, so one is the user's.
export const isEmptyJson = ({ data, bom }) =>
	!bom && Object.keys(data).length === 0;

const read = (holder, key) =>
	Object.hasOwn(holder, key) ? holder[key] : undefined;

// Plain assignment to "__proto__" would set the prototype instead of a key.
function write(holder, key, value) {
	Object.defineProperty(holder, key, {
		value,
		enumerable: true,
		writable: true,
		configurable: true,
	});
}

const shown = (path) => path.join(".");

function lookup(doc, path) {
	let value = doc.data;
	for (const key of path) {
		if (!isObject(value)) return undefined;
		value = read(value, key);
	}
	return value;
}

export function getAt(doc, path) {
	const value = lookup(doc, path);
	return value === undefined
		? { present: false }
		: { present: true, value: structuredClone(value) };
}

// The object that holds the last key of `path`; each one that had to be made is added to `made`.
function holderOf(doc, path, made) {
	let holder = doc.data;
	for (let i = 0; i < path.length - 1; i++) {
		let next = read(holder, path[i]);
		if (next === undefined) {
			next = {};
			write(holder, path[i], next);
			made.push(path.slice(0, i + 1));
		} else if (!isObject(next)) {
			throw new SettingsError(
				`${shown(path.slice(0, i + 1))} is not an object, so ${shown(path)} cannot be set`,
			);
		}
		holder = next;
	}
	return holder;
}

export function setAt(doc, path, value) {
	const made = [];
	write(holderOf(doc, path, made), path.at(-1), structuredClone(value));
	return made;
}

const isEmpty = (value) =>
	value !== null &&
	typeof value === "object" &&
	Object.keys(value).length === 0;

function prune(doc, containers) {
	for (const path of containers.toReversed()) {
		const value = lookup(doc, path);
		if (value === undefined) continue;
		if (!isEmpty(value)) return;
		delete lookup(doc, path.slice(0, -1))[path.at(-1)];
	}
}

// Deletes each of `containers` that is empty. Unlike the pruning after one deletion, these need
// not lead to one another: they are all that were ever made in a file.
export function pruneEmpty(doc, containers) {
	for (const path of containers.toSorted((a, b) => b.length - a.length)) {
		const value = lookup(doc, path);
		if (value !== undefined && isEmpty(value)) {
			delete lookup(doc, path.slice(0, -1))[path.at(-1)];
		}
	}
}

export function deleteAt(doc, path, containers) {
	const holder = lookup(doc, path.slice(0, -1));
	if (isObject(holder) && Object.hasOwn(holder, path.at(-1))) {
		delete holder[path.at(-1)];
	}
	prune(doc, containers);
}

function listAt(doc, path) {
	const list = lookup(doc, path);
	if (list !== undefined && !Array.isArray(list)) {
		throw new SettingsError(`${shown(path)} is not a list`);
	}
	return list;
}

const holds = (list, entry) =>
	list.some((item) => isDeepStrictEqual(item, entry));

export const hasEntry = (doc, path, entry) =>
	holds(listAt(doc, path) ?? [], entry);

// The list at `path`, made if it is missing.
function makeList(doc, path, made) {
	const holder = holderOf(doc, path, made);
	let list = listAt(doc, path);
	if (list === undefined) {
		list = [];
		write(holder, path.at(-1), list);
		made.push([...path]);
	}
	return list;
}

export function addEntry(doc, path, entry) {
	const made = [];
	const list = makeList(doc, path, made);
	if (!holds(list, entry)) list.push(structuredClone(entry));
	return made;
}

export function removeEntry(doc, path, entry, containers = []) {
	const list = listAt(doc, path) ?? [];
	const at = list.findLastIndex((item) => isDeepStrictEqual(item, entry));
	if (at === -1) return false;
	list.splice(at, 1);
	prune(doc, containers);
	return true;
}

const eventPath = ({ event }) => ["hooks", event];

// Every hook that Claude Code would take for this one, with where it sits.
function matches(doc, h) {
	const groups = lookup(doc, eventPath(h));
	if (!Array.isArray(groups)) return [];
	return groups.flatMap((group) => {
		if (!isObject(group) || !Array.isArray(group.hooks)) return [];
		if (matcherKey(group.matcher) !== matcherKey(h.matcher)) return [];
		return group.hooks.flatMap((hook, index) =>
			isObject(hook) && hook.command === h.hook.command
				? [{ groups, group, index, hook }]
				: [],
		);
	});
}

function bestMatch(doc, h) {
	const found = matches(doc, h);
	return found.find(({ hook }) => isDeepStrictEqual(hook, h.hook)) ?? found[0];
}

export function findHook(doc, h) {
	const found = bestMatch(doc, h);
	return found
		? { present: true, value: structuredClone(found.hook) }
		: { present: false };
}

export function addHook(doc, h) {
	const made = [];
	if (matches(doc, h).length) return made;
	const group = { hooks: [structuredClone(h.hook)] };
	makeList(doc, eventPath(h), made).push(
		h.matcher === undefined ? group : { matcher: h.matcher, ...group },
	);
	return made;
}

export function replaceHook(doc, h, newHook) {
	const found = bestMatch(doc, h);
	if (!found) return false;
	found.group.hooks[found.index] = structuredClone(newHook);
	return true;
}

// A group with a field of the user's own is theirs to delete.
const isSpent = (group) =>
	group.hooks.length === 0 &&
	Object.keys(group).every((key) => key === "matcher" || key === "hooks");

export function removeHook(doc, h, containers = []) {
	const found = matches(doc, h).findLast(({ hook }) =>
		isDeepStrictEqual(hook, h.hook),
	);
	if (!found) return false;
	const { groups, group, index } = found;
	group.hooks.splice(index, 1);
	if (isSpent(group)) groups.splice(groups.indexOf(group), 1);
	prune(doc, containers);
	return true;
}
