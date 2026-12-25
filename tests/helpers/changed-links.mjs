// What every run has to do while an agent's instruction path leads to another file than the one that
// creedify last wrote its block to: leave both as they are, and name both.
import assert from "node:assert/strict";
import {
	lstatSync,
	readlinkSync,
	renameSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { BEGIN, END } from "../../src/preferences/block.mjs";

// What is at a path, with what tells that a file was written again.
function shotOf(s, file) {
	const path = s.path(file);
	const stat = lstatSync(path, { throwIfNoEntry: false, bigint: true });
	if (!stat) return "nothing";
	if (stat.isSymbolicLink()) return `link to ${readlinkSync(path)}`;
	return `${stat.ino} ${stat.mtimeNs} ${s.read(file)}`;
}

const outOf = ({ out, stdout, stderr }) => out ?? `${stdout}${stderr}`;

const heldLines = (run) =>
	outOf(run)
		.split("\n")
		.filter((line) => line.includes("creedify last wrote it to"));

// `at` is the path of the agent, `was` the file that has creedify's block, and `now` the one that the
// path leads to. `others` are the agents that are held back on a path that did not change.
export async function assertHeld(s, start, { at, was, now, others = [] }) {
	const shots = () => [was, now].map((file) => shotOf(s, file));
	const before = shots();
	const run = await start(s);
	assert.deepEqual(shots(), before);
	const lines = heldLines(run);
	// Once in the preview and once in the report.
	assert.ok([1, 2].includes(lines.length), outOf(run));
	for (const line of lines) {
		assert.ok(line.includes(`${tilde(at)}: the rules block:`), line);
		assert.ok(line.includes(`last wrote it to ${tilde(was)}, and`), line);
		assert.ok(line.includes(`and ${tilde(now)}`), line);
		const also = line.match(/another agent that reads one of them \((.*?)\)/);
		assert.deepEqual(also?.[1].split(", ") ?? [], others, line);
	}
	return run;
}

export const assertNoneHeld = (run) => assert.deepEqual(heldLines(run), []);

const tilde = (file) => `~/${file}`;

// A link in place of what is there, if anything.
export function linkTo(s, from, to) {
	rmSync(s.path(from), { force: true });
	symlinkSync(s.path(to), s.path(from));
}

export const move = (s, from, to) => renameSync(s.path(from), s.path(to));

// As a user deletes a block by hand, from its BEGIN line to its END line.
export function deleteBlock(s, file) {
	const lines = s.read(file).split("\n");
	const from = lines.findIndex((line) => line.includes(BEGIN));
	const to = lines.findIndex((line) => line.includes(END));
	assert.ok(from !== -1 && to > from, `no block in ${file}`);
	s.write(file, lines.toSpliced(from, to - from + 1).join("\n"));
}

// The block of one file as a user copies it into another one, below `text`.
export function copyBlock(s, from, to, text) {
	const held = s.read(from);
	s.write(to, `${text}${held.slice(held.indexOf(BEGIN))}`);
}
