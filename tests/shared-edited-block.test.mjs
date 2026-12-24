// A rules block that the user edited in a file two agents share by a link, and that one agent takes
// over from the other with the answer "keep yours": the edit outlives every later run.
import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { test } from "node:test";
import { items, questions } from "./helpers/install.mjs";
import { runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { memorize, render } from "./helpers/scripts.mjs";

const FILES = { claude: ".claude/CLAUDE.md", codex: ".codex/AGENTS.md" };
const PAIRS = [
	["claude", "codex"],
	["codex", "claude"],
];
const KEEP = {
	[`block:claude:${FILES.claude}`]: "theirs",
	[`block:codex:${FILES.codex}`]: "theirs",
};
const blocks = (s) => items(s, "block");
const recorded = (s) => blocks(s).map((item) => item.target);
const forAgents = (targets) => ["--parts", "fx-rules", "--targets", targets];

// How the block goes from the agent `from` to `to`, while the user keeps the edit.
const TAKEOVERS = {
	"in one run": async (s, from, to) => {
		const run = await runOk(s, [], { ...KEEP, targets: [to] });
		assert.equal(questions(run).length, 1);
	},
	"by joining first": async (s, from, to) => {
		await runOk(s, forAgents(to), KEEP);
		assert.deepEqual(recorded(s).sort(), ["claude", "codex"]);
		await runOk(s, [], { ...KEEP, targets: [to] });
	},
	"by joining both first": async (s, from, to) => {
		await runOk(s, forAgents("claude,codex"), KEEP);
		await runOk(s, [], { ...KEEP, targets: [to] });
	},
	"by joining first under --yes": async (s, from, to) => {
		await runOk(s, [...forAgents(to), "--yes"]);
		await runOk(s, [], { ...KEEP, targets: [to] });
	},
	"under --yes, by its definition": async (s, from, to) => {
		s.editPart("fx-rules", (part) => (part.targets = [to]));
		await runOk(s, ["--targets", "claude,codex", "--yes"]);
	},
};

async function takenOver(how, [from, to], text = "orig\n") {
	const s = sandbox();
	if (text !== null) s.write(FILES.claude, text);
	symlinkSync(s.path(FILES.claude), s.path(FILES.codex));
	await runOk(s, [...forAgents(from), "--yes"]);
	const [old] = blocks(s);
	const block = s.read(FILES.claude);
	const edited = block.replace("### ", "BY HAND\n\n### ");
	s.write(FILES.claude, edited);
	await TAKEOVERS[how](s, from, to);
	assert.equal(s.read(FILES.claude), edited);
	// What is known of the block goes with it. For Codex the record names the file behind the link.
	delete old.file;
	const behind = to === "codex" ? { file: FILES.claude } : {};
	assert.deepEqual(blocks(s), [
		{ ...old, target: to, location: FILES[to], ...behind },
	]);
	return { s, to, block, edited };
}

const newRules = (s) =>
	s.editPart("fx-rules", (part) => {
		part.rules = [{ id: "z", category: "t", rule: "A new rule." }];
	});

// What may come next. Each gives the text that has to name the file and what became of it.
const NEXT = {
	"an update under --yes": async (s) => {
		newRules(s);
		return [(await runOk(s, ["--yes"])).out, /the rules block: kept yours/];
	},
	"an update that asks": async (s) => {
		newRules(s);
		const run = await runOk(s, [], KEEP);
		assert.equal(questions(run).length, 1);
		return [run.out, /the rules block: kept yours/];
	},
	memorize: async (s) => {
		const run = await memorize(s, "m");
		assert.equal(run.code, 0, run.stderr);
		return [run.stdout, /the rules block was edited by hand/];
	},
	"the render script": async (s) => {
		const run = await render(s);
		assert.equal(run.code, 0, run.stderr);
		return [run.stdout, /the rules block was edited by hand/];
	},
	remove: async (s) => [
		(await runOk(s, ["remove", "--yes"])).out,
		/the rules block: you edited the block/,
	],
};

for (const how of Object.keys(TAKEOVERS)) {
	for (const [next, go] of Object.entries(NEXT)) {
		test(`an edit that is kept while an agent takes the block over ${how} outlives ${next}`, async () => {
			for (const pair of PAIRS) {
				const { s, to, edited } = await takenOver(how, pair);
				const [said, what] = await go(s);
				assert.equal(s.read(FILES.claude), edited);
				assert.ok(said.includes(`~/${FILES[to]}`), said);
				assert.match(said, what);
			}
		});
	}
}

test("a block that was taken over is removed without a trace once the edit is undone", async () => {
	for (const how of Object.keys(TAKEOVERS)) {
		for (const pair of PAIRS) {
			for (const text of ["orig", null]) {
				const { s, block } = await takenOver(how, pair, text);
				s.write(FILES.claude, block);
				await runOk(s, ["remove", "--yes"]);
				if (text === null) assert.ok(!s.exists(FILES.claude), how);
				else assert.equal(s.read(FILES.claude), text, how);
			}
		}
	}
});

test("a run after the block was taken over has nothing to do", async () => {
	for (const pair of PAIRS) {
		const { s } = await takenOver("in one run", pair);
		const before = s.snapshot();
		const again = await runOk(s, [], { targets: [pair[1]] });
		assert.match(again.out, /^Nothing to change\.$/m);
		assert.match(again.out, /the rules block: kept earlier/);
		assert.deepEqual(questions(again), []);
		assert.deepEqual(s.snapshot(), before);
	}
});
