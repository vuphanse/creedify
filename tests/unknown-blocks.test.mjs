// A rules block that creedify has on no record can be an edit of the user's, so it is asked about and
// stays under `--yes`. Only creedify's own and those from before its first block are replaced as they are.
import assert from "node:assert/strict";
import { cpSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { test } from "node:test";
import { BEGIN, END } from "../src/preferences/block.mjs";
import { assertHeld } from "./helpers/changed-links.mjs";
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
const DOTFILE = "dotfiles/AGENTS.md";
const idOf = (agent) => `block:${agent}:${FILES[agent]}`;
const QUESTION = idOf("claude");

const flags = (targets) => ["--parts", "fx-rules", "--targets", targets];
const yes = (s, targets) => runOk(s, [...flags(targets), "--yes"]);
const blocks = (s) => items(s, "block").map((item) => item.target);
const giveRule = (s, id, rule) =>
	s.editPart(id, (part) => {
		part.rules = [{ id, category: "testing", rule }];
	});
const link = (s, agent, file) =>
	symlinkSync(s.path(file), s.path(FILES[agent]));
const unlink = (s, agent) => rmSync(s.path(FILES[agent]));

function edit(s, file) {
	s.write(file, s.read(file).replace("### ", "BY HAND\n\n### "));
	return s.read(file);
}

const older = (text) => `mine\n\n${BEGIN}\n${text}\n${END}\nafter\n`;

// Codex has the block in `file` through a link, and Antigravity has one of its own.
async function linkedBox(file) {
	const s = sandbox({ targets: ALL });
	s.write(file, "orig\n");
	link(s, "codex", file);
	await runOk(s, [
		...["--parts", "fx-rules,fx-skills"],
		...["--targets", "codex,antigravity", "--yes"],
	]);
	return s;
}

// What takes a block off the record while creedify cannot read its file.
const LOSES = {
	"its part is unticked for the agent": (s) =>
		runOk(s, ["--targets", "codex"], { parts: ["fx-skills"], confirm: true }),
	"the agent is unticked": (s) =>
		runOk(s, [], {
			...{ parts: ["fx-rules", "fx-skills"], targets: ["antigravity"] },
			confirm: true,
		}),
	"its part is removed": (s) => runOk(s, ["remove", "fx-rules", "--yes"]),
};

// How the file is out of reach meanwhile, and what brings Claude Code to it.
const FAR = {
	"in a file that no agent reads for a while": {
		file: DOTFILE,
		away: (s) => unlink(s, "codex"),
		back: (s) => link(s, "claude", DOTFILE),
	},
	"under a broken END line": {
		file: FILES.claude,
		away(s) {
			s.write(FILES.claude, s.read(FILES.claude).replace(END, ""));
			unlink(s, "codex");
		},
		back: (s, text) => s.write(FILES.claude, text),
	},
};

const RETURNS = {
	"under --yes": (s) => yes(s, "claude"),
	"with the answer 'keep yours'": (s) =>
		runOk(s, flags("claude"), { [QUESTION]: "theirs", confirm: true }),
};

async function assertKept(s, file, edited, back) {
	const run = await back(s);
	assert.equal(s.read(file), edited);
	assert.match(run.out, /the rules block: kept yours/);
	assert.ok(!blocks(s).includes("claude"));
	const before = s.snapshot();
	const again = await back(s);
	assert.deepEqual(questions(again), []);
	assert.match(again.out, /^Nothing to change\.$/m);
	assert.deepEqual(s.snapshot(), before);
	await runOk(s, ["remove", "--yes"]);
	assert.equal(s.read(file), edited);
}

for (const [where, { file, away, back: comesBack }] of Object.entries(FAR)) {
	for (const [losing, lose] of Object.entries(LOSES)) {
		test(`an edit ${where} outlives that ${losing}`, async () => {
			for (const asked of [true, false]) {
				for (const back of Object.values(RETURNS)) {
					const s = await linkedBox(file);
					const edited = edit(s, file);
					if (asked) await yes(s, "codex");
					away(s);
					await lose(s);
					comesBack(s, edited);
					const { out } = await back(s);
					assert.equal(s.read(file), edited);
					const said = asked ? "kept earlier" : "kept yours";
					assert.ok(out.includes(`the rules block: ${said}`), out);
					// The block was left in its file, so it is known there.
					assert.ok(blocks(s).includes("claude"));
					const before = s.snapshot();
					const again = await back(s);
					assert.deepEqual(questions(again), []);
					assert.match(again.out, /^Nothing to change\.$/m);
					assert.deepEqual(s.snapshot(), before);
					await runOk(s, ["remove", "--yes"]);
					assert.equal(s.read(file), edited);
				}
			}
		});
	}

	test(`an edit ${where} keeps its agent from getting a block of its own`, async () => {
		const change = { at: FILES.codex, was: file, now: FILES.codex };
		for (const asked of [true, false]) {
			for (const back of Object.values(RETURNS)) {
				const s = await linkedBox(file);
				const edited = edit(s, file);
				if (asked) await yes(s, "codex");
				away(s);
				// An answer that was given before does not hold for new rules.
				giveRule(s, "fx-rules", "A new rule.");
				const answers = { [idOf("codex")]: "ours", confirm: true };
				const own = (box) => runOk(box, flags("codex"), answers);
				assert.deepEqual(questions(await assertHeld(s, own, change)), []);
				comesBack(s, edited);
				const others = ["Claude Code"];
				const run = await assertHeld(s, back, { ...change, others });
				assert.deepEqual(questions(run), []);
				const remove = (box) => runOk(box, ["remove", "--yes"]);
				await assertHeld(s, remove, change);
				assert.equal(s.read(file), edited);
			}
		}
	});
}

// The user moves the file of Codex to where Claude Code reads it, and links to it for a while.
async function movedBox(sees) {
	const s = sandbox({ targets: ALL });
	s.write(FILES.codex, "orig\n");
	await yes(s, "codex,antigravity");
	cpSync(s.path(FILES.codex), s.path(FILES.claude));
	unlink(s, "codex");
	link(s, "codex", FILES.claude);
	if (sees) {
		const run = await yes(s, "codex,antigravity");
		assert.match(run.out, /^Nothing to change\.$/m);
	}
	return s;
}

for (const [how, back] of Object.entries(RETURNS)) {
	test(`an edit outlives a link that no run put on record, and an install ${how}`, async () => {
		for (const sees of [false, true]) {
			for (const leaves of [false, true]) {
				const s = await movedBox(sees);
				const edited = edit(s, FILES.claude);
				unlink(s, "codex");
				if (leaves) await runOk(s, [], { targets: ["antigravity"] });
				await assertKept(s, FILES.claude, edited, back);
			}
		}
	});
}

test("a copy of creedify's own block is brought up to date without a question", async () => {
	const s = await movedBox(false);
	unlink(s, "codex");
	giveRule(s, "fx-rules", "A new rule.");
	const run = await runOk(s, flags("claude"), { confirm: true });
	assert.deepEqual(questions(run), []);
	assert.match(s.read(FILES.claude), /A new rule\./);
	await runOk(s, ["remove", "--yes"]);
	// The line breaks that creedify added stay, since no run saw where the file came from.
	assert.equal(s.read(FILES.claude), "orig\n\n\n");
});

const blockOf = (text) => text.slice(text.indexOf(BEGIN));

// How a file of the user's, that starts with `own`, comes to hold the block that creedify has on record
// for Codex, before Claude Code gets one, and what of it is not the block. A moved file can keep line
// breaks that creedify added.
const ARRIVALS = {
	async "was moved"(s, own) {
		s.write(FILES.antigravity, own);
		await yes(s, "codex,antigravity");
		renameSync(s.path(FILES.antigravity), s.path(FILES.claude));
		return `${own.trimEnd()}\n\n\n`;
	},
	async "was there before creedify"(s, own) {
		await yes(s, "codex");
		const block = blockOf(s.read(FILES.codex));
		await runOk(s, ["remove", "--yes"]);
		s.write(FILES.claude, `${own}${block}`);
		await yes(s, "codex");
		return `${own}\n`;
	},
	async "got the block by hand"(s, own) {
		await yes(s, "codex");
		s.write(FILES.claude, `${own}${blockOf(s.read(FILES.codex))}`);
		return `${own}\n`;
	},
};

for (const [how, arrive] of Object.entries(ARRIVALS)) {
	test(`a file that ${how} keeps the user's line breaks around a block like another one`, async () => {
		for (const own of ["mine", "mine\n", "mine\n\n"]) {
			for (const other of ["orig", "orig\n\n"]) {
				for (const isNew of [true, false]) {
					const s = sandbox({ targets: ALL });
					s.write(FILES.codex, other);
					const left = await arrive(s, own);
					if (isNew) giveRule(s, "fx-rules", "A new rule.");
					const run = await runOk(s, flags("claude"), { confirm: true });
					assert.deepEqual(questions(run), []);
					await runOk(s, ["remove", "--yes"]);
					const what = JSON.stringify([own, other, isNew]);
					assert.equal(s.read(FILES.claude), left, what);
					assert.equal(s.read(FILES.codex), other, what);
				}
			}
		}
	});
}

test("a file of the user's stays that holds nothing but a block like one in a file of creedify's", async () => {
	for (const own of ["", "\n"]) {
		const s = sandbox();
		await yes(s, "codex");
		s.write(FILES.claude, `${own}${s.read(FILES.codex)}`);
		await yes(s, "claude");
		await runOk(s, ["remove", "--yes"]);
		assert.ok(!s.exists(FILES.codex));
		assert.equal(s.read(FILES.claude), `${own}\n`);
	}
});

test("a copy of an edit is asked about although a run was cut off that was to replace the edit", async () => {
	const s = sandbox();
	await yes(s, "codex");
	const edited = edit(s, FILES.codex);
	giveRule(s, "fx-rules", "A new rule.");
	const answers = { [idOf("codex")]: "ours", confirm: true };
	let pending = 0;
	await afterEachCut(
		s,
		() => runOk(s, flags("codex"), answers),
		async () => {
			if (s.read(FILES.codex) !== edited) return;
			if (items(s, "block")[0].status === "pending") pending++;
			s.write(FILES.claude, edited);
			const { out } = await yes(s, "claude");
			assert.match(out, /the rules block: kept yours/);
			assert.equal(s.read(FILES.claude), edited);
		},
	);
	assert.ok(pending);
});

test("a copy of an edit is asked about although the edit was to be replaced by a link that is gone", async () => {
	const s = sandbox({ targets: ALL });
	s.write(FILES.codex, "orig\n");
	link(s, "claude", FILES.codex);
	await yes(s, "claude");
	const edited = edit(s, FILES.codex);
	giveRule(s, "fx-rules", "A new rule.");
	const answers = { [QUESTION]: "ours", confirm: true };
	let pending = 0;
	await afterEachCut(
		s,
		() => runOk(s, flags("claude"), answers),
		async () => {
			if (s.read(FILES.codex) !== edited) return;
			if (items(s, "block")[0].status === "pending") pending++;
			unlink(s, "claude");
			s.write(FILES.antigravity, edited);
			const { out } = await yes(s, "antigravity");
			assert.match(out, /the rules block: kept yours/);
			assert.equal(s.read(FILES.antigravity), edited);
		},
	);
	assert.ok(pending);
});

test("the answer 'creedify's' about a block on no record replaces it", async () => {
	const s = await movedBox(false);
	edit(s, FILES.claude);
	unlink(s, "codex");
	const answers = { [QUESTION]: "ours", confirm: true };
	const run = await runOk(s, flags("claude"), answers);
	const [question] = questions(run);
	assert.match(question.text, /creedify has no record of/);
	assert.doesNotMatch(s.read(FILES.claude), /BY HAND/);
	assert.ok(blocks(s).includes("claude"));
	assert.match((await yes(s, "claude")).out, /^Nothing to change\.$/m);
});

test("a kept block on no record is asked about again when creedify's own changes", async () => {
	const s = await movedBox(false);
	const edited = edit(s, FILES.claude);
	unlink(s, "codex");
	await yes(s, "claude");
	giveRule(s, "fx-rules", "A new rule.");
	const run = await RETURNS["with the answer 'keep yours'"](s);
	assert.deepEqual(
		questions(run).map(({ id }) => id),
		[QUESTION],
	);
	assert.equal(s.read(FILES.claude), edited);
	// Without a block there is nothing to keep.
	s.write(FILES.claude, "mine\n");
	await yes(s, "claude");
	assert.match(s.read(FILES.claude), /^mine\n\n<!-- BEGIN[^]*A new rule\./);
});

test("a run names the agent whose rules have no block of creedify's to go into", async () => {
	for (const [how, back] of Object.entries(RETURNS)) {
		const s = await movedBox(false);
		edit(s, FILES.claude);
		unlink(s, "codex");
		giveRule(s, "fx-skills", "A rule of the skills.");
		await runOk(s, [
			...["--parts", "fx-skills"],
			...["--targets", "claude,codex,antigravity", "--yes"],
		]);
		const named = /the rules of .*which is not installed on Claude Code;/;
		assert.doesNotMatch((await back(s)).out, named, how);
		const all = ["--parts", "fx-rules,fx-skills", "--targets", "claude"];
		for (const argv of [all, all]) {
			assert.match((await runOk(s, [...argv, "--yes"])).out, named, how);
		}
	}
});

test("two agents that read one block on no record are asked about it once", async () => {
	const s = await linkedBox(DOTFILE);
	const edited = edit(s, DOTFILE);
	unlink(s, "codex");
	await runOk(s, [], { targets: ["antigravity"] });
	for (const agent of ["claude", "codex"]) link(s, agent, DOTFILE);
	const answers = { [QUESTION]: "theirs", [idOf("codex")]: "theirs" };
	const both = { ...answers, confirm: true };
	const first = await runOk(s, flags("claude,codex"), both);
	assert.equal(questions(first).length, 1);
	for (const targets of ["claude", "codex", "claude,codex"]) {
		const run = await runOk(s, flags(targets), both);
		assert.deepEqual(questions(run), []);
	}
	assert.equal(s.read(DOTFILE), edited);
});

// Blocks that an older tool wrote for both agents before creedify came.
function olderBox(targets = ["claude", "codex"]) {
	const s = sandbox({ targets });
	for (const agent of ["claude", "codex"]) {
		s.write(FILES[agent], older(`old rules of ${agent}`));
	}
	return s;
}

test("a block from before creedify is replaced whenever its agent gets the part", async () => {
	for (const between of [
		() => {},
		(s) => runOk(s, ["remove", "fx-rules", "--yes"]),
		(s) => giveRule(s, "fx-rules", "A new rule."),
	]) {
		const s = olderBox();
		await runOk(s, [...flags("claude"), "--parts", "fx-skills", "--yes"]);
		await yes(s, "claude");
		assert.doesNotMatch(s.read(FILES.claude), /old rules/);
		assert.equal(s.read(FILES.codex), older("old rules of codex"));
		await between(s);
		const run = await runOk(s, flags("codex"), { confirm: true });
		assert.deepEqual(questions(run), []);
		assert.doesNotMatch(s.read(FILES.codex), /old rules/);
		assert.ok(blocks(s).includes("codex"));
	}
});

// What the user puts into Claude Code's file after they were asked about the block there.
const PUT_BACK = {
	"the text from before creedify": () => older("old rules of claude"),
	// Codex still has it: the run that asks is not for Codex.
	"an earlier text of creedify's": (s) =>
		`mine\n\n${blockOf(s.read(FILES.codex))}`,
};

// What takes the part of the block from Claude Code, which has another one too.
const CLAUDE_LEAVES = {
	"its part is removed": LOSES["its part is removed"],
	"its agent is unticked": (s) =>
		runOk(s, [], { targets: ["codex"], confirm: true }),
	"its part is unticked for the agent": (s) =>
		runOk(s, ["--targets", "claude"], { parts: ["fx-skills"], confirm: true }),
	async "its part names the agent no more"(s) {
		s.editPart("fx-rules", (part) => (part.targets = ["codex"]));
		await yes(s, "claude,codex");
		s.editPart("fx-rules", (part) => (part.targets = ALL));
	},
};

for (const [what, textOf] of Object.entries(PUT_BACK)) {
	// Claude Code's block was refused, and then the user put this text there.
	async function refusedBox() {
		const s = olderBox(ALL);
		await yes(s, "codex");
		giveRule(s, "fx-rules", "A new rule.");
		s.write(FILES.claude, older("newer rules of claude"));
		assert.match((await yes(s, "claude")).out, /the rules block: kept yours/);
		const text = textOf(s);
		s.write(FILES.claude, text);
		return { s, text };
	}
	const confirmed = (s, targets) => runOk(s, flags(targets), { confirm: true });

	test(`the answer 'keep yours' about a block on no record holds for ${what}`, async () => {
		const { s, text } = await refusedBox();
		const before = s.snapshot();
		const run = await confirmed(s, "claude");
		assert.deepEqual(questions(run), []);
		assert.match(run.out, /the rules block: kept earlier/);
		assert.deepEqual(s.snapshot(), before);

		giveRule(s, "fx-rules", "A newer rule.");
		assert.match((await yes(s, "claude")).out, /the rules block: kept yours/);
		assert.equal(s.read(FILES.claude), text);
	});

	test(`the answer 'creedify's' ends an earlier 'keep yours' about ${what}`, async () => {
		const { s } = await refusedBox();
		giveRule(s, "fx-rules", "A newer rule.");
		const answers = { [QUESTION]: "ours", confirm: true };
		const run = await runOk(s, flags("claude"), answers);
		assert.deepEqual(
			questions(run).map(({ id }) => id),
			[QUESTION],
		);
		assert.match(s.read(FILES.claude), /A newer rule\./);

		giveRule(s, "fx-rules", "The newest rule.");
		assert.deepEqual(questions(await confirmed(s, "claude")), []);
		assert.match(s.read(FILES.claude), /The newest rule\./);
	});

	for (const [how, leave] of Object.entries(CLAUDE_LEAVES)) {
		test(`the answer 'keep yours' about ${what} outlives that ${how}`, async () => {
			const { s, text } = await refusedBox();
			await runOk(s, ["--parts", "fx-skills", "--targets", "claude", "--yes"]);
			await leave(s);
			assert.match((await yes(s, "claude")).out, /the rules block: kept/);
			assert.equal(s.read(FILES.claude), text);
			// Without a block there is nothing to keep, and the answer goes.
			s.write(FILES.claude, "mine\n");
			await yes(s, "claude");
			assert.ok(blocks(s).includes("claude"));
			assert.deepEqual(s.json(STATE).kept, []);
		});
	}

	test(`the answer about ${what} holds for another agent that reads the file`, async () => {
		const { s, text } = await refusedBox();
		link(s, "antigravity", FILES.claude);
		const { out } = await yes(s, "antigravity");
		assert.match(out, /the rules block: kept earlier/);
		assert.equal(s.read(FILES.claude), text);
		giveRule(s, "fx-rules", "A newer rule.");
		const answers = { [idOf("antigravity")]: "theirs", confirm: true };
		const run = await runOk(s, flags("antigravity"), answers);
		assert.equal(questions(run).length, 1);
		assert.equal(s.read(FILES.claude), text);
	});
}

// The file that Claude Code is linked to, and how Codex comes to be the only one to read it.
const LINKED = {
	"in the other agent's file": { file: FILES.codex, said: "kept earlier" },
	"in a file that both are linked to": {
		file: DOTFILE,
		said: "kept earlier",
		before: (s) => link(s, "codex", DOTFILE),
	},
	"in a file that was moved since": {
		file: FILES.codex,
		said: "kept yours",
		after(s) {
			s.write(DOTFILE, s.read(FILES.codex));
			unlink(s, "codex");
			link(s, "codex", DOTFILE);
		},
	},
};

// Claude Code's block, which it has by a link, was refused.
async function refusedLink({ file, before = () => {} }) {
	const s = sandbox({ targets: ALL });
	s.write(file, older("old rules"));
	link(s, "claude", file);
	before(s);
	await yes(s, "antigravity");
	s.write(file, older("newer rules"));
	assert.match((await yes(s, "claude")).out, /the rules block: kept yours/);
	return s;
}

for (const [where, linked] of Object.entries(LINKED)) {
	test(`an answer about a block ${where} outlives the link by which it was given`, async () => {
		const { file, said, after = () => {} } = linked;
		const s = await refusedLink(linked);
		s.write(file, older("old rules"));
		unlink(s, "claude");
		after(s);
		const { out } = await yes(s, "codex");
		assert.ok(out.includes(`the rules block: ${said}`), out);
		assert.equal(s.read(FILES.codex), older("old rules"));
	});
}

// How a block that Claude Code refused through a link becomes creedify's in a run for Codex alone.
const AGREED = {
	"replaces it": (s) =>
		runOk(s, flags("codex"), { [idOf("codex")]: "ours", confirm: true }),
	async "finds its own there"(s) {
		await yes(s, "antigravity");
		s.write(FILES.codex, `mine\n\n${blockOf(s.read(FILES.antigravity))}`);
		await yes(s, "codex");
	},
};

for (const [how, agree] of Object.entries(AGREED)) {
	test(`an answer given through a link ends when a run for another agent ${how}`, async () => {
		const s = await refusedLink({ file: FILES.codex });
		giveRule(s, "fx-rules", "A new rule.");
		await agree(s);
		assert.deepEqual(s.json(STATE).kept, []);

		// So nobody has refused a copy of creedify's block that comes there once it has been taken out.
		await runOk(s, ["--parts", "fx-skills", "--targets", "codex", "--yes"]);
		await runOk(s, ["remove", "fx-rules", "--yes"]);
		await yes(s, "antigravity");
		s.write(FILES.codex, `mine\n\n${blockOf(s.read(FILES.antigravity))}`);
		giveRule(s, "fx-rules", "A newer rule.");
		assert.doesNotMatch((await yes(s, "codex")).out, /kept/);
		assert.match(s.read(FILES.codex), /A newer rule\./);
	});
}

// What creedify does with a file of Claude Code's own, once that is not linked to the dotfile any more.
const ELSEWHERE = {
	"writes a block": (s) => yes(s, "claude"),
	async "writes a block and takes it out"(s) {
		await yes(s, "claude");
		await runOk(s, ["remove", "fx-rules", "--yes"]);
	},
	async "finds its own block"(s) {
		await yes(s, "antigravity");
		s.write(FILES.claude, `own\n\n${blockOf(s.read(FILES.antigravity))}`);
		await yes(s, "claude");
	},
	async "leaves an edit"(s) {
		await yes(s, "claude");
		edit(s, FILES.claude);
		giveRule(s, "fx-rules", "A new rule.");
		await yes(s, "claude");
	},
};

for (const [what, act] of Object.entries(ELSEWHERE)) {
	test(`an answer about a file outlives that creedify ${what} in another one`, async () => {
		const s = await refusedLink({ file: DOTFILE });
		s.write(DOTFILE, older("old rules"));
		unlink(s, "claude");
		s.write(FILES.claude, "own\n");
		await runOk(s, ["--parts", "fx-skills", "--targets", "claude", "--yes"]);
		await act(s);
		link(s, "codex", DOTFILE);
		assert.match((await yes(s, "codex")).out, /the rules block: kept/);
		assert.equal(s.read(DOTFILE), older("old rules"));
	});
}

test("an answer about a file does not hold back the block that its agent has in another one", async () => {
	const s = await refusedLink({ file: DOTFILE });
	unlink(s, "claude");
	s.write(FILES.claude, "own\n");
	const first = await yes(s, "claude");
	assert.match(first.out, /the rules block/);
	const declined = s.read(FILES.claude);
	giveRule(s, "fx-rules", "A new rule.");
	await yes(s, "claude");
	assert.match(s.read(FILES.claude), /A new rule\./);
	// The value that was declined for the dotfile is due again.
	s.editPart("fx-rules", (part) => delete part.rules);
	assert.doesNotMatch((await yes(s, "claude")).out, /kept/);
	assert.equal(s.read(FILES.claude), declined);
});

test("an answer without its file, as an earlier version kept it, is asked for again and replaces nothing", async () => {
	const s = await refusedLink(LINKED["in the other agent's file"]);
	editState(s, ({ kept }) => kept.forEach((answer) => delete answer.file));
	s.write(FILES.codex, older("old rules"));
	assert.match((await yes(s, "claude")).out, /the rules block: kept yours/);
	assert.match((await yes(s, "claude")).out, /the rules block: kept earlier/);
	assert.match((await yes(s, "codex")).out, /the rules block: kept earlier/);
	assert.equal(s.read(FILES.codex), older("old rules"));
});

test("a block from before creedify that has changed since its first one is asked about", async () => {
	const s = olderBox();
	await yes(s, "claude");
	const changed = older("newer rules of codex");
	s.write(FILES.codex, changed);
	assert.match((await yes(s, "codex")).out, /the rules block: kept yours/);
	assert.equal(s.read(FILES.codex), changed);

	// Not one that changed before that.
	const other = olderBox();
	await runOk(other, ["--parts", "fx-skills", "--yes"]);
	other.write(FILES.codex, changed);
	await yes(other, "claude");
	await yes(other, "codex");
	assert.doesNotMatch(other.read(FILES.codex), /newer rules/);
});

test("a run that is cut off after its first block still knows those from before", async () => {
	const s = olderBox();
	await yes(s, "claude");
	const { blocksBefore } = s.json(STATE);
	assert.equal(blocksBefore.length, 2);
	editState(s, (state) => {
		for (const item of state.items) item.status = "pending";
	});
	await yes(s, "claude,codex");
	assert.doesNotMatch(s.read(FILES.codex), /old rules/);
	assert.deepEqual(s.json(STATE).blocksBefore, blocksBefore);
});

// A record that a version without the list of blocks from before has written.
test("a record without the blocks from before creedify counts a block on it as the first one", async () => {
	for (const [parts, isReplaced] of [
		["fx-rules", false],
		["fx-skills", true],
	]) {
		const s = olderBox();
		await runOk(s, ["--parts", parts, "--targets", "claude", "--yes"]);
		editState(s, (state) => delete state.blocksBefore);
		const before = s.snapshot();
		const again = ["--parts", parts, "--targets", "claude", "--yes"];
		assert.match((await runOk(s, again)).out, /^Nothing to change\.$/m);
		assert.deepEqual(s.snapshot(), before);
		await yes(s, "codex");
		assert.equal(!/old rules/.test(s.read(FILES.codex)), isReplaced);
	}
});

const NAMED =
	/rules block in ~\/\.claude\/CLAUDE\.md: creedify has no record of it/;

// Blocks of Claude Code's on no record that were not there before creedify's first one.
const STRANGE = {
	"an edit": (s) => edit(s, FILES.claude),
	"a copy of creedify's own": () => {},
	async "a kept edit"(s) {
		edit(s, FILES.claude);
		await yes(s, "claude");
	},
	async "an edit where no block is installed"(s) {
		edit(s, FILES.claude);
		await runOk(s, ["--parts", "fx-skills", "--targets", "claude", "--yes"]);
		await runOk(s, ["remove", "fx-rules", "--yes"]);
	},
};

for (const [what, prepare] of Object.entries(STRANGE)) {
	test(`a full removal leaves and names a block on no record that is ${what}`, async () => {
		const s = await movedBox(false);
		unlink(s, "codex");
		await prepare(s);
		const text = s.read(FILES.claude);
		for (const how of ["--dry-run", "--yes"]) {
			assert.match((await runOk(s, ["remove", how])).out, NAMED);
		}
		assert.equal(s.read(FILES.claude), text);
	});
}

test("a removal names no block that is from before creedify, or while other parts stay", async () => {
	const before = olderBox();
	await yes(before, "codex");
	const moved = await movedBox(false);
	edit(moved, FILES.claude);
	unlink(moved, "codex");
	const usual = sandbox({ targets: ALL });
	await yes(usual, ALL.join());
	for (const [s, ...parts] of [[before], [moved, "fx-rules"], [usual]]) {
		await runOk(s, ["--parts", "fx-skills", "--targets", "codex", "--yes"]);
		const { out } = await runOk(s, ["remove", ...parts, "--yes"]);
		assert.doesNotMatch(out, /creedify has no record of it/);
	}
});

test("after a full removal the next install replaces a block that stayed", async () => {
	const s = await movedBox(false);
	edit(s, FILES.claude);
	unlink(s, "codex");
	await yes(s, "claude");
	await runOk(s, ["remove", "--yes"]);
	assert.match(s.read(FILES.claude), /BY HAND/);
	await yes(s, "codex");
	await yes(s, "claude");
	assert.doesNotMatch(s.read(FILES.claude), /BY HAND/);
});

const SCRIPTS = {
	memorize: (s, id = "memo") => memorize(s, id),
	render: (s) => render(s),
};

for (const [name, script] of Object.entries(SCRIPTS)) {
	test(`${name} leaves a block alone that creedify has on no record`, async () => {
		const s = await movedBox(false);
		const edited = edit(s, FILES.claude);
		unlink(s, "codex");
		await yes(s, "claude");
		const some = await script(s);
		assert.equal(some.code, 0, some.stderr);
		assert.equal(s.read(FILES.claude), edited);
		assert.deepEqual(blocks(s), ["codex", "antigravity"]);

		// Also when it is the only one.
		await runOk(s, [], {
			...{ parts: ["fx-rules"], targets: ["claude"] },
			[QUESTION]: "theirs",
		});
		assert.deepEqual(blocks(s), []);
		const none = await script(s, "another");
		assert.equal(none.code, 0, none.stderr);
		assert.equal(s.read(FILES.claude), edited);
		assert.ok(!s.exists(FILES.antigravity));
		assert.match(none.stdout, /No rules block is installed/);
		assert.ok(none.stdout.includes(`~/${FILES.claude}`), none.stdout);
	});

	test(`${name} writes no block after the part of the block was removed`, async () => {
		const s = sandbox({ targets: ALL });
		await runOk(s, ["--parts", "fx-rules,fx-skills", "--yes"]);
		await runOk(s, ["remove", "fx-rules", "--yes"]);
		const { code, stdout } = await script(s);
		assert.equal(code, 0);
		assert.match(stdout, /No rules block is installed/);
		for (const file of Object.values(FILES)) assert.ok(!s.exists(file), file);
	});
}

test("damaged blocks from before creedify end no run in an error of its own", async () => {
	for (const [blocksBefore, isNamed] of [
		["x", true],
		[{}, true],
		[5, true],
		[null, false],
		[[null, 5, {}, ["x"]], false],
	]) {
		for (const argv of [
			[...flags("claude"), "--yes"],
			["remove", "--yes"],
		]) {
			const s = sandbox();
			await yes(s, "codex");
			editState(s, (state) => (state.blocksBefore = blocksBefore));
			const run = await s.run(argv);
			assert.equal(run.code, isNamed ? 1 : 0, run.out);
			if (isNamed) assert.match(run.out, /is damaged at "blocksBefore"/);
		}
	}
});
