// An agent's instruction path can lead to another file than the one that creedify last wrote its block to:
// a regular file became a link, a link became a regular file, or a link leads elsewhere. No run touches
// either file then. It names both and says what to do by hand.
import assert from "node:assert/strict";
import { mkdirSync, rmSync } from "node:fs";
import { test } from "node:test";
import { BEGIN } from "../src/preferences/block.mjs";
import {
	assertHeld,
	assertNoneHeld,
	copyBlock,
	deleteBlock,
	linkTo,
	move,
} from "./helpers/changed-links.mjs";
import { afterEachCut, cutBeforeWrite } from "./helpers/cut-off.mjs";
import { items, questions, STATE } from "./helpers/install.mjs";
import { OURS_EVERYWHERE, runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { memorize, render } from "./helpers/scripts.mjs";

const CLAUDE = ".claude/CLAUDE.md";
const CODEX = ".codex/AGENTS.md";
const ANTIGRAVITY = ".gemini/AGENTS.md";
const A = "dotfiles/A.md";
const B = "dotfiles/B.md";
const SAVED = "saved.md";
const AGENTS = ["claude", "codex", "antigravity"];
const PARTS = ["fx-rules", "fx-skills"];

const flags = (agents) => ["--parts", PARTS.join(), "--targets", agents.join()];
const giveRule = (s, id, rule) =>
	s.editPart(id, (part) => {
		part.rules = [{ id, category: "testing", rule }];
	});
const textOf = (s, file) => (s.exists(file) ? s.read(file) : null);
const blocks = (s) => items(s, "block").map(({ target }) => target);

// How the home is before the first install, for whom that is, and what the user does then. `back` undoes
// it. `at` is the path that changed, and `others` read one of the two files by a path that did not.
const CHANGES = {
	"a regular file became a link to a file with the block": {
		...{ at: CLAUDE, was: CLAUDE, now: A },
		files: { [CLAUDE]: "mine\n\n" },
		change(s) {
			copyBlock(s, CLAUDE, A, "work\n\n");
			move(s, CLAUDE, SAVED);
			linkTo(s, CLAUDE, A);
		},
		back(s) {
			rmSync(s.path(CLAUDE));
			move(s, SAVED, CLAUDE);
		},
	},
	"a regular file became a link to a file without a block": {
		...{ at: CLAUDE, was: CLAUDE, now: A },
		files: { [CLAUDE]: "mine", [A]: "work\n" },
		change(s) {
			move(s, CLAUDE, SAVED);
			linkTo(s, CLAUDE, A);
		},
		back(s) {
			rmSync(s.path(CLAUDE));
			move(s, SAVED, CLAUDE);
		},
	},
	"a link became a regular file with the block": {
		...{ at: CLAUDE, was: A, now: CLAUDE },
		files: { [A]: "work\n\n" },
		links: { [CLAUDE]: A },
		change(s) {
			rmSync(s.path(CLAUDE));
			copyBlock(s, A, CLAUDE, "mine\n\n");
		},
		back: (s) => linkTo(s, CLAUDE, A),
	},
	"a link became a regular file without a block": {
		...{ at: CLAUDE, was: A, now: CLAUDE },
		files: { [A]: "work" },
		links: { [CLAUDE]: A },
		change(s) {
			rmSync(s.path(CLAUDE));
			s.write(CLAUDE, "mine\n");
		},
		back: (s) => linkTo(s, CLAUDE, A),
	},
	"a link went and left nothing": {
		...{ at: CLAUDE, was: A, now: CLAUDE },
		files: { [A]: "work\n" },
		links: { [CLAUDE]: A },
		change: (s) => rmSync(s.path(CLAUDE)),
		back: (s) => linkTo(s, CLAUDE, A),
	},
	"a link leads to another file": {
		...{ at: CLAUDE, was: A, now: B },
		files: { [A]: "work\n\n", [B]: "mine\n\n" },
		links: { [CLAUDE]: A },
		change: (s) => linkTo(s, CLAUDE, B),
		back: (s) => linkTo(s, CLAUDE, A),
	},
	"a link leads to a file that is not there": {
		...{ at: CLAUDE, was: A, now: B },
		files: { [A]: "work" },
		links: { [CLAUDE]: A },
		change: (s) => linkTo(s, CLAUDE, B),
		back: (s) => linkTo(s, CLAUDE, A),
	},
	"a link leads to another agent's file": {
		...{ at: CLAUDE, was: A, now: CODEX, others: ["Codex"] },
		agents: ["claude", "codex"],
		files: { [A]: "work\n", [CODEX]: "other\n\n" },
		links: { [CLAUDE]: A },
		change: (s) => linkTo(s, CLAUDE, CODEX),
		back: (s) => linkTo(s, CLAUDE, A),
	},
	"one of two links to a file became a regular file": {
		...{ at: CLAUDE, was: A, now: CLAUDE, others: ["Codex"] },
		agents: ["claude", "codex"],
		files: { [A]: "work" },
		links: { [CLAUDE]: A, [CODEX]: A },
		change(s) {
			rmSync(s.path(CLAUDE));
			s.write(CLAUDE, "mine");
		},
		back: (s) => linkTo(s, CLAUDE, A),
	},
	"a link was turned round": {
		...{ at: CLAUDE, was: A, now: CLAUDE },
		files: { [A]: "work\n\n" },
		links: { [CLAUDE]: A },
		change(s) {
			rmSync(s.path(CLAUDE));
			move(s, A, CLAUDE);
			linkTo(s, A, CLAUDE);
		},
		back(s) {
			rmSync(s.path(A));
			move(s, CLAUDE, A);
			linkTo(s, CLAUDE, A);
		},
	},
	"the folder above became a link": {
		...{ at: CODEX, was: CODEX, now: "dotfiles/codex/AGENTS.md" },
		agents: ["codex"],
		files: { [CODEX]: "mine\n" },
		change(s) {
			mkdirSync(s.path("dotfiles"));
			move(s, ".codex", "dotfiles/codex");
			linkTo(s, ".codex", "dotfiles/codex");
		},
		back(s) {
			rmSync(s.path(".codex"));
			move(s, "dotfiles/codex", ".codex");
		},
	},
};

async function installed({ agents = ["claude"], files = {}, links = {} }) {
	const s = sandbox({ targets: AGENTS });
	for (const [id, rule] of [
		["fx-rules", "First rule."],
		["fx-skills", "Rule of the skills."],
	]) {
		giveRule(s, id, rule);
	}
	for (const [file, text] of Object.entries(files)) s.write(file, text);
	for (const [from, to] of Object.entries(links)) linkTo(s, from, to);
	await runOk(s, [...flags(agents), "--yes"]);
	return s;
}

async function changed(how) {
	const s = await installed(how);
	how.change(s);
	return s;
}

const agentsOf = ({ agents = ["claude"] }) => agents;
const newRule = (s) => giveRule(s, "fx-rules", "A new rule.");
const failsWithOne = async (start) => {
	const run = await start;
	assert.equal(run.code, 1);
	return run;
};

const RUNS = {
	"an update with --yes": (s, how) => {
		newRule(s);
		return runOk(s, [...flags(agentsOf(how)), "--yes"]);
	},
	async "an update that asks"(s, how) {
		newRule(s);
		const run = await runOk(s, flags(agentsOf(how)), OURS_EVERYWHERE);
		assert.deepEqual(questions(run), []);
		return run;
	},
	"a dry run": (s, how) => {
		newRule(s);
		return runOk(s, [...flags(agentsOf(how)), "--dry-run"]);
	},
	async "a run without news"(s, how) {
		const before = s.snapshot();
		const run = await runOk(s, [...flags(agentsOf(how)), "--yes"]);
		assert.match(run.out, /^Nothing to change\.$/m);
		assert.deepEqual(s.snapshot(), before);
		return run;
	},
	"a removal with --yes": async (s) => {
		const run = await runOk(s, ["remove", "--yes"]);
		assert.ok(!s.exists(STATE));
		return run;
	},
	"a removal that asks": (s) => runOk(s, ["remove"], OURS_EVERYWHERE),
	"a dry run of a removal": (s) => runOk(s, ["remove", "--dry-run"]),
	"a removal of the part with the block": (s) =>
		runOk(s, ["remove", "fx-rules", "--yes"]),
	"a removal of another part with rules": (s) =>
		runOk(s, ["remove", "fx-skills", "--yes"]),
	"unticking its agent": (s) =>
		runOk(s, [], { targets: ["antigravity"], confirm: true }),
	memorize: (s) => failsWithOne(memorize(s, "memo")),
	render: (s) => failsWithOne(render(s)),
};

for (const [how, change] of Object.entries(CHANGES)) {
	test(`no run touches either file after ${how}`, async () => {
		for (const start of Object.values(RUNS)) {
			const s = await changed(change);
			await assertHeld(s, (box) => start(box, change), change);
		}
	});

	test(`the block is up to date and goes again once the path is back after ${how}`, async () => {
		const s = await changed(change);
		const agents = agentsOf(change);
		await RUNS["an update with --yes"](s, change);
		await runOk(s, ["--yes"]);
		await memorize(s, "memo");
		change.back(s);
		assertNoneHeld(await runOk(s, [...flags(agents), "--yes"]));
		assert.match(s.read(change.was), /A new rule\.[^]*Rule memo\./);
		await runOk(s, ["remove", "--yes"]);
		for (const [file, text] of Object.entries(change.files)) {
			assert.equal(textOf(s, file), text, file);
		}
	});

	test(`the steps in the report lead to a new block in the file of now after ${how}`, async () => {
		const s = await changed(change);
		const agents = agentsOf(change);
		const install = (box) => runOk(box, [...flags(agents), "--yes"]);
		const { out } = await assertHeld(s, install, change);
		const listed = out.match(/to its END line, in (.*?), then run /)?.[1] ?? "";
		const holds = listed.split(" and in ").filter(Boolean);
		for (const file of holds) deleteBlock(s, file.slice(2));
		const again = await assertHeld(s, install, change);
		assert.doesNotMatch(again.out, /delete the block by hand/);
		const texts = () => [change.was, change.now].map((file) => textOf(s, file));
		const before = texts();
		// The commands are run as they are printed, so that none of them needs a word more.
		const printed = again.out.match(
			/, or run \.\/install\.sh (.*) and \.\/install\.sh (.*)$/m,
		);
		const [remove, anew] = printed.slice(1).map((argv) => argv.split(" "));
		await runOk(s, [...remove, "--yes"]);
		assert.deepEqual(texts(), before);
		assert.ok(!s.json(STATE).left.some(({ target }) => target === agents[0]));

		assertNoneHeld(await runOk(s, [...anew, "--yes"]));
		assert.match(s.read(change.now), /First rule\./);
		assert.deepEqual(blocks(s).sort(), [...agents].sort());
		await runOk(s, ["remove", "--yes"]);
		assert.deepEqual(texts(), before);
	});
}

test("the line names the files, the path, who else is held back and each step", async () => {
	const lineOf = (run) =>
		run.out.split("\n").findLast((line) => line.includes("last wrote it to"));
	const back = "put ~/.claude/CLAUDE.md back as before and run ./install.sh";
	const byHand =
		"delete the block by hand, from its BEGIN line to its END line, in";
	const anew =
		"run ./install.sh remove fx-rules and ./install.sh --parts fx-rules";
	const expected = {
		"a link leads to another agent's file": [
			"~/.claude/CLAUDE.md: the rules block: creedify last wrote it to ~/dotfiles/A.md, and ~/.codex/AGENTS.md is read in its place now, so neither file was touched for Claude Code, nor for another agent that reads one of them (Codex)",
			`${back}, or ${byHand} ~/dotfiles/A.md and in ~/.codex/AGENTS.md, then ${anew}`,
		],
		"a link leads to a file that is not there": [
			"~/.claude/CLAUDE.md: the rules block: creedify last wrote it to ~/dotfiles/A.md, and ~/dotfiles/B.md, which does not exist, is read in its place now, so neither file was touched for Claude Code",
			`${back}, or ${byHand} ~/dotfiles/A.md, then ${anew}`,
		],
		"a regular file became a link to a file without a block": [
			"~/.claude/CLAUDE.md: the rules block: creedify last wrote it to ~/.claude/CLAUDE.md, and ~/dotfiles/A.md is read in its place now, so neither file was touched for Claude Code",
			`${back}, or ${anew}`,
		],
	};
	for (const [how, steps] of Object.entries(expected)) {
		const change = CHANGES[how];
		const s = await changed(change);
		const run = await runOk(s, [...flags(agentsOf(change)), "--yes"]);
		assert.equal(lineOf(run), `  fx-rules: ${steps.join("; ")}`);
	}
	// Once nothing is on record any more, only the block itself is left to delete.
	const how = "a link leads to a file that is not there";
	const s = await changed(CHANGES[how]);
	assert.equal(
		lineOf(await runOk(s, ["remove", "--yes"])),
		`  fx-rules: ${expected[how][0]}; ${byHand} ~/dotfiles/A.md`,
	);
	// A block that stayed when its part went is not removed a second time.
	const left = await changed(CHANGES[how]);
	await runOk(left, ["remove", "fx-rules", "--yes"]);
	assert.equal(
		lineOf(await runOk(left, [...flags(["claude"]), "--yes"])),
		`  fx-rules: ${expected[how][0]}; ${back}, or ${byHand} ~/dotfiles/A.md, then run ./install.sh --parts fx-rules`,
	);
});

test("what creedify made is the user's once they deleted its block by hand and its part went", async () => {
	// creedify made the file that the link leads to.
	const s = await installed({ links: { [CLAUDE]: A } });
	rmSync(s.path(CLAUDE));
	deleteBlock(s, A);
	const text = s.read(A);
	await runOk(s, ["remove", "fx-rules", "--yes"]);
	assert.deepEqual(Object.keys(s.json(STATE).files), []);
	const again = ["--parts", "fx-rules", "--yes"];
	assertNoneHeld(await runOk(s, again));
	assert.match(s.read(CLAUDE), /First rule\./);
	assert.equal(s.read(A), text);

	// Led there again, creedify adds its block to a file of the user's and takes only that out.
	await runOk(s, ["remove", "fx-rules", "--yes"]);
	assert.ok(!s.exists(CLAUDE));
	linkTo(s, CLAUDE, A);
	await runOk(s, again);
	await runOk(s, ["remove", "--yes"]);
	assert.equal(textOf(s, A), text);
});

test("two agents whose paths changed alike are named in one line", async () => {
	const agents = ["claude", "codex"];
	const change = { at: `${CLAUDE} and ~/${CODEX}`, was: A, now: B };
	for (const start of [
		(s) => runOk(s, [...flags(agents), "--yes"]),
		(s) => runOk(s, [], { targets: ["codex"], confirm: true }),
		(s) => runOk(s, ["remove", "--yes"]),
	]) {
		const s = await installed({
			agents,
			files: { [A]: "work", [B]: "mine" },
			links: { [CLAUDE]: A, [CODEX]: A },
		});
		for (const path of [CLAUDE, CODEX]) linkTo(s, path, B);
		await assertHeld(s, start, change);
	}
});

test("everything else in a run goes on while a block is left alone", async () => {
	const s = await installed({ agents: AGENTS, links: { [CLAUDE]: A } });
	linkTo(s, CLAUDE, B);
	newRule(s);
	const held = { at: CLAUDE, was: A, now: B };
	const argv = ["--parts", [...PARTS, "fx-settings"].join()];
	await assertHeld(
		s,
		(box) => runOk(box, [...argv, "--targets", AGENTS.join(), "--yes"]),
		held,
	);
	for (const file of [CODEX, ANTIGRAVITY]) {
		assert.match(s.read(file), /A new rule\./);
	}
	assert.ok(items(s).some(({ part }) => part === "fx-settings"));
	await assertHeld(s, (box) => failsWithOne(memorize(box, "memo")), held);
	assert.match(s.read(CODEX), /Rule memo\./);
	await assertHeld(s, (box) => runOk(box, ["remove", "--yes"]), held);
	for (const file of [CODEX, ANTIGRAVITY, STATE]) assert.ok(!s.exists(file));
});

test("a run for other agents says nothing of a changed path that they do not read", async () => {
	const s = await installed({ agents: ["claude", "codex"] });
	move(s, CLAUDE, SAVED);
	linkTo(s, CLAUDE, A);
	newRule(s);
	assertNoneHeld(await runOk(s, [...flags(["codex"]), "--yes"]));
	assert.match(s.read(CODEX), /A new rule\./);
});

test("an agent that joins is held back too where a changed path led from its file or leads to it", async () => {
	const s = await installed({
		files: { [A]: "work", [CODEX]: "other" },
		links: { [CLAUDE]: A },
	});
	linkTo(s, CLAUDE, CODEX);
	const run = await assertHeld(
		s,
		(box) => runOk(box, [...flags(["codex"]), "--yes"]),
		CHANGES["a link leads to another agent's file"],
	);
	assert.match(run.out, /which is not installed on Codex/);
	assert.deepEqual(blocks(s), ["claude"]);
});

test("a path that creedify does not follow is left alone and named", async () => {
	const LEADS = {
		"a credential file"(s) {
			s.write(".codex/auth.json", "{}");
			linkTo(s, CLAUDE, ".codex/auth.json");
		},
		itself: (s) => linkTo(s, CLAUDE, CLAUDE),
	};
	for (const [where, lead] of Object.entries(LEADS)) {
		for (const what of ["an update with --yes", "a removal with --yes"]) {
			const s = await installed({
				files: { [A]: "work" },
				links: { [CLAUDE]: A },
			});
			lead(s);
			const held = s.read(A);
			const { out } = await RUNS[what](s, {});
			assert.match(
				out,
				/last wrote it to ~\/dotfiles\/A\.md, and creedify does not follow where ~\/\.claude\/CLAUDE\.md leads now, so neither file was touched/,
				where,
			);
			assert.equal(s.read(A), held);
		}
	}
});

test("a path that changes while the preview waits is left alone", async () => {
	const change = CHANGES["a link leads to another file"];
	for (const agents of [["claude"], ["claude", "codex"]]) {
		for (const argv of [flags(agents), ["remove"]]) {
			const s = await installed({ ...change, agents });
			newRule(s);
			const held = s.read(A);
			const run = await s.run(argv, {
				confirm() {
					change.change(s);
					return true;
				},
			});
			assert.equal(run.code, 1, run.out);
			assert.match(
				run.out,
				/changed after the preview, so it was left as it is/,
			);
			assert.equal(s.read(A), held);
			assert.equal(s.read(B), change.files[B]);
		}
	}
	// The path of another agent comes to lead to the file that is to be written.
	const s = await installed({
		agents: ["claude", "codex"],
		files: { [A]: "work", [CODEX]: "other" },
		links: { [CLAUDE]: A },
	});
	newRule(s);
	const held = s.read(CODEX);
	const run = await s.run(flags(["codex"]), {
		confirm() {
			linkTo(s, CLAUDE, CODEX);
			return true;
		},
	});
	assert.equal(run.code, 1, run.out);
	assert.equal(s.read(CODEX), held);
});

// --- a part that goes while its block is still in a file that a changed path led away from ---

test("a block that stayed when its part went keeps a new one away until it is deleted", async () => {
	const change = CHANGES["a link became a regular file with the block"];
	const s = await changed(change);
	const install = (box) => runOk(box, [...flags(["claude"]), "--yes"]);
	await runOk(s, ["remove", "fx-rules", "--yes"]);
	newRule(s);
	const run = await assertHeld(s, install, change);
	assert.doesNotMatch(run.out, /install\.sh remove/);
	await assertHeld(
		s,
		(box) => runOk(box, ["remove", "fx-rules", "--yes"]),
		change,
	);
	deleteBlock(s, A);
	// The copy in the file of now holds creedify's own text and no edit.
	assertNoneHeld(await install(s));
	assert.match(s.read(CLAUDE), /A new rule\./);
	await runOk(s, ["remove", "--yes"]);
	const own = s.read(CLAUDE);
	assert.ok(own.startsWith("mine\n\n") && !own.includes(BEGIN), own);
	assert.ok(s.read(A).startsWith("work\n\n"));
});

test("a block that stayed in a file whose place a link took leaves the user's copy of it alone", async () => {
	for (const how of [
		"a regular file became a link to a file with the block",
		"a link was turned round",
		"the folder above became a link",
	]) {
		const change = CHANGES[how];
		const s = await changed(change);
		await runOk(s, ["remove", "fx-rules", "--yes"]);
		newRule(s);
		const copy = s.read(change.now);
		const run = await runOk(s, [...flags(agentsOf(change)), "--yes"]);
		assertNoneHeld(run);
		assert.match(run.out, /the rules block: kept yours/);
		assert.equal(s.read(change.now), copy);
	}
});

test("a block that stayed is named when another agent's is written to the file of now", async () => {
	const change = CHANGES["a link leads to another agent's file"];
	const s = await changed(change);
	await runOk(s, ["remove", "fx-rules", "--yes"]);
	newRule(s);
	const former = s.read(A);
	const install = () => runOk(s, [...flags(["claude", "codex"]), "--yes"]);
	const { out } = await install();
	assert.match(s.read(CODEX), /A new rule\./);
	assert.equal(s.read(A), former);
	assert.match(out, /neither file was touched for Claude Code;/);
	const before = s.snapshot();
	await install();
	assert.deepEqual(s.snapshot(), before);
	await runOk(s, ["remove", "--yes"]);
	assert.deepEqual([s.read(A), s.read(CODEX)], [former, change.files[CODEX]]);
});

test("a full removal leaves the blocks alone that the removal of their part did", async () => {
	for (const how of [
		"a link leads to another agent's file",
		"one of two links to a file became a regular file",
	]) {
		const change = CHANGES[how];
		const removed = async () => {
			const s = await changed(change);
			await runOk(s, ["remove", "fx-rules", "--yes"]);
			return s;
		};
		const remove = (s) => runOk(s, ["remove", "--yes"]);
		await assertHeld(await removed(), remove, change);

		// Once the path is back, the same command takes them out.
		const s = await removed();
		change.back(s);
		assertNoneHeld(await remove(s));
		for (const [file, text] of Object.entries(change.files)) {
			assert.equal(textOf(s, file), text, file);
		}
	}
});

test("a block that is gone with its file takes nothing off the record about the file of now", async () => {
	const agents = ["claude", "codex"];
	// The file of Codex is one that creedify made, so it goes with the block.
	const s = await installed({ agents, files: { [CLAUDE]: "mine" } });
	linkTo(s, CLAUDE, CODEX);
	const change = { at: CLAUDE, was: CLAUDE, now: CODEX, others: ["Codex"] };
	const remove = (box) => runOk(box, ["remove", "fx-rules", "--yes"]);
	await assertHeld(s, remove, change);
	assert.ok(!Object.hasOwn(s.json(STATE).files, CLAUDE));
	assertNoneHeld(await runOk(s, [...flags(agents), "--yes"]));
	await runOk(s, ["remove", "--yes"]);
	assert.ok(!s.exists(CODEX), "the file is there");
});

test("a block that stayed is creedify's again when its path is back", async () => {
	const change = CHANGES["a link leads to another file"];
	const s = await changed(change);
	await runOk(s, ["remove", "fx-rules", "--yes"]);
	change.back(s);
	newRule(s);
	assertNoneHeld(await runOk(s, [...flags(["claude"]), "--yes"]));
	assert.match(s.read(A), /A new rule\./);
	await runOk(s, ["remove", "--yes"]);
	assert.deepEqual([s.read(A), s.read(B)], [change.files[A], change.files[B]]);
});

test("a block that stayed holds back no other agent", async () => {
	const s = await installed({
		files: { [CODEX]: "other" },
		links: { [CLAUDE]: CODEX },
	});
	linkTo(s, CLAUDE, A);
	await runOk(s, ["remove", "fx-rules", "--yes"]);
	newRule(s);
	const run = await runOk(s, [...flags(["claude", "codex"]), "--yes"]);
	assertNoneHeld(run);
	for (const file of [CODEX, A]) assert.match(s.read(file), /A new rule\./);
	const before = s.snapshot();
	await runOk(s, [...flags(["claude", "codex"]), "--yes"]);
	assert.deepEqual(s.snapshot(), before);
	await runOk(s, ["remove", "--yes"]);
	assert.equal(s.read(CODEX), "other");
});

test("an install after everything was removed loses nothing of the user's", async () => {
	for (const change of Object.values(CHANGES)) {
		const s = await changed(change);
		await runOk(s, ["remove", "--yes"]);
		const files = [change.was, change.now].filter((file) => s.exists(file));
		const own = files.map((file) => s.read(file).split(BEGIN)[0]);
		await runOk(s, [...flags(agentsOf(change)), "--yes"]);
		await runOk(s, ["remove", "--yes"]);
		for (const [i, file] of files.entries()) {
			assert.ok(textOf(s, file)?.startsWith(own[i]), `${file} of ${own[i]}`);
		}
	}
});

// --- facts of one file that were taken for those of another one ---

test("a link that led elsewhere for a while leaves the other file's line breaks", async () => {
	for (const other of [CODEX, B]) {
		const s = await installed({
			files: { [A]: "orig", [other]: "work\n\n" },
			links: { [CLAUDE]: A },
		});
		const away = { at: CLAUDE, was: A, now: other };
		linkTo(s, CLAUDE, other);
		await assertHeld(
			s,
			(box) => runOk(box, flags(["claude"]), OURS_EVERYWHERE),
			away,
		);
		linkTo(s, CLAUDE, A);
		assertNoneHeld(await runOk(s, [...flags(["claude"]), "--yes"]));
		if (other === B) {
			await RUNS["an update with --yes"](s, {});
			linkTo(s, CLAUDE, other);
			await assertHeld(s, (box) => runOk(box, ["remove", "--yes"]), away);
			continue;
		}
		await runOk(s, ["remove", "--yes"]);
		assert.deepEqual([s.read(A), s.read(other)], ["orig", "work\n\n"]);
	}
});

// Claude Code reads the dotfile by a link, and Codex has a file of its own.
const dotfileOfOne = () =>
	installed({
		agents: ["claude", "codex"],
		files: { [A]: "orig\n\n", [CODEX]: "mine" },
		links: { [CLAUDE]: A },
	});

test("a dotfile whose reader changes keeps its line breaks", async () => {
	const s = await dotfileOfOne();
	rmSync(s.path(CLAUDE));
	linkTo(s, CODEX, A);
	const held = s.read(A);
	const { out } = await runOk(s, ["remove", "--yes"]);
	assert.equal(s.read(A), held);
	assert.match(
		out,
		/~\/dotfiles\/A\.md, and ~\/\.claude\/CLAUDE\.md, which does/,
	);
	assert.match(out, /~\/\.codex\/AGENTS\.md, and ~\/dotfiles\/A\.md is read/);
});

test("a dotfile with an edited block that a second agent comes to read keeps both", async () => {
	const s = await dotfileOfOne();
	s.write(A, s.read(A).replace("### ", "BY HAND\n\n### "));
	linkTo(s, CODEX, A);
	const change = { at: CODEX, was: CODEX, now: A, others: ["Claude Code"] };
	const both = flags(["claude", "codex"]);
	await assertHeld(s, (box) => runOk(box, both, OURS_EVERYWHERE), change);
	await assertHeld(s, (box) => runOk(box, ["remove", "--yes"]), change);
});

test("an own file in place of a link keeps its line breaks although the former file goes", async () => {
	const GOES = {
		"is deleted": (s) => rmSync(s.path(A)),
		"becomes a link to the own file": (s) => linkTo(s, A, CLAUDE),
	};
	for (const go of Object.values(GOES)) {
		const s = await installed({
			files: { [A]: "orig" },
			links: { [CLAUDE]: A },
		});
		rmSync(s.path(CLAUDE));
		copyBlock(s, A, CLAUDE, "mine\n\n");
		const change = { at: CLAUDE, was: A, now: CLAUDE };
		await assertHeld(s, (box) => RUNS["an update with --yes"](box, {}), change);
		go(s);
		await assertHeld(s, (box) => runOk(box, ["remove", "--yes"]), change);
	}
});

test("a user's file that took the place of one that creedify made is not deleted", async () => {
	const s = await installed({});
	copyBlock(s, CLAUDE, A, "\n\n");
	linkTo(s, CLAUDE, A);
	const change = { at: CLAUDE, was: CLAUDE, now: A };
	for (const what of ["an update with --yes", "a removal with --yes"]) {
		await assertHeld(s, (box) => RUNS[what](box, {}), change);
	}
});

// --- a replacement that was cut off, and a changed path ---

// The user's edit in the dotfile that Claude Code is linked to, whose approved replacement was cut off.
async function approvedAndCut() {
	const change = CHANGES["a link leads to another file"];
	const s = await installed(change);
	s.write(A, s.read(A).replace("### ", "BY HAND\n\n### "));
	const edited = s.read(A);
	newRule(s);
	await cutBeforeWrite(
		s,
		() => s.run(flags(["claude"]), OURS_EVERYWHERE),
		() => s.read(A) === edited,
	);
	return { s, change, edited };
}

test("a replacement that was cut off waits while the path leads elsewhere, and then goes on", async () => {
	const { s, change } = await approvedAndCut();
	change.change(s);
	for (const what of [
		"an update with --yes",
		"an update that asks",
		"render",
	]) {
		await assertHeld(s, (box) => RUNS[what](box, change), change);
	}
	change.back(s);
	const run = await runOk(s, flags(["claude"]), { confirm: true });
	assert.deepEqual(questions(run), []);
	assert.match(s.read(A), /A new rule\./);
	assert.doesNotMatch(s.read(A), /BY HAND/);
	await runOk(s, ["remove", "--yes"]);
	assert.equal(s.read(A), change.files[A]);
});

test("a replacement that was cut off is over once the user said no, wherever the path led since", async () => {
	for (const isRefusedFirst of [true, false]) {
		const { s, change, edited } = await approvedAndCut();
		const refuse = async () => {
			s.write(A, edited.replace("BY HAND", "ANOTHER EDIT"));
			await runOk(s, [...flags(["claude"]), "--yes"]);
			s.write(A, edited);
		};
		if (isRefusedFirst) await refuse();
		change.change(s);
		await assertHeld(
			s,
			(box) => RUNS["an update with --yes"](box, change),
			change,
		);
		change.back(s);
		if (!isRefusedFirst) await refuse();
		for (const rule of ["A new rule.", "Another rule."]) {
			giveRule(s, "fx-rules", rule);
			await runOk(s, [...flags(["claude"]), "--yes"]);
			assert.equal(s.read(A), edited, rule);
		}
	}
});

test("a replacement that was cut off is over once its part went, wherever the path led", async () => {
	const { s, change, edited } = await approvedAndCut();
	change.change(s);
	await assertHeld(
		s,
		(box) => runOk(box, ["remove", "fx-rules", "--yes"]),
		change,
	);
	change.back(s);
	await runOk(s, [...flags(["claude"]), "--yes"]);
	assert.equal(s.read(A), edited);
});

test("no run that is cut off touches either file, nor does the one after it", async () => {
	for (const how of [
		"a link leads to another file",
		"a link leads to another agent's file",
	]) {
		const change = CHANGES[how];
		for (const what of [
			"an update with --yes",
			"a removal of the part with the block",
		]) {
			const s = await changed(change);
			const texts = () => [change.was, change.now].map((f) => s.read(f));
			const before = texts();
			const states = await afterEachCut(
				s,
				() => RUNS[what](s, change),
				async () => {
					assert.deepEqual(texts(), before);
					await RUNS[what](s, change);
					assert.deepEqual(texts(), before);
				},
			);
			assert.ok(states > 1, `only ${states} states`);
		}
	}
});
