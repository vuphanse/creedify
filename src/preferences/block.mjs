export const BEGIN =
	"<!-- BEGIN PERSONAL-PREFERENCES (generated — do not edit manually) -->";
export const END = "<!-- END PERSONAL-PREFERENCES -->";

export class BlockError extends Error {
	name = "BlockError";
}

// A block with a marker in its body could be neither read nor written again.
export const holdsMarker = (text) => text.includes(BEGIN) || text.includes(END);

const count = (text, marker) => text.split(marker).length - 1;

export function readBlock(text) {
	const begins = count(text, BEGIN);
	const ends = count(text, END);
	if (!begins && !ends) return null;
	if (begins !== 1 || ends !== 1) {
		throw new BlockError(
			`expected one begin and one end marker, found ${begins} and ${ends}`,
		);
	}
	const start = text.indexOf(BEGIN);
	const end = text.indexOf(END);
	if (end < start) {
		throw new BlockError("the end marker comes before the begin marker");
	}
	return {
		before: text.slice(0, start),
		body: text
			.slice(start + BEGIN.length, end)
			.replace(/^\r?\n/, "")
			.replace(/\r?\n$/, ""),
		after: text.slice(end + END.length),
	};
}

// The shortest addition that leaves one blank line above the block.
function separatorFor(text) {
	if (text === "" || /(^|\n)\r?\n$/.test(text)) return "";
	return text.endsWith("\n") ? "\n" : "\n\n";
}

// `separator` is what this call added above the block, which can be nothing. A block that replaces
// another has none: the line breaks around it, also the one after it, were there before.
export function writeBlock(text, body) {
	if (holdsMarker(body)) {
		throw new BlockError("the new block body holds a block marker");
	}
	const block = `${BEGIN}\n${body}\n${END}`;
	const current = text ?? "";
	const found = readBlock(current);
	if (found) return { text: found.before + block + found.after };
	const separator = separatorFor(current);
	return { text: `${current}${separator}${block}\n`, separator };
}

// `separator` is what `writeBlock` gave for the block when it was first written.
export function removeBlock(text, separator) {
	const found = readBlock(text);
	if (!found) return text;
	if (separator === undefined) return found.before + found.after;
	const tail = found.after.replace(/^\r?\n/, "");
	// A separator ends in a blank line. Without one there, the last line break is the user's.
	let head = found.before.endsWith("\n\n")
		? found.before.slice(0, found.before.length - separator.length)
		: found.before;
	// Text added below the block must not run on from the last line above it.
	if (tail && head && !head.endsWith("\n")) head += "\n";
	return head + tail;
}
