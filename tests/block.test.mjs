import assert from "node:assert/strict";
import test from "node:test";
import {
	BEGIN,
	BlockError,
	END,
	readBlock,
	removeBlock,
	writeBlock,
} from "../src/preferences/block.mjs";

const BLOCK = `${BEGIN}\nbody\n${END}`;

test("writeBlock keeps every outside byte", () => {
	for (const text of ["", "a", "a\n", "a\n\n\n", "a\r\n", "\n# x  \n\n"]) {
		const w = writeBlock(text, "body");
		const b = readBlock(w.text);
		assert.equal(b.before, text + w.separator);
		assert.equal(removeBlock(w.text, w), text);
		assert.equal(w.text.split(BEGIN).length, 2);
	}
	for (const top of ["", "top", "top\n", "top\r\n\r\n"]) {
		for (const tail of ["", "\n", "\n  tail", "\r\ntail\n", "\n\n", "tail"]) {
			const w = writeBlock(`${top}${BEGIN}\nold\n${END}${tail}`, "new");
			assert.equal(w.text, `${top}${BEGIN}\nnew\n${END}${tail}`);
			assert.equal(removeBlock(w.text, w), top + tail);
		}
	}
});

test("removeBlock takes out one line break of an added block and no other whitespace", () => {
	const added = writeBlock(null, "body");
	for (const [above, below] of [
		["", ""],
		["\n", ""],
		["  \n", ""],
		["\t", ""],
		["\uFEFF", ""],
		["", "\n"],
		["", "\r\n"],
		["", " "],
	]) {
		const edited = `${above}${added.text}${below}`;
		assert.equal(removeBlock(edited, added), above + below);
	}
	// Not the one that was added.
	const replaced = added.text.replace(/\n$/, "\r\n");
	assert.equal(removeBlock(replaced, added), "\r\n");
});

test("removeBlock leaves every byte of a text that was put above an added block", () => {
	for (const text of ["", "a", "a\n", "a\r\n", "a\n\n"]) {
		const w = writeBlock(text, "body");
		const ends = ["", "\n", "\r\n", "\n\n", "\r\n\r\n"];
		for (const added of [
			...ends.map((end) => `x${end}`),
			"\n",
			"\n\n",
			"a\n\n",
		]) {
			const edited = w.text.replace(BEGIN, added + BEGIN);
			assert.equal(
				removeBlock(edited, w),
				text + w.separator + added,
				JSON.stringify([text, added]),
			);
		}
		// Elsewhere above the block, where its own line breaks are still next to it.
		const top = `x\n${w.text}`;
		assert.equal(removeBlock(top, w), `x\n${text}${w.separator}`);
	}
});

test("removeBlock takes no other line break where the one it added is gone", () => {
	for (const text of ["a\n", "a\r\n"]) {
		const added = writeBlock(text, "body");
		assert.equal(removeBlock(`${text}${BLOCK}\n`, added), text);
	}
});

test("removeBlock takes no line break above a block when it is not known what stood there", () => {
	for (const text of ["", "a", "a\n", "a\n\n"]) {
		const { text: added, separator } = writeBlock(text, "body");
		assert.equal(removeBlock(added, { separator }), text + separator);
	}
});

test("broken markers are refused", () => {
	const broken = {
		"begin only": `a\n${BEGIN}\nb\n`,
		"end only": `a\n${END}\nb\n`,
		"end before begin": `${END}\nx\n${BEGIN}\n`,
		"two blocks": `${BLOCK}\n${BLOCK}\n`,
	};
	for (const [name, text] of Object.entries(broken)) {
		assert.throws(() => readBlock(text), BlockError, name);
		assert.throws(() => writeBlock(text, "new"), BlockError, name);
		assert.throws(() => removeBlock(text, ""), BlockError, name);
	}
});

test("writeBlock leaves one blank line above an appended block", () => {
	const separators = [
		["", ""],
		["\n", ""],
		["a", "\n\n"],
		["a\n", "\n"],
		["a\r\n", "\n"],
		["a\n\n", ""],
		["a\r\n\r\n", ""],
	];
	for (const [text, separator] of separators) {
		assert.equal(
			writeBlock(text, "body").separator,
			separator,
			JSON.stringify(text),
		);
	}
});

test("writeBlock starts a missing file with the block alone", () => {
	const { text, separator } = writeBlock(null, "body");
	assert.deepEqual([text, separator], [`${BLOCK}\n`, ""]);
});

test("readBlock returns the body, or null without markers", () => {
	assert.equal(readBlock("plain text\n"), null);
	assert.deepEqual(readBlock(`a\n${BEGIN}\none\ntwo\n${END}\nz`), {
		before: "a\n",
		body: "one\ntwo",
		after: "\nz",
	});
});

test("removeBlock keeps text added after the block on its own lines", () => {
	const w = writeBlock("a", "body");
	assert.equal(removeBlock(`${w.text}b\n`, w), "a\nb\n");
});

test("removeBlock leaves text without a block as it is", () => {
	assert.equal(removeBlock("a\n\n", writeBlock("a\n", "body")), "a\n\n");
});

test("writeBlock refuses a body that holds a marker", () => {
	for (const marker of [BEGIN, END]) {
		assert.throws(() => writeBlock("", `quoting ${marker}`), BlockError);
	}
});
