import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { createTerminalPrompter } from "../src/prompt.mjs";
import { moduleUrl, startModule } from "./helpers/module-child.mjs";

const UP = "\x1b[A";
const DOWN = "\x1b[B";
const ENTER = "\r";
const SHOW_CURSOR = "\x1b[?25h";
const HIDE_CURSOR = "\x1b[?25l";

function terminal() {
	const input = new PassThrough();
	const output = new PassThrough();
	input.isTTY = output.isTTY = true;
	input.raw = false;
	input.setRawMode = (on) => (input.raw = on);
	let written = "";
	output.on("data", (chunk) => (written += chunk));
	return {
		input,
		output,
		prompter: createTerminalPrompter(input, output),
		written: () => written,
		press: (...keys) => keys.forEach((key) => input.write(key)),
		assertRestored() {
			assert.equal(input.raw, false);
			assert.ok(written.lastIndexOf(SHOW_CURSOR) > -1);
			assert.ok(
				written.lastIndexOf(SHOW_CURSOR) > written.lastIndexOf(HIDE_CURSOR),
			);
			assert.equal(input.listenerCount("keypress"), 0);
		},
	};
}

const list = {
	name: "parts",
	title: "Parts to set up",
	items: [
		{ id: "a", label: "Alpha", ticked: true },
		{ id: "b", label: "Beta", ticked: false },
		{ id: "c", label: "Gamma", ticked: true },
	],
};

test("checklist toggles with space, moves with arrows, accepts with enter", async () => {
	const t = terminal();
	const picked = t.prompter.checklist(list);
	assert.equal(t.input.raw, true);
	for (const text of [
		"Parts to set up",
		"Alpha",
		"Beta",
		"Gamma",
		"[x]",
		"[ ]",
	])
		assert.ok(t.written().includes(text), text);
	t.press(" ", DOWN, " ", DOWN, DOWN, UP, UP, "z", ENTER);
	assert.deepEqual(await picked, ["b", "c"]);
	t.assertRestored();
	assert.ok(list.items[0].ticked, "the caller's items are not changed");

	const wrapped = t.prompter.checklist(list);
	t.press(UP, " ", ENTER);
	assert.deepEqual(await wrapped, ["a"]);
	t.assertRestored();
});

test("a redraw moves up over the rows the last one took", async () => {
	const t = terminal();
	t.output.columns = 10;
	const picked = t.prompter.checklist({
		name: "n",
		title: "T",
		items: [{ id: "a", label: "x".repeat(20), ticked: false }],
	});
	const before = t.written().length;
	t.press(" ");
	// "> [ ] " and twenty more take three rows of ten, the title one, the hint the rest.
	const redraw = t.written().slice(before);
	assert.ok(redraw.startsWith("\x1b["), redraw);
	const up = parseInt(redraw.slice(2), 10);
	const rows = t
		.written()
		.slice(0, before)
		.replace(HIDE_CURSOR, "")
		.split("\n")
		.slice(0, -1)
		.reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / 10)), 0);
	assert.equal(up, rows);
	t.press(ENTER);
	await picked;
});

const question = (type, ids) => ({
	id: `${type}:claude:x`,
	type,
	part: "p",
	target: "claude",
	text: "What about x?",
	options: ids.map((id) => ({ id, label: `Label ${id}` })),
});

test("choose starts on the option that leaves things alone", async () => {
	const t = terminal();
	for (const [type, ids, safe] of [
		["skill", ["replace", "skip"], "skip"],
		["key", ["theirs", "ours"], "theirs"],
		["cli", ["yes", "no"], "no"],
	]) {
		const picked = t.prompter.choose(question(type, ids));
		t.press(ENTER);
		assert.equal(await picked, safe);
	}
	assert.ok(t.written().includes("What about x?"));
	assert.ok(t.written().includes("Label replace"));

	const moved = t.prompter.choose(question("skill", ["replace", "skip"]));
	t.press(UP, ENTER);
	assert.equal(await moved, "replace");
	const round = t.prompter.choose(question("skill", ["replace", "skip"]));
	t.press(DOWN, ENTER);
	assert.equal(await round, "replace");
	t.assertRestored();
});

test("confirm says yes only to y", async () => {
	const t = terminal();
	for (const [keys, answer] of [
		[["y"], true],
		[["Y"], true],
		[["n"], false],
		[[ENTER], false],
		[["\x1b\x1b"], false],
		[["q", "y"], true],
	]) {
		const picked = t.prompter.confirm("Apply these changes?");
		t.press(...keys);
		assert.equal(await picked, answer, JSON.stringify(keys));
		t.assertRestored();
	}
	assert.ok(t.written().includes("Apply these changes? [y/N]"));
});

test("a failing or closing terminal is restored", async () => {
	const t = terminal();
	const failing = t.prompter.checklist(list);
	const write = t.output.write.bind(t.output);
	t.output.write = (text) => {
		if (text.includes("Alpha")) throw new Error("broken output");
		return write(text);
	};
	t.press(" ");
	await assert.rejects(failing, /broken output/);
	t.assertRestored();

	await assert.rejects(t.prompter.checklist(list), /broken output/);
	t.assertRestored();

	t.output.write = write;
	const closed = t.prompter.confirm("Apply?");
	t.input.end();
	await assert.rejects(closed, /closed/);
	t.assertRestored();
});

// A prompt left open in a process of its own, with what reaches the terminal reported on stderr.
const prompting = (then) => `
import { PassThrough } from "node:stream";
import { createContext } from ${JSON.stringify(moduleUrl("src/context.mjs"))};
import { createTerminalPrompter } from ${JSON.stringify(moduleUrl("src/prompt.mjs"))};
const ctx = createContext({ home: "/nowhere", env: process.env, repoRoot: "/r" });
const input = new PassThrough();
input.setRawMode = (on) => process.stderr.write("raw=" + on + ";");
const output = new PassThrough();
output.on("data", (chunk) => process.stderr.write(String(chunk)));
process.stdout.write(ctx.tmp() + "\\n");
createTerminalPrompter(input, output).checklist({ name: "n", title: "T", items: [] });
${then}
`;

async function assertPromptEnds(then, code, stop) {
	const run = startModule(prompting(then));
	const tmp = await run.firstLine;
	stop?.(run.child);
	const result = await run.done;
	assert.equal(result.code, code, result.stderr);
	assert.ok(result.stderr.includes("raw=false;"), result.stderr);
	assert.ok(
		result.stderr.lastIndexOf(SHOW_CURSOR) >
			result.stderr.lastIndexOf(HIDE_CURSOR),
	);
	assert.ok(!existsSync(tmp));
}

test("ctrl-c in a prompt restores the terminal and exits 130", () =>
	assertPromptEnds(`input.write("\\x03");`, 130));

test("a signal during a prompt restores the terminal", () =>
	assertPromptEnds("setInterval(() => {}, 1000);", 143, (child) =>
		setTimeout(() => child.kill("SIGTERM"), 100),
	));
