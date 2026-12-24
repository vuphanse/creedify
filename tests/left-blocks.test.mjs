// An edit of the rules block that the user chose to keep stays theirs when the block's part leaves
// that agent and comes back, as long as the part stays on another agent meanwhile.
import assert from "node:assert/strict";
import { rmSync, symlinkSync } from "node:fs";
import { test } from "node:test";
import { items, questions, STATE } from "./helpers/install.mjs";
import { runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { memorize, render } from "./helpers/scripts.mjs";

const FILES = {
	claude: ".claude/CLAUDE.md",
	codex: ".codex/AGENTS.md",
	antigravity: ".gemini/AGENTS.md",
};
const FILE = FILES.claude;
const QUESTION = `block:claude:${FILE}`;
const PARTS = ["fx-rules", "fx-skills"];
const BY_HAND = "BY HAND\n\n";

const flags = (targets) => ["--parts", "fx-rules", "--targets", targets];
const blocks = (s) => items(s, "block").map((item) => item.target);
const giveRule = (s, rule) =>
	s.editPart("fx-rules", (part) => {
		part.rules = [{ id: "fx", category: "testing", rule }];
	});

// The block is on every agent, and the user edited that of Claude Code and chose to keep it.
async function keptBox({
	targets = ["claude", "codex"],
	links = {},
	text = null,
} = {}) {
	const s = sandbox({ targets });
	if (text !== null) s.write(FILE, text);
	for (const [from, to] of Object.entries(links)) {
		symlinkSync(s.path(FILES[to]), s.path(FILES[from]));
	}
	const all = ["--parts", PARTS.join(), "--targets", targets.join(), "--yes"];
	await runOk(s, all);
	const unedited = s.read(FILE);
	s.write(FILE, unedited.replace("### ", `${BY_HAND}### `));
	await runOk(s, all);
	assert.equal(s.json(STATE).kept.length, 1);
	return { s, unedited, edited: s.read(FILE) };
}

const untick = (s, targets) =>
	runOk(s, [], { parts: PARTS, targets, confirm: true });

const LEAVES = {
	"its agent is unticked": (s) => untick(s, ["codex"]),
	"its part is unticked for the agent": (s) =>
		runOk(s, ["--targets", "claude"], { parts: ["fx-skills"], confirm: true }),
	"its part names the agent no more": async (s) => {
		s.editPart("fx-rules", (part) => (part.targets = ["codex"]));
		const run = await runOk(s, [...flags("claude,codex"), "--yes"]);
		s.editPart("fx-rules", (part) => (part.targets = ["claude", "codex"]));
		return run;
	},
	"its part, which names the agent no more, is updated there alone": async (
		s,
	) => {
		s.editPart("fx-rules", (part) => (part.targets = ["codex"]));
		const run = await runOk(s, [...flags("claude"), "--yes"]);
		s.editPart("fx-rules", (part) => (part.targets = ["claude", "codex"]));
		return run;
	},
};

const RETURNS = {
	"under --yes": (s) => runOk(s, [...flags("claude"), "--yes"]),
	"with the general confirmation": (s) =>
		runOk(s, flags("claude"), { confirm: true }),
};

for (const [leaving, leave] of Object.entries(LEAVES)) {
	for (const [how, comeBack] of Object.entries(RETURNS)) {
		test(`a kept edit outlives that ${leaving}, and its return ${how}`, async () => {
			const { s, edited } = await keptBox();
			const left = await leave(s);
			assert.match(left.out, /the rules block: you edited the block/);
			assert.deepEqual(blocks(s), ["codex"]);
			const back = await comeBack(s);
			assert.equal(s.read(FILE), edited);
			assert.match(back.out, /the rules block: kept earlier/);
			// From here on it is a block of creedify's that the user edited, as before.
			assert.deepEqual(blocks(s).sort(), ["claude", "codex"]);
			const before = s.snapshot();
			const again = await comeBack(s);
			assert.match(again.out, /^Nothing to change\.$/m);
			assert.deepEqual(s.snapshot(), before);
			const removed = await runOk(s, ["remove", "--yes"]);
			assert.match(removed.out, /the rules block: you edited the block/);
			assert.equal(s.read(FILE), edited);
		});
	}
}

test("a kept edit is asked about when the rules changed before its part comes back", async () => {
	for (const answer of [null, "theirs", "ours"]) {
		const { s, edited } = await keptBox();
		await untick(s, ["codex"]);
		giveRule(s, "A new rule.");
		const back = answer
			? await runOk(s, flags("claude"), { [QUESTION]: answer, confirm: true })
			: await runOk(s, [...flags("claude"), "--yes"]);
		const ids = questions(back).map(({ id }) => id);
		assert.deepEqual(ids, answer ? [QUESTION] : []);
		if (answer === "ours") {
			assert.match(s.read(FILE), /A new rule\./);
			assert.doesNotMatch(s.read(FILE), /BY HAND/);
			assert.deepEqual(s.json(STATE).kept, []);
			continue;
		}
		assert.match(back.out, /the rules block: kept yours/);
		assert.equal(s.read(FILE), edited);
		const again = await runOk(s, [...flags("claude"), "--yes"]);
		assert.match(again.out, /the rules block: kept earlier/);
	}
});

test("a block that was left and then deleted by hand comes back with its part", async () => {
	for (const erase of [
		(s) => s.write(FILE, "mine\n"),
		(s) => rmSync(s.path(FILE)),
	]) {
		const { s, unedited } = await keptBox();
		await untick(s, ["codex"]);
		erase(s);
		const back = await RETURNS["under --yes"](s);
		assert.doesNotMatch(back.out, /kept earlier/);
		assert.ok(s.read(FILE).includes(unedited.trim()), s.read(FILE));
		assert.deepEqual(s.json(STATE).kept, []);
	}
});

test("a block whose edit was undone after it was left is creedify's again", async () => {
	const { s, unedited } = await keptBox();
	await untick(s, ["codex"]);
	s.write(FILE, unedited);
	await RETURNS["under --yes"](s);
	assert.deepEqual(s.json(STATE).kept, []);
	giveRule(s, "A new rule.");
	await RETURNS["under --yes"](s);
	assert.match(s.read(FILE), /A new rule\./);
});

test("a block that came back is removed once its edit is undone", async () => {
	for (const text of ["orig\n", null]) {
		const { s, unedited } = await keptBox({ text });
		await untick(s, ["codex"]);
		await RETURNS["under --yes"](s);
		s.write(FILE, unedited);
		await runOk(s, ["remove", "--yes"]);
		if (text === null) assert.ok(!s.exists(FILE));
		else assert.equal(s.read(FILE).trimEnd(), text.trimEnd());
	}
});

// Whichever of the two was asked about the edit, it is the edit of one file.
test("a kept edit in a file that two agents share outlives the return of either", async () => {
	for (const links of [{ codex: "claude" }, { claude: "codex" }]) {
		for (const back of ["claude", "codex", "claude,codex"]) {
			for (const changed of [false, true]) {
				const targets = ["claude", "codex", "antigravity"];
				const { s, edited } = await keptBox({ targets, links });
				await untick(s, ["antigravity"]);
				assert.deepEqual(blocks(s), ["antigravity"]);
				if (changed) giveRule(s, "A new rule.");
				const run = await runOk(s, [...flags(back), "--yes"]);
				assert.equal(s.read(FILE), edited);
				assert.match(run.out, /the rules block: kept/);
				const on = [...back.split(","), "antigravity"].sort();
				assert.deepEqual(blocks(s).sort(), on);
			}
		}
	}
});

// The other agent's block is the file's too, so an answer given under the first one's name has
// nothing more to say once the block is creedify's.
test("an answer goes with the edit when another agent still reads the file", async () => {
	const { s, unedited } = await keptBox({ links: { codex: "claude" } });
	const [{ target: asked }] = s.json(STATE).kept;
	const other = asked === "claude" ? "codex" : "claude";
	await runOk(s, [], {
		parts: PARTS,
		targets: [other],
		confirm: true,
		[`block:${other}:${FILES[other]}`]: "theirs",
	});
	s.write(FILE, unedited);
	giveRule(s, "A new rule.");
	await runOk(s, [...flags(other), "--yes"]);
	assert.match(s.read(FILE), /A new rule\./);
	assert.deepEqual(s.json(STATE).kept, []);
});

test("no preference script takes a kept edit once its part came back", async () => {
	for (const script of [render, (s) => memorize(s, "memo")]) {
		const { s, edited } = await keptBox();
		await untick(s, ["codex"]);
		await RETURNS["under --yes"](s);
		await untick(s, ["claude"]);
		const { code, stdout } = await script(s);
		assert.equal(code, 0);
		assert.match(stdout, /the rules block was edited by hand/);
		assert.equal(s.read(FILE), edited);
		assert.ok(!s.exists(FILES.codex));
	}
});
