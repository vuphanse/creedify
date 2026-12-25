// One instruction file that two agents read through a link: what creedify knows of it does not
// depend on which of them it was installed for first, or which goes first.
import assert from "node:assert/strict";
import { lstatSync, mkdirSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { test } from "node:test";
import { BEGIN } from "../src/preferences/block.mjs";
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

// Each agent has a file of its own at first, and `owner`'s becomes that of both. What was known of
// the other one, which is gone, says nothing of it.
async function linkedLater(owner, order, text, gone, between = () => {}) {
	const s = sandbox();
	s.write(FILES[owner], text);
	if (gone !== null) s.write(FILES[other(owner)], gone);
	await installFor(s, order);
	between(s);
	await installFor(s, other(order));
	rmSync(s.path(FILES[other(owner)]));
	symlinkSync(s.path(FILES[owner]), s.path(FILES[other(owner)]));
	return s;
}

test("a file that a link makes the file of both is as before when they go one by one", async () => {
	for (const owner of ["claude", "codex"]) {
		for (const [text, gone] of [
			["orig", "mine\n"],
			["", null],
		]) {
			for (const order of [owner, other(owner)]) {
				for (const first of [owner, other(owner)]) {
					const s = await linkedLater(owner, order, text, gone);
					await untick(s, first);
					assert.match(s.read(FILES[owner]), /PERSONAL-PREFERENCES/);
					await remove(s);
					assertAsBefore(s, owner, text);
				}
			}
		}
	}
});

test("a file that a linked folder makes the file of both is as before", async () => {
	const file = "AGENTS.md";
	for (const [own, linked] of [
		[".codex", ".gemini"],
		[".gemini", ".codex"],
	]) {
		for (const order of [
			["codex", "antigravity"],
			["antigravity", "codex"],
		]) {
			const s = sandbox();
			mkdirSync(s.path(".gemini/config"), { recursive: true });
			s.write(`${own}/${file}`, "orig");
			s.write(`${linked}/${file}`, "mine\n");
			for (const agent of order) await installFor(s, agent);
			rmSync(s.path(linked), { recursive: true });
			symlinkSync(s.path(own), s.path(linked));
			await remove(s);
			assert.equal(s.read(`${own}/${file}`), "orig");
		}
	}
});

const addRule = (s) =>
	s.editPart("fx-rules", (part) => {
		part.rules = [{ id: "z", category: "t", rule: "A new rule." }];
	});

test("a block that differed from the other agent's is not taken for an edited one", async () => {
	for (const owner of ["claude", "codex"]) {
		for (const order of [owner, other(owner)]) {
			for (const first of [null, owner, other(owner)]) {
				const s = await linkedLater(owner, order, "orig", "mine\n", addRule);
				if (first) await untick(s, first);
				const { out } = await remove(s);
				assert.doesNotMatch(out, /you edited/);
				assertAsBefore(s, owner, "orig");
			}
		}
	}
});

// The blocks differ, so what the file holds says which of the two it is.
test("a block that moved to the other agent's file with its file is still creedify's", async () => {
	const TEXTS = [
		["orig", "mine\n"],
		["orig\n", "mine"],
		["orig", ""],
	];
	for (const owner of ["claude", "codex"]) {
		for (const [text, moved] of TEXTS) {
			for (const order of [owner, other(owner)]) {
				for (const update of [false, true]) {
					const s = sandbox();
					s.write(FILES[owner], text);
					s.write(FILES[other(owner)], moved);
					await installFor(s, order);
					addRule(s);
					await installFor(s, other(order));
					renameSync(s.path(FILES[other(owner)]), s.path(FILES[owner]));
					symlinkSync(s.path(FILES[owner]), s.path(FILES[other(owner)]));
					if (update) {
						const again = await runOk(s, ["--yes"]);
						assert.doesNotMatch(again.out, /kept yours/);
						assert.match(s.read(FILES[owner]), /A new rule\./);
					}
					await remove(s);
					assertAsBefore(s, owner, moved);
				}
			}
		}
	}
});

test("an instruction file that the user deleted stops no run", async () => {
	for (const link of [false, true]) {
		const s = link ? shared("claude", "orig") : sandbox();
		await installFor(s, "claude,codex");
		rmSync(s.path(FILES.claude));
		if (!link) rmSync(s.path(FILES.codex));
		const again = await runOk(s, ["--yes"]);
		assert.match(again.out, /you deleted it, so it stays deleted/);
		await remove(s);
		assert.ok(!s.exists(FILES.claude));
	}
});

for (const update of [false, true]) {
	const after = update ? "and an update" : "and no update";
	test(`a file that a link makes the file of both is as before, after a link ${after}`, async () => {
		const TEXTS = [
			["orig", "mine\n"],
			["orig\n", "mine"],
			["orig\n\n", "mine"],
			// The user's own empty file, and one that creedify made.
			["", null],
		];
		for (const owner of ["claude", "codex"]) {
			for (const [text, gone] of TEXTS) {
				for (const order of [owner, other(owner)]) {
					const s = await linkedLater(owner, order, text, gone);
					if (update) {
						addRule(s);
						await runOk(s, ["--yes"]);
						assert.match(s.read(FILES[owner]), /A new rule\./);
					}
					await remove(s);
					assertAsBefore(s, owner, text);
				}
			}
		}
	});
}

const DOTFILE = "dotfiles/AGENTS.md";
const linkTo = (s, agent, file) =>
	symlinkSync(s.path(file), s.path(FILES[agent]));
const unlink = (s, agent) => rmSync(s.path(FILES[agent]));

// These agents have the block in `file`, where the user had `text`, each by a link unless it is its own.
async function linked(file, text, agents = ["claude"]) {
	const s = sandbox();
	if (text !== null) s.write(file, text);
	for (const agent of agents) linkTo(s, agent, file);
	await installFor(s, agents.join());
	return s;
}

const assertHolds = (s, file, text) =>
	assert.equal(s.exists(file) ? s.read(file) : null, text);

// Puts a file of the user's own, which can hold the block too, where Claude Code's link is.
function putOwn(s, file, text, { block = true } = {}) {
	const held = s.read(file);
	unlink(s, "claude");
	s.write(
		FILES.claude,
		block ? `${text}${held.slice(held.indexOf(BEGIN))}` : text,
	);
}

const REPLACED = {
	"that holds the block": putOwn,
	async "that holds the block, once a run has seen no file"(s, file, text) {
		const held = s.read(file);
		unlink(s, "claude");
		await runOk(s, ["--parts", "fx-skills", "--targets", "codex", "--yes"]);
		s.write(FILES.claude, `${text}${held.slice(held.indexOf(BEGIN))}`);
	},
	"without a block": (s, file, text) => putOwn(s, file, text, { block: false }),
};

for (const [which, replace] of Object.entries(REPLACED)) {
	test(`an own file ${which} is as the user wrote it although it took the place of a link`, async () => {
		for (const file of [FILES.codex, DOTFILE]) {
			// The last one is a file that creedify made, which `remove` deletes.
			for (const text of ["orig", "orig\n\n", null]) {
				for (const own of ["mine\n\n", "", "\n\n"]) {
					const s = await linked(file, text);
					await replace(s, file, own);
					await remove(s);
					assertHolds(s, FILES.claude, own);
					if (file !== DOTFILE) assertHolds(s, file, text);
				}
			}
		}
	});
}

test("a run without news says and writes nothing after an own file took the place of a link", async () => {
	for (const file of [FILES.codex, DOTFILE]) {
		const s = await linked(file, "orig");
		putOwn(s, file, "mine\n\n");
		await installFor(s, "claude");
		const before = s.snapshot();
		const again = await installFor(s, "claude");
		assert.match(again.out, /^Nothing to change\.$/m);
		assert.deepEqual(s.snapshot(), before);
	}
});

// What moves the file, or writes it anew, and leaves it the same one. Gives where it is then.
const SAME = {
	"a link that is turned round"(s) {
		renameSync(s.path(FILES.codex), s.path(FILES.claude));
		linkTo(s, "codex", FILES.claude);
		return FILES.claude;
	},
	"an editor that saves a new file under the same path"(s) {
		s.write("saved.md", s.read(FILES.codex));
		renameSync(s.path("saved.md"), s.path(FILES.codex));
		return FILES.codex;
	},
	"a link that stays": () => FILES.codex,
};

for (const [what, change] of Object.entries(SAME)) {
	test(`a file is as before after ${what}`, async () => {
		for (const text of ["orig", "orig\n\n", null]) {
			for (const update of [false, true]) {
				const s = await linked(FILES.codex, text);
				const file = change(s);
				if (update) {
					addRule(s);
					await installFor(s, "claude");
					assert.match(s.read(file), /A new rule\./);
				}
				await remove(s);
				assertHolds(s, file, text);
			}
		}
	});
}

// Has an own file in place of Claude Code's link to `file` while `between` runs, and then the link again.
async function linkedAgain(file, text, agents, between) {
	const s = await linked(file, text, agents);
	putOwn(s, file, "mine\n\n");
	await between(s);
	unlink(s, "claude");
	linkTo(s, "claude", file);
	await installFor(s, "claude");
	return s;
}

const anotherPart = (s) =>
	runOk(s, ["--parts", "fx-skills", "--targets", "claude", "--yes"]);
const newRulesFor = (agent) => (s) => {
	addRule(s);
	return installFor(s, agent);
};

// Who reads the file by a link, of which Claude Code's goes for a while.
const READERS = {
	"another agent's file": [FILES.codex, ["claude"]],
	"a file that no other agent reads": [DOTFILE, ["claude"]],
	"a file that another agent is linked to": [DOTFILE, ["claude", "codex"]],
};

for (const [what, [file, agents]] of Object.entries(READERS)) {
	test(`${what} is as before when a run wrote before the link to it came back`, async () => {
		const runs = [anotherPart, newRulesFor("codex"), newRulesFor("claude")];
		// Without a reader the old rules stay in the file, as the next test has it.
		if (what === "a file that no other agent reads") runs.pop();
		for (const text of ["orig", "orig\n\n", null]) {
			for (const between of runs) {
				const s = await linkedAgain(file, text, agents, between);
				await remove(s);
				assertHolds(s, file, text);
			}
		}
	});
}

test("a file that no agent read when its agent's rules changed keeps what the user had in it", async () => {
	for (const text of ["orig\n\n", "orig\n\n\n"]) {
		const between = newRulesFor("claude");
		const s = await linkedAgain(DOTFILE, text, ["claude"], between);
		await remove(s);
		assert.ok(s.read(DOTFILE).startsWith(`${text}${BEGIN}`));
	}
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
