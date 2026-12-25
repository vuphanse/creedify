// An edit of the rules block stays the user's when the block's part leaves that agent and comes back,
// whether a run asked about it or not, until `remove` has taken out everything.
import assert from "node:assert/strict";
import { rmSync, symlinkSync } from "node:fs";
import { test } from "node:test";
import { afterEachCut } from "./helpers/cut-off.mjs";
import { items, questions, STATE } from "./helpers/install.mjs";
import { editState, runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { memorize, render } from "./helpers/scripts.mjs";

const FILES = {
	claude: ".claude/CLAUDE.md",
	codex: ".codex/AGENTS.md",
	antigravity: ".gemini/AGENTS.md",
};
const ALL = Object.keys(FILES);
const FILE = FILES.claude;
const idOf = (agent) => `block:${agent}:${FILES[agent]}`;
const QUESTION = idOf("claude");
const THEIRS = Object.fromEntries(ALL.map((agent) => [idOf(agent), "theirs"]));
const PARTS = ["fx-rules", "fx-skills"];
const EDITED = /the rules block: you edited the block/;

const flags = (targets) => ["--parts", "fx-rules", "--targets", targets];
const blocks = (s) => items(s, "block").map((item) => item.target);
const giveRule = (s, rule) =>
	s.editPart("fx-rules", (part) => {
		part.rules = [{ id: "fx", category: "testing", rule }];
	});
const edit = (s) =>
	s.write(FILE, s.read(FILE).replace("### ", "BY HAND\n\n### "));

// The block is on every agent, or on those of `on`. The file of Claude Code held `text` before.
async function blockBox({
	targets = ["claude", "codex"],
	on = targets,
	links = {},
	text = null,
} = {}) {
	const s = sandbox({ targets });
	if (text !== null) s.write(FILE, text);
	for (const [from, to] of Object.entries(links)) {
		symlinkSync(s.path(FILES[to]), s.path(FILES[from]));
	}
	const all = ["--parts", PARTS.join(), "--targets", on.join(), "--yes"];
	await runOk(s, all);
	return { s, all, unedited: s.read(FILE) };
}

// The user edited the block of Claude Code and, with `asked`, a run left it as it is. `rule` is what
// the block's part says from before that run on.
async function editedBox({ asked = true, rule, ...options } = {}) {
	const { s, all, unedited } = await blockBox(options);
	edit(s);
	if (rule) giveRule(s, rule);
	if (asked) await runOk(s, all);
	return { s, unedited, edited: s.read(FILE) };
}

const untick = (s, targets) =>
	runOk(s, [], { parts: PARTS, targets, confirm: true });

const dropPart = (s, target) =>
	runOk(s, ["--targets", target], { parts: ["fx-skills"], confirm: true });

async function narrowed(s, targets) {
	s.editPart("fx-rules", (part) => (part.targets = ["codex"]));
	const run = await runOk(s, [...flags(targets), "--yes"]);
	s.editPart("fx-rules", (part) => (part.targets = ["claude", "codex"]));
	return run;
}

const LEAVES = {
	"its agent is unticked": (s) => untick(s, ["codex"]),
	"its part is unticked for the agent": (s) => dropPart(s, "claude"),
	"its part names the agent no more": (s) => narrowed(s, "claude,codex"),
	"its part, which names the agent no more, is updated there alone": (s) =>
		narrowed(s, "claude"),
	"its part is removed": (s) => runOk(s, ["remove", "fx-rules", "--yes"]),
};

const RETURNS = {
	"under --yes": (s) => runOk(s, [...flags("claude"), "--yes"]),
	"with the general confirmation": (s) =>
		runOk(s, flags("claude"), { [QUESTION]: "theirs", confirm: true }),
};
const comeBack = RETURNS["under --yes"];

for (const [leaving, leave] of Object.entries(LEAVES)) {
	for (const [how, back] of Object.entries(RETURNS)) {
		test(`an edit outlives that ${leaving}, and its return ${how}`, async () => {
			for (const asked of [true, false]) {
				const { s, edited } = await editedBox({ asked });
				assert.match((await leave(s)).out, EDITED);
				const others = blocks(s);
				assert.ok(!others.includes("claude"));
				assert.equal(s.read(FILE), edited);
				const run = await back(s);
				assert.equal(s.read(FILE), edited);
				const said = asked ? "kept earlier" : "kept yours";
				assert.ok(run.out.includes(`the rules block: ${said}`), run.out);
				// From here on it is a block of creedify's that the user edited, as before.
				assert.deepEqual(blocks(s).sort(), ["claude", ...others]);
				const before = s.snapshot();
				const again = await back(s);
				assert.deepEqual(questions(again), []);
				assert.match(again.out, /^Nothing to change\.$/m);
				assert.deepEqual(s.snapshot(), before);
				const removed = await runOk(s, ["remove", "--yes"]);
				assert.match(removed.out, EDITED);
				assert.equal(s.read(FILE), edited);
			}
		});
	}
}

test("a kept edit is asked about when the rules changed before its part comes back", async () => {
	for (const answer of [null, "theirs", "ours"]) {
		const { s, edited } = await editedBox();
		await untick(s, ["codex"]);
		giveRule(s, "A new rule.");
		const back = answer
			? await runOk(s, flags("claude"), { [QUESTION]: answer, confirm: true })
			: await comeBack(s);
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
		const again = await comeBack(s);
		assert.match(again.out, /the rules block: kept earlier/);
	}
});

test("a block that was left and then deleted by hand comes back with its part", async () => {
	for (const erase of [
		(s) => s.write(FILE, "mine\n"),
		(s) => rmSync(s.path(FILE)),
	]) {
		const { s, unedited } = await editedBox();
		await untick(s, ["codex"]);
		erase(s);
		const back = await comeBack(s);
		assert.doesNotMatch(back.out, /kept earlier/);
		assert.ok(s.read(FILE).includes(unedited.trim()), s.read(FILE));
		assert.deepEqual(s.json(STATE).kept, []);
	}
});

test("a block that was left and then deleted by hand comes back after a cut-off run too", async () => {
	const { s, unedited } = await editedBox();
	await untick(s, ["codex"]);
	rmSync(s.path(FILE));
	const states = await afterEachCut(
		s,
		() => comeBack(s),
		async () => {
			await comeBack(s);
			assert.ok(s.exists(FILE), "no block was written");
			assert.equal(s.read(FILE), unedited);
			assert.deepEqual(s.json(STATE).kept, []);
		},
	);
	assert.ok(states > 3, `only ${states} states`);
});

test("a block whose edit was undone after it was left is creedify's again", async () => {
	const { s, unedited } = await editedBox();
	await untick(s, ["codex"]);
	s.write(FILE, unedited);
	await comeBack(s);
	assert.deepEqual(s.json(STATE).kept, []);
	giveRule(s, "A new rule.");
	await comeBack(s);
	assert.match(s.read(FILE), /A new rule\./);
});

function assertAsBefore(s, text) {
	if (text === null) assert.ok(!s.exists(FILE), "the file is there");
	else assert.equal(s.read(FILE), text);
}

test("a block that came back leaves the file as it was once its edit is undone and it is removed", async () => {
	for (const text of ["orig\n", null]) {
		for (const rule of [undefined, "A new rule."]) {
			const { s, unedited } = await editedBox({ text, rule });
			await untick(s, ["codex"]);
			await comeBack(s);
			s.write(FILE, unedited);
			await runOk(s, ["remove", "--yes"]);
			assertAsBefore(s, text);
		}
	}
});

test("a removal takes out a block that was left once its edit is undone", async () => {
	for (const argv of [
		["remove", "--yes"],
		["remove", "fx-rules", "--yes"],
	]) {
		for (const text of ["orig\n", null]) {
			const { s, unedited } = await editedBox({ asked: false, text });
			await untick(s, ["codex"]);
			s.write(FILE, unedited);
			await runOk(s, argv);
			assertAsBefore(s, text);
		}
	}
});

test("a removal names a block that was left and is still edited", async () => {
	const { s, edited } = await editedBox({ asked: false });
	await untick(s, ["codex"]);
	for (const argv of [
		["remove", "fx-rules", "--yes"],
		["remove", "--yes"],
	]) {
		const run = await runOk(s, argv);
		assert.match(run.out, EDITED);
		assert.ok(run.out.includes(`~/${FILE}`), run.out);
		assert.equal(s.read(FILE), edited);
	}
	assert.ok(!s.exists(STATE));
});

test("an edit outlives an untick that is cut off after any write", async () => {
	for (const asked of [true, false]) {
		const { s, edited } = await editedBox({ asked });
		const states = await afterEachCut(
			s,
			() => untick(s, ["codex"]),
			async () => {
				// The part can still be on record for the agent, whose block is not.
				await runOk(s, ["--yes"]);
				assert.equal(s.read(FILE), edited);
				await comeBack(s);
				assert.equal(s.read(FILE), edited);
			},
		);
		assert.ok(states > 3, `only ${states} states`);
	}
});

// Whichever of the two was asked about the edit, it is the edit of one file.
test("an edit in a file that two agents share outlives the return of either", async () => {
	for (const links of [{ codex: "claude" }, { claude: "codex" }]) {
		for (const back of ["claude", "codex", "claude,codex"]) {
			for (const changed of [false, true]) {
				const { s, edited } = await editedBox({ targets: ALL, links });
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

test("an edit in a file that two agents shared outlives that the link between them goes", async () => {
	for (const [from, owner] of [
		["claude", "codex"],
		["codex", "claude"],
	]) {
		for (const asked of [true, false]) {
			const links = { [from]: owner };
			const { s, edited } = await editedBox({ targets: ALL, links, asked });
			await untick(s, ["antigravity"]);
			rmSync(s.path(FILES[from]));
			await runOk(s, [...flags(owner), "--yes"]);
			assert.equal(s.read(FILES[owner]), edited);
		}
	}
});

test("an edit made after one of two readers left is still there when that one comes back alone", async () => {
	const { s } = await blockBox({ links: { codex: "claude" } });
	await untick(s, ["codex"]);
	edit(s);
	const edited = s.read(FILE);
	rmSync(s.path(FILES.codex));
	await comeBack(s);
	assert.equal(s.read(FILE), edited);
});

test("a block that a run changed after one of two readers left is creedify's when that one comes back alone", async () => {
	const text = "orig\n";
	const { s } = await blockBox({ links: { codex: "claude" }, text });
	await untick(s, ["codex"]);
	giveRule(s, "A second rule.");
	await runOk(s, [...flags("codex"), "--yes"]);
	assert.match(s.read(FILE), /A second rule\./);
	rmSync(s.path(FILES.codex));
	giveRule(s, "A third rule.");
	await comeBack(s);
	assert.match(s.read(FILE), /A third rule\./);
	await runOk(s, ["remove", "--yes"]);
	assertAsBefore(s, text);
});

// creedify wrote the block into the file of Claude Code for Codex, whose own file was a link to it.
const THROUGH_CODEX = {
	targets: ALL,
	on: ["codex", "antigravity"],
	links: { codex: "claude" },
};

async function unlink(s, { leaves }) {
	if (leaves) await untick(s, ["antigravity"]);
	rmSync(s.path(FILES.codex));
}

for (const [how, back] of Object.entries(RETURNS)) {
	for (const leaves of [true, false]) {
		const which = leaves ? "had left" : "has the block on record";
		test(`an edit outlives that the link goes of an agent that ${which}, and its return ${how}`, async () => {
			for (const asked of [true, false]) {
				const { s, edited } = await editedBox({ ...THROUGH_CODEX, asked });
				await unlink(s, { leaves });
				const run = await back(s);
				assert.equal(s.read(FILE), edited);
				const said = asked ? "kept earlier" : "kept yours";
				assert.ok(run.out.includes(`the rules block: ${said}`), run.out);
				assert.ok(blocks(s).includes("claude"));
				const before = s.snapshot();
				const again = await back(s);
				assert.deepEqual(questions(again), []);
				assert.deepEqual(s.snapshot(), before);
				const removed = await runOk(s, ["remove", "--yes"]);
				assert.match(removed.out, EDITED);
				assert.equal(s.read(FILE), edited);
			}
		});
	}
}

test("runs for others leave alone the block of a link that went, and still know of it", async () => {
	const others = [...flags("antigravity"), "--yes"];
	for (const edits of [true, false]) {
		const { s, unedited } = await blockBox(THROUGH_CODEX);
		if (edits) edit(s);
		const held = s.read(FILE);
		// An unedited block goes along with the part.
		await unlink(s, { leaves: edits });
		const on = blocks(s);
		const before = s.snapshot();
		assert.match((await runOk(s, others)).out, /^Nothing to change\.$/m);
		assert.deepEqual(s.snapshot(), before);
		giveRule(s, "A new rule.");
		await runOk(s, others);
		assert.equal((await memorize(s, "memo")).code, 0);
		assert.equal((await render(s)).code, 0);
		assert.match(s.read(FILES.antigravity), /A new rule\./);
		assert.equal(s.read(FILE), held);
		assert.deepEqual(blocks(s), on);
		const back = await comeBack(s);
		assert.equal(/kept yours/.test(back.out), edits);
		if (edits) assert.equal(s.read(FILE), held);
		else assert.match(s.read(FILE), /A new rule\./);
		if (edits) s.write(FILE, unedited);
		await runOk(s, ["remove", "--yes"]);
		assertAsBefore(s, null);
	}
});

test("a removal takes out the block of a link that went, or names it when it is edited", async () => {
	for (const leaves of [true, false]) {
		for (const text of ["orig\n", null]) {
			for (const edits of [true, false]) {
				const { s } = await blockBox({ ...THROUGH_CODEX, text });
				if (edits) edit(s);
				const held = s.read(FILE);
				await unlink(s, { leaves });
				const run = await runOk(s, ["remove", "--yes"]);
				if (!edits) {
					assertAsBefore(s, text);
					continue;
				}
				assert.equal(s.read(FILE), held);
				assert.match(run.out, EDITED);
				assert.ok(run.out.includes(`~/${FILE}`), run.out);
			}
		}
	}
});

test("an edit in a file that is no agent's own outlives that one of the links to it goes", async () => {
	const shared = "dotfiles/rules.md";
	const s = sandbox({ targets: ["claude", "codex"] });
	s.write(shared, "orig\n");
	for (const agent of ["claude", "codex"]) {
		symlinkSync(s.path(shared), s.path(FILES[agent]));
	}
	await runOk(s, [...flags("codex"), "--yes"]);
	const unedited = s.read(shared);
	s.write(shared, unedited.replace("### ", "BY HAND\n\n### "));
	const edited = s.read(shared);
	rmSync(s.path(FILES.codex));
	assert.match((await comeBack(s)).out, /the rules block: kept yours/);
	assert.equal(s.read(shared), edited);
	s.write(shared, unedited);
	await runOk(s, ["remove", "--yes"]);
	assert.equal(s.read(shared), "orig\n");
});

test("a block that a cut-off run changed is creedify's after the link to its file went", async () => {
	const { s } = await blockBox({ ...THROUGH_CODEX, text: "orig\n" });
	giveRule(s, "A second rule.");
	const states = await afterEachCut(
		s,
		() => runOk(s, [...flags("codex,antigravity"), "--yes"]),
		async () => {
			rmSync(s.path(FILES.codex));
			await comeBack(s);
			assert.match(s.read(FILE), /A second rule\./);
			await runOk(s, ["remove", "--yes"]);
			assertAsBefore(s, "orig\n");
		},
	);
	assert.ok(states > 3, `only ${states} states`);
});

test("a damaged file of a block on record ends no run in an error of its own", async () => {
	for (const file of [
		...[5, null, "", {}, "no/such", "../../elsewhere", ".codex"],
		".codex/auth.json",
	]) {
		for (const leaves of [true, false]) {
			const { s } = await blockBox();
			if (leaves) {
				edit(s);
				await untick(s, ["codex"]);
			}
			editState(s, (state) => {
				for (const item of [...state.items, ...state.left]) {
					if (item.kind === "block") item.file = file;
				}
			});
			const before = s.read(FILE);
			await runOk(s, [...flags("claude,codex"), "--yes"]);
			assert.equal(s.read(FILE), before);
			await runOk(s, ["remove", "--yes"]);
			assertAsBefore(s, leaves ? before : null);
		}
	}
});

test("an edit in a file that two agents share is asked about once", async () => {
	for (const leaves of [false, true]) {
		const links = { codex: "claude" };
		const options = { targets: ALL, links, asked: false };
		const { s, edited } = await editedBox(options);
		const answers = { ...THEIRS, confirm: true };
		const first = await runOk(s, flags("codex"), answers);
		assert.equal(questions(first).length, 1);
		if (leaves) await untick(s, ["antigravity"]);
		for (const targets of ["claude,codex", "claude", "codex"]) {
			const run = await runOk(s, flags(targets), answers);
			assert.deepEqual(questions(run), []);
		}
		assert.equal(s.read(FILE), edited);
	}
});

test("an answer about an edit holds for every agent that has or had the block in its file", async () => {
	const answers = { ...THEIRS, confirm: true };
	const ask = (s, targets) => runOk(s, flags(targets), answers);
	const sequences = {
		async "one that left before the edit"(s) {
			await dropPart(s, "claude");
			edit(s);
			assert.equal(questions(await ask(s, "codex")).length, 1);
			rmSync(s.path(FILES.codex));
			return ask(s, "claude");
		},
		async "one that joins later"(s) {
			await dropPart(s, "codex");
			edit(s);
			assert.equal(questions(await ask(s, "claude")).length, 1);
			await ask(s, "codex");
			await dropPart(s, "claude");
			return ask(s, "codex");
		},
	};
	for (const [who, play] of Object.entries(sequences)) {
		const { s } = await blockBox({ targets: ALL, links: { codex: "claude" } });
		assert.deepEqual(questions(await play(s)), [], who);
		assert.match(s.read(FILE), /BY HAND/);
	}
});

// The runs between the link and the run that is to update the block.
const BETWEEN = {
	"no run": () => {},
	"a run for a third agent": (s) =>
		runOk(s, [...flags("antigravity"), "--yes"]),
};

for (const [what, between] of Object.entries(BETWEEN)) {
	test(`an answer about a file does not hold for the one that its agent is linked to after ${what}`, async () => {
		for (const targets of ["codex", "claude", "claude,codex"]) {
			// Codex has the block from before the new rule.
			const { s } = await blockBox({ targets: ALL });
			edit(s);
			giveRule(s, "A new rule.");
			const answers = { ...THEIRS, confirm: true };
			const asked = await runOk(s, flags("claude"), answers);
			assert.equal(questions(asked).length, 1);

			rmSync(s.path(FILE));
			symlinkSync(s.path(FILES.codex), s.path(FILE));
			await between(s);
			const run = await runOk(s, flags(targets), answers);
			assert.deepEqual(questions(run), []);
			assert.doesNotMatch(run.out, /kept earlier/);
			assert.match(s.read(FILES.codex), /A new rule\./, targets);
			const again = await runOk(s, flags("claude,codex"), answers);
			assert.match(again.out, /^Nothing to change\.$/m);
		}
	});
}

test("an answer about another file does not hold back an update that was cut off", async () => {
	for (const targets of ["codex", "claude", "claude,codex"]) {
		const { s } = await blockBox({ targets: ALL });
		edit(s);
		giveRule(s, "A new rule.");
		const answers = { ...THEIRS, confirm: true };
		await runOk(s, flags("claude"), answers);
		rmSync(s.path(FILE));
		symlinkSync(s.path(FILES.codex), s.path(FILE));
		const states = await afterEachCut(
			s,
			() => runOk(s, flags(targets), answers),
			async () => {
				await runOk(s, [...flags("antigravity"), "--yes"]);
				const run = await runOk(s, flags(targets), answers);
				assert.deepEqual(questions(run), []);
				assert.match(s.read(FILES.codex), /A new rule\./, targets);
			},
		);
		assert.ok(states > 3, `only ${states} states`);
	}
});

test("an edit stays that was refused for these rules when a run with others was to replace it and was cut off", async () => {
	for (const targets of ["codex", "claude", "claude,codex"]) {
		const { s } = await blockBox({
			...{ targets: ALL, on: ["claude", "codex"], text: "orig\n" },
			links: { codex: "claude" },
		});
		edit(s);
		const edited = s.read(FILE);
		giveRule(s, "A new rule.");
		await runOk(s, flags(targets), { ...THEIRS, confirm: true });
		giveRule(s, "Another rule.");
		const ours = Object.fromEntries(ALL.map((agent) => [idOf(agent), "ours"]));
		let pending = 0;
		await afterEachCut(
			s,
			() => runOk(s, flags(targets), { ...ours, confirm: true }),
			async () => {
				if (s.read(FILE) !== edited) return;
				if (items(s, "block").some(({ status }) => status === "pending")) {
					pending++;
				}
				giveRule(s, "A new rule.");
				await runOk(s, flags("claude,codex"), { ...THEIRS, confirm: true });
				assert.equal(s.read(FILE), edited, targets);
				giveRule(s, "Another rule.");
			},
		);
		assert.ok(pending);
	}
});

test("an answer holds after its edit was undone while every agent known at the file has it", async () => {
	const known = {
		"agents that have the block": () => {},
		"agents that had it": (s) => runOk(s, ["remove", "fx-rules", "--yes"]),
	};
	for (const [who, leave] of Object.entries(known)) {
		const links = { codex: "claude" };
		const on = ["claude", "codex"];
		const { s, unedited } = await blockBox({ targets: ALL, on, links });
		edit(s);
		giveRule(s, "A new rule.");
		await runOk(s, flags("claude"), { ...THEIRS, confirm: true });
		await leave(s);
		s.write(FILE, unedited);

		// Also for one that reads the file only from now on.
		symlinkSync(s.path(FILE), s.path(FILES.antigravity));
		for (const targets of ["antigravity", ...on]) {
			let before;
			for (const isRepeated of [false, true]) {
				const run = await runOk(s, flags(targets), { confirm: true });
				assert.deepEqual(questions(run), [], who);
				assert.match(run.out, /the rules block: kept earlier/, who);
				assert.equal(s.read(FILE), unedited, who);
				if (isRepeated) assert.deepEqual(s.snapshot(), before, who);
				before = s.snapshot();
			}
		}

		giveRule(s, "A newer rule.");
		await runOk(s, [...flags("antigravity"), "--yes"]);
		assert.match(s.read(FILE), /A newer rule\./);
	}
});

// The other agent's block is the file's too, so an answer given under the first one's name has
// nothing more to say once the block is creedify's.
test("an answer goes with the edit when another agent still reads the file", async () => {
	for (const other of ["claude", "codex"]) {
		const links = { codex: "claude" };
		const { s, unedited } = await editedBox({ links });
		await untick(s, [other]);
		s.write(FILE, unedited);
		giveRule(s, "A new rule.");
		await runOk(s, [...flags(other), "--yes"]);
		assert.match(s.read(FILE), /A new rule\./);
		assert.deepEqual(s.json(STATE).kept, []);
	}
});

const SCRIPTS = { memorize: (s) => memorize(s, "memo"), render };

for (const [name, script] of Object.entries(SCRIPTS)) {
	test(`${name} does not take a kept edit once its part came back`, async () => {
		const { s, edited } = await editedBox();
		await untick(s, ["codex"]);
		await comeBack(s);
		await untick(s, ["claude"]);
		const { code, stdout } = await script(s);
		assert.equal(code, 0);
		assert.match(stdout, /the rules block was edited by hand/);
		assert.equal(s.read(FILE), edited);
		assert.ok(!s.exists(FILES.codex));
	});

	test(`${name} writes no block where the only one was left, and says how to get one`, async () => {
		for (const erased of [false, true]) {
			const { s } = await editedBox({ asked: false });
			await runOk(s, ["remove", "fx-rules", "--yes"]);
			if (erased) s.write(FILE, "mine\n");
			const before = s.read(FILE);
			const { code, stdout } = await script(s);
			assert.equal(code, 0);
			assert.equal(s.read(FILE), before);
			assert.ok(!s.exists(FILES.codex));
			assert.match(stdout, /No rules block is installed/);
			assert.ok(stdout.includes(`~/${FILE}`), stdout);
			assert.match(stdout, /run \.\/install\.sh and choose fx-rules/);
			await comeBack(s);
			assert.equal(/BY HAND/.test(s.read(FILE)), !erased);
			assert.match(s.read(FILE), /END PERSONAL-PREFERENCES/);
		}
	});
}

test("the scripts name a file that two agents shared once", async () => {
	for (const links of [{ codex: "claude" }, { claude: "codex" }]) {
		const { s } = await blockBox({ links });
		await dropPart(s, "claude");
		edit(s);
		await runOk(s, ["remove", "fx-rules", "--yes"]);
		for (const script of Object.values(SCRIPTS)) {
			const { stdout } = await script(s);
			const named = stdout.match(/~\/\S+\.md/g);
			assert.deepEqual(named, [`~/${FILES[Object.values(links)[0]]}`]);
		}
	}
});

test("a damaged list of left blocks ends no run in an error of its own", async () => {
	const block = {
		...{ kind: "block", target: "claude", location: FILE, part: "fx-rules" },
		...{ value: "x", origin: "added", prior: { present: false } },
		status: "done",
	};
	for (const [left, named] of [
		["x", /is damaged at "left"/],
		[{}, /is damaged at "left"/],
		[[null, 5, "x", {}, [block]], null],
		[[{ kind: "block" }], /the record names block/],
		[[{ ...block, location: 5 }], /the record names block 5/],
		[
			[{ ...block, target: "other", location: ".other/AGENTS.md" }],
			/the record names block "\.other\/AGENTS\.md"/,
		],
		[[{ ...block, prior: undefined }], /the record names block/],
	]) {
		const isWhole = named?.source.includes("damaged");
		for (const argv of [
			[...flags("claude,codex"), "--yes"],
			["remove", "fx-skills", "--yes"],
			["remove", "--yes"],
		]) {
			const { s } = await blockBox();
			giveRule(s, "A new rule.");
			editState(s, (state) => (state.left = left));
			const run = await s.run(argv);
			const isSaid = isWhole || (named && argv.join() === "remove,--yes");
			assert.equal(run.code, isSaid ? 1 : 0, `${argv}: ${run.out}`);
			if (isSaid) assert.match(run.out, named);
		}
	}
});
