// JSON of a file whose content must not get into a message, whatever turns out to be in it.
const SPACE = /[ \t\n\r]*/y;
const STRING = /"(?:[^"\\\p{Cc}]|\\(?:["\\/bfnrt]|u[\dA-Fa-f]{4}))*"/uy;
const WORD = /true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

export class JsonTextError extends Error {
	name = "JsonTextError";
}

// How far `text` is JSON. The parser's own message quotes the text, and often does not say where.
function reach(text) {
	let at = 0;
	const pass = (pattern) => {
		pattern.lastIndex = at;
		const found = pattern.test(text);
		if (found) at = pattern.lastIndex;
		return found;
	};
	const take = (char) => {
		pass(SPACE);
		if (text[at] !== char) return false;
		at++;
		return true;
	};
	const items = (item, end) => {
		if (take(end)) return true;
		do {
			if (!item()) return false;
		} while (take(","));
		return take(end);
	};
	const string = () => pass(SPACE) && pass(STRING);
	const pair = () => string() && take(":") && value();
	const value = () => {
		if (take("{")) return items(pair, "}");
		if (take("[")) return items(value, "]");
		return string() || pass(WORD);
	};
	value();
	pass(SPACE);
	return at;
}

export function parseJsonText(text) {
	try {
		return JSON.parse(text);
	} catch {
		const lines = text.slice(0, reach(text)).split("\n");
		throw new JsonTextError(
			`is not valid JSON at line ${lines.length}, column ${lines.at(-1).length + 1}`,
		);
	}
}
