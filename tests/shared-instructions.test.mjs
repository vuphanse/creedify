// One instruction file that two agents read through a link: what creedify knows of it does not
// depend on which of them it was installed for first, or which goes first.
import assert from "node:assert/strict";
import { lstatSync, symlinkSync } from "node:fs";
import { test } from "node:test";
import { items } from "./helpers/install.mjs";
import { runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

const FILES = { claude: ".claude/CLAUDE.md", codex: ".codex/AGENTS.md" };
const other = (agent) => (agent === "claude" ? "codex" : "claude");

// A home where the file of `owner` holds `text`, or is not there, and the other one leads to it.
function shared(owner, text) {
	const s = sandbox();
	if (text !== null) s.write(FILES[owner], text);
	symlinkSync(s.path(FILES[owner]), s.path(FILES[other(owner)]));
	return s;
}

const installFor = (s, targets) =>
	runOk(s, ["--parts", "fx-rules", "--targets", targets, "--yes"]);
const untick = (s, agent) => runOk(s, [], { targets: [other(agent)] });
const remove = (s) => runOk(s, ["remove", "--yes"]);
const recorded = (s) => items(s, "block").map((item) => item.target);

function assertAsBefore(s, owner, text) {
	if (text === null) assert.ok(!s.exists(FILES[owner]), "the file is there");
	else assert.equal(s.read(FILES[owner]), text);
	assert.ok(lstatSync(s.path(FILES[other(owner)])).isSymbolicLink());
}

const REMOVALS = {
	"all at once": () => {},
	"Claude Code first": (s) => untick(s, "claude"),
	"Codex first": (s) => untick(s, "codex"),
};

for (const text of ["orig", null]) {
	const was = text === null ? "a file creedify made" : "the user's file";
	for (const [how, first] of Object.entries(REMOVALS)) {
		test(`${was} that two agents share is as before once both are removed, ${how}`, async () => {
			for (const owner of ["claude", "codex"]) {
				for (const start of ["claude", "codex"]) {
					const s = shared(owner, text);
					await installFor(s, start);
					await installFor(s, other(start));
					assert.deepEqual(recorded(s).sort(), ["claude", "codex"]);
					await first(s);
					assert.match(s.read(FILES[owner]), /PERSONAL-PREFERENCES/);
					await remove(s);
					assertAsBefore(s, owner, text);
				}
			}
		});
	}
}

test("a file that ends in a line break keeps exactly that one", async () => {
	const s = shared("claude", "orig\n");
	await installFor(s, "claude");
	await installFor(s, "codex");
	await untick(s, "claude");
	await remove(s);
	assertAsBefore(s, "claude", "orig\n");
});

test("an agent that joins a run of both is on record too", async () => {
	for (const start of ["claude", "codex"]) {
		const s = shared("claude", "orig");
		await installFor(s, start);
		await installFor(s, "claude,codex");
		assert.deepEqual(recorded(s).sort(), ["claude", "codex"]);
		await untick(s, start);
		assert.match(s.read(FILES.claude), /PERSONAL-PREFERENCES/);
		assert.deepEqual(recorded(s), [other(start)]);
		await remove(s);
		assertAsBefore(s, "claude", "orig");
	}
});

test("a block added again after the user deleted it gives its separator to both", async () => {
	const s = shared("claude", "orig");
	await installFor(s, "claude");
	s.write(FILES.claude, "changed\n");
	await installFor(s, "codex");
	await untick(s, "codex");
	await remove(s);
	assertAsBefore(s, "claude", "changed\n");
});

test("an edited block is asked about whichever agent it is on record for", async () => {
	for (const start of ["claude", "codex"]) {
		for (const targets of ["claude,codex", other(start)]) {
			const s = shared("claude", "orig");
			await installFor(s, start);
			const edited = s.read(FILES.claude).replace("### ", "by hand\n\n### ");
			s.write(FILES.claude, edited);
			const run = await runOk(
				s,
				["--parts", "fx-rules", "--targets", targets],
				{
					[`block:claude:${FILES.claude}`]: "theirs",
					[`block:codex:${FILES.codex}`]: "theirs",
					confirm: true,
				},
			);
			const asked = run.asked.filter((entry) => entry.type === "block");
			assert.equal(asked.length, 1, `${start}, then ${targets}`);
			assert.equal(s.read(FILES.claude), edited);
		}
	}
});

test("one agent can take the place of the other in a single run", async () => {
	for (const text of ["orig", null]) {
		for (const start of ["claude", "codex"]) {
			const s = shared("claude", text);
			await installFor(s, start);
			const block = s.read(FILES.claude);
			await untick(s, start);
			assert.deepEqual(recorded(s), [other(start)]);
			assert.equal(s.read(FILES.claude), block);
			await remove(s);
			assertAsBefore(s, "claude", text);
		}
	}
});

test("a block stays on record when the run that gives it to the other agent fails", async () => {
	const s = shared("claude", "orig");
	await installFor(s, "claude");
	const block = s.read(FILES.claude);
	const run = await s.run([], {
		targets: ["codex"],
		confirm: () =>
			Boolean(s.write(FILES.claude, block.replace("### ", "new\n\n### "))),
	});
	assert.equal(run.code, 1, run.out);
	assert.deepEqual(recorded(s), ["claude"]);

	s.write(FILES.claude, block);
	await remove(s);
	assertAsBefore(s, "claude", "orig");
});

test("a run for one agent keeps the rules that only the other one has", async () => {
	const s = shared("claude", "orig\n");
	s.editPart("fx-skills", (part) => {
		part.targets = ["claude"];
		part.rules = [{ id: "only", category: "t", rule: "Claude alone." }];
	});
	const parts = ["--parts", "fx-rules,fx-skills", "--targets", "claude"];
	await runOk(s, [...parts, "--yes"]);
	await installFor(s, "codex");
	assert.match(s.read(FILES.claude), /Claude alone\./);
	const again = await runOk(s, ["--yes"]);
	assert.match(again.out, /^Nothing to change\.$/m);
	assert.doesNotMatch(again.out, /kept yours/);

	// The block changes for both, so neither record is left with the old one.
	s.editPart("fx-skills", (part) => (part.rules[0].rule = "Another."));
	await runOk(s, ["--targets", "claude", "--yes"]);
	assert.match(s.read(FILES.claude), /Another\./);
	const values = items(s, "block").map((item) => item.value);
	assert.equal(values.length, 2);
	assert.equal(new Set(values).size, 1);
	await untick(s, "claude");
	assert.doesNotMatch(s.read(FILES.claude), /Another\./);
	await remove(s);
	assertAsBefore(s, "claude", "orig\n");
});
