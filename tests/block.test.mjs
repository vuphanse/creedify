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
		assert.equal(removeBlock(w.text, w.separator), text);
		assert.equal(w.text.split(BEGIN).length, 2);
	}
	const w = writeBlock(`top\n${BEGIN}\nold\n${END}\n  tail`, "new");
	assert.equal(w.text, `top\n${BEGIN}\nnew\n${END}\n  tail`);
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
	assert.deepEqual(writeBlock(null, "body"), {
		text: `${BLOCK}\n`,
		separator: "",
	});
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
	assert.equal(removeBlock(`${w.text}b\n`, w.separator), "a\nb\n");
});

test("removeBlock leaves text without a block as it is", () => {
	assert.equal(removeBlock("a\n\n", "\n"), "a\n\n");
});

test("writeBlock refuses a body that holds a marker", () => {
	for (const marker of [BEGIN, END]) {
		assert.throws(() => writeBlock("", `quoting ${marker}`), BlockError);
	}
});
