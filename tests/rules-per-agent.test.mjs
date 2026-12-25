// A part has, on each agent, the rules that the last run covering that agent gave it: whatever
// writes a block later, a run for one agent does not change what another one reads.
import assert from "node:assert/strict";
import { readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { assertHeld, assertNoneHeld } from "./helpers/changed-links.mjs";
import { items, STATE } from "./helpers/install.mjs";
import { editState, runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { memorize, render } from "./helpers/scripts.mjs";

const CLAUDE = ".claude/CLAUDE.md";
const CODEX = ".codex/AGENTS.md";
const PART = "fx-skills";

const ruleOf = (id, rule) => ({ id, category: "testing", rule });
const define = (s, ...texts) =>
	s.editPart(PART, (part) => {
		part.rules = texts.map((text) => ruleOf("own", text));
	});
const saveMemo = (s) =>
	s.write(
		".creedify/preferences.local.json",
		JSON.stringify({ preferences: { hard: [ruleOf("memo", "Rule memo.")] } }),
	);
const recordOf = (s) => s.json(STATE).parts[PART];
const textsOf = (rules) => rules.map(({ rule }) => rule);
const run = (s, parts, targets) =>
	runOk(s, ["--parts", parts, "--targets", targets, "--yes"]);

// Installed on both agents with the old rule, then brought up to date on Claude Code alone.
async function updatedBox(...texts) {
	const s = sandbox();
	define(s, "Old rule.");
	await run(s, `fx-rules,${PART}`, "claude,codex");
	define(s, ...texts);
	await run(s, PART, "claude");
	assert.doesNotMatch(s.read(CLAUDE), /Old rule\./);
	assert.match(s.read(CODEX), /Old rule\./);
	return s;
}

const ok = async (script) => {
	const { code, stdout, stderr } = await script;
	assert.equal(code, 0, stdout + stderr);
};

// Each of these writes the block of Codex again, or works out whether it has to be.
const LATER = {
	"the memorize command": (s) => ok(memorize(s, "memo")),
	"the render script": async (s) => {
		saveMemo(s);
		await ok(render(s));
	},
	"the removal of another part": async (s) => {
		s.editPart("fx-settings", (part) => {
			part.rules = [ruleOf("other", "Of others.")];
		});
		await run(s, "fx-settings", "codex");
		assert.match(s.read(CODEX), /Of others\./);
		await runOk(s, ["remove", "fx-settings", "--yes"]);
		assert.doesNotMatch(s.read(CODEX), /Of others\./);
	},
	"a run for the block alone": (s) => run(s, "fx-rules", "codex"),
};

for (const [name, later] of Object.entries(LATER)) {
	test(`${name} leaves an agent the rules that its own last run gave it`, async () => {
		const s = await updatedBox("New rule.");
		await later(s);
		assert.match(s.read(CLAUDE), /New rule\./);
		assert.match(s.read(CODEX), /Old rule\./);
		assert.doesNotMatch(s.read(CODEX), /New rule\./);
		if (/script|command/.test(name)) {
			assert.match(s.read(CODEX), /Rule memo\./);
		}
		const { rules, earlierRules } = recordOf(s);
		assert.deepEqual(textsOf(rules), ["New rule."]);
		assert.deepEqual(Object.keys(earlierRules), ["codex"]);
		assert.deepEqual(textsOf(earlierRules.codex), ["Old rule."]);

		await run(s, PART, "codex");
		assert.match(s.read(CODEX), /New rule\./);
		assert.doesNotMatch(s.read(CODEX), /Old rule\./);
		assert.ok(!("earlierRules" in recordOf(s)));
	});
}

test("the rule of an agent that was left out comes with a block installed later", async () => {
	const s = sandbox();
	define(s, "Old rule.");
	await run(s, PART, "claude,codex");
	await run(s, "fx-rules", "claude");
	define(s, "New rule.");
	await run(s, PART, "claude");
	await run(s, "fx-rules", "codex");
	assert.match(s.read(CLAUDE), /New rule\./);
	assert.match(s.read(CODEX), /Old rule\./);
	assert.doesNotMatch(s.read(CODEX), /New rule\./);
});

test("two agents that were left out at different times each keep their own rules", async () => {
	const s = sandbox({ targets: ["claude", "codex", "antigravity"] });
	const files = [CLAUDE, CODEX, ".gemini/AGENTS.md"];
	define(s, "Rule 1.");
	await run(s, `fx-rules,${PART}`, "claude,codex,antigravity");
	define(s, "Rule 2.");
	await run(s, PART, "claude,codex");
	define(s, "Rule 3.");
	await run(s, PART, "claude");
	await ok(memorize(s, "memo"));
	const shown = files.map((file) => s.read(file).match(/Rule \d/g));
	assert.deepEqual(shown, [["Rule 3"], ["Rule 2"], ["Rule 1"]]);

	// Back to what one of them has, which is then no exception any more.
	define(s, "Rule 1.");
	await run(s, PART, "claude");
	assert.deepEqual(Object.keys(recordOf(s).earlierRules), ["codex"]);
	await runOk(s, [], { parts: ["fx-rules", PART], targets: ["claude"] });
	assert.deepEqual(recordOf(s).targets, ["claude"]);
	assert.ok(!("earlierRules" in recordOf(s)));
});

test("an unchanged run beside an agent with earlier rules is silent", async () => {
	const s = await updatedBox("New rule.");
	const before = s.snapshot();
	const again = await run(s, PART, "claude");
	assert.match(again.out, /^Nothing to change\.$/m);
	assert.deepEqual(s.snapshot(), before);
});

test("a rule that one agent lost already goes from the other with its part", async () => {
	for (const how of ["remove", "untick"]) {
		const s = await updatedBox();
		const argv = { remove: ["remove", PART, "--yes"], untick: [] }[how];
		const { out } = await runOk(s, argv, { parts: ["fx-rules"] });
		assert.match(out, /~\/\.codex\/AGENTS\.md: update the rules block/);
		assert.doesNotMatch(out, /CLAUDE\.md: update the rules block/);
		assert.doesNotMatch(s.read(CODEX), /Old rule\./);
		assert.match(s.read(CODEX), /PERSONAL-PREFERENCES/);
		assert.equal(items(s, "block").length, 2);
	}
});

const lead = (s) => symlinkSync(s.path(CLAUDE), s.path(CODEX));

test("agents that read one block get its new rules together", async () => {
	const s = sandbox();
	lead(s);
	define(s, "Old rule.");
	await run(s, `fx-rules,${PART}`, "claude,codex");
	define(s, "New rule.");
	await run(s, PART, "claude");
	assert.ok(!("earlierRules" in recordOf(s)));
	await runOk(s, [], { parts: ["fx-rules", PART], targets: ["codex"] });
	assert.match(s.read(CLAUDE), /New rule\./);
	assert.doesNotMatch(s.read(CLAUDE), /Old rule\./);
});

test("a shared block loses the rules of an agent whose block goes", async () => {
	const s = sandbox();
	lead(s);
	define(s, "Old rule.");
	await run(s, "fx-rules", "claude,codex");
	await run(s, PART, "codex");
	assert.match(s.read(CLAUDE), /Old rule\./);
	// The part stays on Codex, and the block for Claude Code, which does not have the part.
	await runOk(s, ["--targets", "codex"], { parts: [PART] });
	assert.deepEqual(recordOf(s).targets, ["codex"]);
	assert.match(s.read(CLAUDE), /PERSONAL-PREFERENCES/);
	assert.doesNotMatch(s.read(CLAUDE), /Old rule\./);
});

// Of two rules with one id a block shows that of the later part.
const TWINS = ["aaa", "bbb"];
const twin = (id) => ({
	...{ id, label: `Part ${id}`, description: "A rule of two parts" },
	rules: [ruleOf(TWINS.includes(id) ? "same" : id, `Of ${id}.`)],
});
const shown = (s) =>
	[CLAUDE, CODEX].map((file) =>
		s
			.read(file)
			.match(/Of (aaa|bbb)\./g)
			.join(),
	);
const ordersOf = (s) => s.json(STATE).ruleOrders;
const EVERYWHERE = ["fx-rules,third,aaa,bbb", "claude,codex"];

function newOrder(s) {
	const file = join(s.partsDir, "order.json");
	const ids = JSON.parse(readFileSync(file, "utf8"));
	writeFileSync(file, JSON.stringify(ids.toReversed()));
}

// Both parts on both agents, and a third one with a rule.
async function twinBox(prepare = () => {}) {
	const s = sandbox();
	prepare(s);
	for (const id of [...TWINS, "third"]) s.addPart(twin(id));
	await run(s, ...EVERYWHERE);
	assert.deepEqual(shown(s), ["Of bbb.", "Of bbb."]);
	return s;
}

// Neither part is in the clone. `both` makes a run with a folder that holds the two, `one` with a
// folder that holds bbb alone, and `other` with one that holds aaa.
function folderBox() {
	const s = sandbox();
	const runWith = (name, ids) => {
		const folder = join(s.root, name);
		for (const id of ids) s.addPart(twin(id), folder);
		const extra = ["--extra-parts", folder, "--yes"];
		return (parts, targets) =>
			runOk(s, [...extra, "--parts", parts, "--targets", targets]);
	};
	return {
		s,
		both: runWith("both", TWINS),
		one: runWith("one", ["bbb"]),
		other: runWith("other", ["aaa"]),
	};
}

// What gives the parts of a run for Claude Code another order, and what its block shows then.
const REORDERS = {
	"a new order of the list": async () => {
		const s = await twinBox();
		newOrder(s);
		await run(s, "aaa", "claude");
		return { s, claude: "Of aaa." };
	},
	"a folder that holds one of the two parts": async () => {
		const { s, both, one } = folderBox();
		s.addPart(twin("third"));
		await both(...EVERYWHERE);
		await one("bbb", "claude");
		return { s, claude: "Of bbb." };
	},
};

const WRITERS = {
	"the memorize command": LATER["the memorize command"],
	"the render script": LATER["the render script"],
	"the removal of another part": (s) => runOk(s, ["remove", "third", "--yes"]),
};

for (const [what, reorder] of Object.entries(REORDERS)) {
	for (const [name, write] of Object.entries(WRITERS)) {
		test(`${name} leaves each agent its order of the parts after ${what}`, async () => {
			const { s, claude } = await reorder();
			assert.deepEqual(shown(s), [claude, "Of bbb."]);
			const before = s.read(CODEX);
			await write(s);
			assert.notEqual(s.read(CODEX), before);
			assert.deepEqual(shown(s), [claude, "Of bbb."]);
		});
	}
}

test("a new order of the list reaches an agent with the run that covers it", async () => {
	const s = await twinBox();
	newOrder(s);
	await run(s, "aaa", "claude");
	await run(s, "aaa", "codex");
	assert.deepEqual(shown(s), ["Of aaa.", "Of aaa."]);
	const before = s.snapshot();
	const again = await run(s, ...EVERYWHERE);
	assert.match(again.out, /^Nothing to change\.$/m);
	assert.deepEqual(s.snapshot(), before);
});

test("agents that read one block have one order of the parts", async () => {
	const s = await twinBox(lead);
	newOrder(s);
	await run(s, "aaa", "claude");
	assert.deepEqual(shown(s), ["Of aaa.", "Of aaa."]);
	const { claude, codex } = ordersOf(s);
	assert.deepEqual(codex, claude);
	assert.ok(claude.indexOf("bbb") < claude.indexOf("aaa"));
});

const BOTH_AGENTS = "claude,codex";
const dropBlock = (s, target) =>
	runOk(s, ["--targets", target], { parts: [PART], confirm: true });

async function assertSilent(s, run) {
	const before = s.snapshot();
	assert.match((await run()).out, /^Nothing to change\.$/m);
	assert.deepEqual(s.snapshot(), before);
}

test("an agent that left a shared block has no say in the order of its parts", async () => {
	const { s, both, one } = folderBox();
	lead(s);
	await one(`fx-rules,${PART},bbb`, BOTH_AGENTS);
	await dropBlock(s, "claude");
	await both("aaa,bbb", "codex");
	assert.match(s.read(CLAUDE), /Of bbb\./);
	await assertSilent(s, () => both("aaa,bbb", "codex"));
	await assertSilent(s, () => run(s, "fx-rules", "codex"));
	const before = s.read(CLAUDE);
	// This one gives Claude Code the block's part again.
	await runOk(s, ["--yes"]);
	assert.equal(s.read(CLAUDE), before);
	await ok(memorize(s, "memo"));
	assert.match(s.read(CLAUDE), /Of bbb\./);
});

test("a block that comes back has the order of the last run for its agent", async () => {
	const { s, both, one } = folderBox();
	await one(`fx-rules,${PART},bbb`, "claude");
	await dropBlock(s, "claude");
	await both("aaa,bbb", "claude");
	await run(s, "fx-rules", "claude");
	assert.match(s.read(CLAUDE), /Of bbb\./);
	assert.doesNotMatch(s.read(CLAUDE), /Of aaa\./);
	await assertSilent(s, () => run(s, "fx-rules", "claude"));
});

test("an agent's first block has the order of the last run for it", async () => {
	const { s, both, one } = folderBox();
	await both(`aaa,bbb,${PART}`, BOTH_AGENTS);
	await run(s, "fx-rules", "claude");
	s.addPart({ ...twin("bbb"), label: "Another label" }, join(s.root, "one"));
	assert.doesNotMatch((await one("bbb", "claude")).out, /^Nothing to change/m);
	await run(s, "fx-rules", "codex");
	assert.deepEqual(shown(s), ["Of bbb.", "Of bbb."]);
	await assertSilent(s, () => run(s, "fx-rules", BOTH_AGENTS));
});

// The parts are in a folder each. A run is given the folders of `list` in that order, which is that of
// the parts.
function listBox(prepare = () => {}) {
	const s = sandbox();
	prepare(s);
	for (const id of [...TWINS, "ccc"]) {
		const rules = [ruleOf("same", `Of ${id}.`)];
		s.addPart({ ...twin(id), rules }, join(s.root, id));
	}
	const listed = (list, parts, targets, ...more) => [
		...list.flatMap((id) => ["--extra-parts", join(s.root, id)]),
		...["--parts", parts, "--targets", targets],
		...(more.length ? more : ["--yes"]),
	];
	return { s, install: (...args) => runOk(s, listed(...args)) };
}

// What is installed for Claude Code when the list gets another order that changes no file, and the
// run after it by which the order shows.
const HIDDEN = {
	"an agent has no block yet": {
		list: ["aaa", "bbb"],
		parts: "aaa,bbb",
		reversed: ["bbb", "aaa"],
		next: (s) => run(s, "fx-rules", BOTH_AGENTS),
	},
	"its block shows the rule of a part behind the two": {
		list: ["aaa", "bbb", "ccc"],
		parts: "fx-rules,aaa,bbb,ccc",
		reversed: ["bbb", "aaa", "ccc"],
		next: (s) => runOk(s, ["remove", "ccc", "--yes"]),
	},
};
const ONLY_ORDER = /only creedify's record changes, for Part bbb, Part aaa$/m;

for (const [when, { list, parts, reversed, next }] of Object.entries(HIDDEN)) {
	test(`a new order of the parts is recorded although ${when}`, async () => {
		const { s, install } = listBox();
		await install(list, parts, BOTH_AGENTS);

		const before = s.snapshot();
		const dry = await install(reversed, parts, "claude", "--dry-run");
		assert.match(dry.out, ONLY_ORDER);
		assert.deepEqual(s.snapshot(), before);

		const { out } = await install(reversed, parts, "claude");
		assert.match(out, ONLY_ORDER);
		await assertSilent(s, () => install(reversed, parts, "claude"));
		await next(s);
		assert.deepEqual(shown(s), ["Of aaa.", "Of bbb."]);
	});
}

// Runs that leave the order as it is on record, or change only that of parts which have no say in it.
const SAME_ORDER = {
	async "a record without the orders"({ s, install }) {
		await install(["aaa", "bbb"], "aaa,bbb", BOTH_AGENTS);
		editState(s, (state) => delete state.ruleOrders);
		return () => install(["aaa", "bbb"], "aaa,bbb", BOTH_AGENTS);
	},
	async "a folder that is left out"({ install }) {
		await install(["aaa", "bbb", "ccc"], "aaa,bbb,ccc", BOTH_AGENTS);
		return () => install(["aaa", "ccc"], "aaa,ccc", "claude");
	},
	async "listed parts that are not installed"({ install }) {
		await install(["aaa", "bbb", "ccc"], "fx-rules,aaa", BOTH_AGENTS);
		return () => install(["ccc", "bbb", "aaa"], "fx-rules,aaa", BOTH_AGENTS);
	},
};

for (const [what, prepare] of Object.entries(SAME_ORDER)) {
	test(`a run with ${what} has no new order to record`, async () => {
		const box = listBox();
		const again = await prepare(box);
		await assertSilent(box.s, again);
	});
}

test("a repeated run is silent after a new order for agents that share a file", async () => {
	for (const targets of ["claude", "codex", BOTH_AGENTS]) {
		const { s, install } = listBox(lead);
		await install(["aaa", "bbb"], "fx-rules,aaa,bbb", BOTH_AGENTS);
		await install(["ccc"], "ccc", "codex");
		const reversed = () => install(["ccc", "bbb", "aaa"], "aaa,bbb", targets);
		await reversed();
		await assertSilent(s, reversed);
		await assertSilent(s, () => run(s, "fx-rules", BOTH_AGENTS));
	}
});

// Codex gets a link in place of its file, whose block says something else. The steps that creedify gives
// for that lead to one block for both.
const LINKED = {
	...{ at: CODEX, was: CODEX, now: CLAUDE },
	others: ["Claude Code"],
};
async function joined(s) {
	await runOk(s, ["remove", "fx-rules", "--yes"]);
	assertNoneHeld(await run(s, "fx-rules", BOTH_AGENTS));
}

test("a run without the folders records the order that a file has for an agent linked to it", async () => {
	const { s, install } = listBox();
	const parts = "fx-rules,aaa,bbb";
	await install(["aaa", "bbb"], parts, "claude");
	await install(["bbb", "aaa"], parts, "codex");
	assert.deepEqual(shown(s), ["Of bbb.", "Of aaa."]);
	rmSync(s.path(CODEX));
	lead(s);
	await assertHeld(s, () => run(s, "fx-rules", BOTH_AGENTS), LINKED);
	await joined(s);
	const { claude, codex } = ordersOf(s);
	assert.deepEqual(codex, claude);
	await assertSilent(s, () => run(s, "fx-rules", BOTH_AGENTS));
});

test("agents whose files become one know each other's parts in the order of them", async () => {
	for (const next of [
		(s) => run(s, "fx-rules", BOTH_AGENTS),
		(s) => memorize(s, "memo"),
		(s) => runOk(s, ["remove", PART, "--yes"]),
	]) {
		const { s, both, one } = folderBox();
		await one(`fx-rules,${PART},bbb`, "claude");
		await both(`fx-rules,${PART},aaa,bbb`, "codex");
		rmSync(s.path(CODEX));
		lead(s);
		await assertHeld(s, next, LINKED);
		await joined(s);
		assert.match(s.read(CLAUDE), /Of bbb\./);
		assert.doesNotMatch(s.read(CLAUDE), /Of aaa\./);
	}
});

test("an agent that joins a block brings along the order of the parts that only it knows", async () => {
	const { s, both, one } = folderBox();
	lead(s);
	await one(`fx-rules,${PART},bbb`, BOTH_AGENTS);
	await dropBlock(s, "claude");
	await both("aaa,bbb", "claude");
	assert.match(s.read(CLAUDE), /Of bbb\./);
	await run(s, "fx-rules", "claude");
	assert.match(s.read(CLAUDE), /Of bbb\./);
	await assertSilent(s, () => run(s, "fx-rules", BOTH_AGENTS));
});

test("an agent has no say in the place of a part that only another one has", async () => {
	const { s, both, one, other } = folderBox();
	lead(s);
	await other(`fx-rules,${PART},aaa`, "codex");
	// No list has said yet which of the two goes first.
	await one(`fx-rules,${PART},bbb`, "claude");
	await dropBlock(s, "claude");
	await both("aaa,bbb", "claude");
	await run(s, "fx-rules", "claude");
	assert.match(s.read(CLAUDE), /Of bbb\./);
	assert.doesNotMatch(s.read(CLAUDE), /Of aaa\./);
	await assertSilent(s, () => run(s, "fx-rules", BOTH_AGENTS));
	await ok(memorize(s, "memo"));
	assert.match(s.read(CLAUDE), /Of bbb\./);
});

test("an agent's order of the parts goes with its last part", async () => {
	const s = await twinBox();
	const untick = (parts) =>
		runOk(s, ["--targets", "codex"], { parts, confirm: true });
	await untick(["aaa"]);
	assert.deepEqual(Object.keys(ordersOf(s)), ["claude", "codex"]);
	await untick([]);
	assert.deepEqual(Object.keys(ordersOf(s)), ["claude"]);
});

test("a record from before each agent had its order is as good", async () => {
	const s = await twinBox();
	editState(s, (state) => delete state.ruleOrders);
	const before = s.snapshot();
	const again = await run(s, ...EVERYWHERE);
	assert.match(again.out, /^Nothing to change\.$/m);
	assert.deepEqual(s.snapshot(), before);
	newOrder(s);
	await run(s, "aaa", "claude");
	await ok(memorize(s, "memo"));
	assert.deepEqual(shown(s), ["Of aaa.", "Of bbb."]);
});

test("damaged orders of the parts end no run in an error of its own", async () => {
	for (const [orders, isWhole] of [
		[5, false],
		[[], false],
		[{ claude: 5 }, false],
		[{ codex: null }, false],
		[{ claude: [null, 5, {}, "no-part"], other: ["aaa"] }, true],
	]) {
		for (const argv of [
			["--parts", "aaa", "--targets", "claude", "--yes"],
			["remove", "third", "--yes"],
			["remove", "--yes"],
		]) {
			const s = await twinBox();
			editState(s, (state) => (state.ruleOrders = orders));
			newOrder(s);
			const { code, out } = await s.run(argv);
			assert.equal(code, isWhole ? 0 : 1, `${argv}: ${out}`);
			if (!isWhole) assert.match(out, /state\.json is damaged at "ruleOrders"/);
		}
	}
});

// The user's edit kept the old rule in the block while an update took it off the record.
async function editedBox() {
	const s = sandbox();
	define(s, "Old rule.");
	await run(s, `fx-rules,${PART}`, "claude");
	const installed = s.read(CLAUDE);
	s.write(CLAUDE, installed.replace("### ", "by hand\n\n### "));
	define(s);
	await run(s, PART, "claude");
	assert.match(s.read(CLAUDE), /by hand[^]*Old rule\./);
	return { s, installed };
}

test("a removal brings a block up to date that an undone edit had kept behind", async () => {
	const { s, installed } = await editedBox();
	s.write(CLAUDE, installed);
	const { out } = await runOk(s, ["remove", PART, "--yes"]);
	assert.match(out, /~\/\.claude\/CLAUDE\.md: update the rules block/);
	assert.doesNotMatch(s.read(CLAUDE), /Old rule\./);
});

test("a removal takes out a rule that a run cut off before the block had left there", async () => {
	const s = sandbox();
	define(s, "Old rule.");
	await run(s, `fx-rules,${PART}`, "claude");
	// The part was done, and the block recorded as due but not written.
	editState(s, ({ parts, items: recorded }) => {
		parts[PART].rules = [];
		const block = recorded.find(({ kind }) => kind === "block");
		const { value: last } = block;
		const before = { present: true, value: last };
		const next = { status: "pending", before, last, value: "not written" };
		Object.assign(block, next);
	});
	await runOk(s, ["remove", PART, "--yes"]);
	assert.doesNotMatch(s.read(CLAUDE), /Old rule\./);
	assert.equal(items(s, "block")[0].status, "done");
});

test("a block that only had to be brought up to date does not make a removal fail", async () => {
	const { s, installed } = await editedBox();
	s.write(CLAUDE, installed);
	const mine = installed.replace("### ", "while the question was open\n\n### ");
	const confirm = () => Boolean(s.write(CLAUDE, mine));
	const { out } = await runOk(s, ["remove", PART], { confirm });
	assert.match(out, /Skipped:\n.*~\/\.claude\/CLAUDE\.md: the rules block/);
	assert.equal(s.read(CLAUDE), mine);
	assert.ok(!(PART in s.json(STATE).parts));
});

test("a removal without a rule on record never touches an edited block, nor fails for a broken one", async () => {
	const { s, installed } = await editedBox();
	const broken = installed.replace(/<!-- END[^]*/, "");
	for (const text of [s.read(CLAUDE), broken]) {
		s.write(CLAUDE, text);
		await runOk(s, ["remove", PART, "--yes"]);
		assert.equal(s.read(CLAUDE), text);
		assert.ok(!(PART in s.json(STATE).parts));
		s.write(CLAUDE, installed);
		await run(s, PART, "claude");
	}
});

test("a removal writes no block for an agent that the part was not on", async () => {
	const s = sandbox();
	await run(s, "fx-rules", "claude,codex");
	await run(s, PART, "claude");
	// What the block of Codex holds is not up to date, which is not this part's doing.
	saveMemo(s);
	const before = s.read(CODEX);
	await runOk(s, ["remove", PART, "--yes"]);
	assert.equal(s.read(CODEX), before);
	assert.match(s.read(CLAUDE), /Rule memo\./);
});
