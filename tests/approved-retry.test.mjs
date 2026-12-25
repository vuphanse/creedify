// A run can be cut off after the user agreed that creedify replaces something of theirs and before it does.
// The next run goes on with that very replacement. It takes the yes for nothing else, and no longer once
// the user has said no.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cutBeforeWrite } from "./helpers/cut-off.mjs";
import {
	CONFIG,
	corpusSkill,
	questions,
	SETTINGS,
} from "./helpers/install.mjs";
import { OURS_EVERYWHERE, runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { memorize, render } from "./helpers/scripts.mjs";

const PART = "one";
const RULES = ["fx-rules", "fx-skills"];
const CLAUDE = ".claude/CLAUDE.md";
const CLAUDE_JSON = ".claude.json";
const AGY = ".gemini/config/mcp_config.json";
const SKILL = ".claude/skills/diagnosing-bugs/SKILL.md";
const TIMEOUTS = { 1: 1, 2: 2, 3: 3, A: 100, B: 200 };

const readJson = (s, rel) => (s.exists(rel) ? s.json(rel) : {});
function changeJson(s, rel, change) {
	const data = readJson(s, rel);
	change(data);
	s.write(rel, JSON.stringify(data));
}
const matchIn = (s, rel, pattern) =>
	s.exists(rel) ? pattern.exec(s.read(rel))?.[1] : undefined;

const entry = (value) => ({ command: "tool", args: [String(value)] });
const setting = (target, file) => (value) => ({
	settings: [
		{ target, file: `~/${file}`, path: ["effort"], value: String(value) },
	],
});
const mcp = (target) => (value) => ({
	mcp: [{ target, name: "one", entry: entry(value) }],
});
const hook = (value) => ({
	type: "command",
	command: "tool",
	timeout: TIMEOUTS[value],
});

// `declares` is what the part has as creedify's value 1, 2 or 3. `put` sets the value of the user's, and
// `get` reads the one that is there.
const KINDS = {
	"a key of a JSON file": {
		target: "claude",
		declares: setting("claude", SETTINGS),
		put: (s, value) => changeJson(s, SETTINGS, (d) => (d.effort = value)),
		get: (s) => readJson(s, SETTINGS).effort,
	},
	"a key of a TOML file": {
		target: "codex",
		declares: setting("codex", CONFIG),
		put: (s, value) => s.write(CONFIG, `effort = "${value}"\n`),
		get: (s) => matchIn(s, CONFIG, /effort = "(.*)"/),
	},
	"a hook": {
		target: "claude",
		declares: (value) => ({ hooks: [{ event: "Stop", hook: hook(value) }] }),
		put: (s, value) =>
			changeJson(s, SETTINGS, (d) => {
				d.hooks = { Stop: [{ hooks: [hook(value)] }] };
			}),
		get(s) {
			const [found] = readJson(s, SETTINGS).hooks?.Stop ?? [];
			return Object.keys(TIMEOUTS).find(
				(value) => TIMEOUTS[value] === found?.hooks[0].timeout,
			);
		},
	},
	"an MCP entry of Codex": {
		target: "codex",
		declares: mcp("codex"),
		put: (s, value) =>
			s.write(
				CONFIG,
				`[mcp_servers.one]\ncommand = "tool"\nargs = ["${value}"]\n`,
			),
		get: (s) => matchIn(s, CONFIG, /args = \["(.*)"\]/),
	},
	"an MCP entry of Antigravity": {
		target: "antigravity",
		declares: mcp("antigravity"),
		put: (s, value) =>
			changeJson(s, AGY, (d) => (d.mcpServers = { one: entry(value) })),
		get: (s) => readJson(s, AGY).mcpServers?.one?.args[0],
	},
	"an MCP entry of Claude Code": {
		target: "claude",
		declares: mcp("claude"),
		put: (s, value) =>
			changeJson(s, CLAUDE_JSON, (d) => {
				d.mcpServers = { one: { type: "stdio", ...entry(value), env: {} } };
			}),
		get: (s) => readJson(s, CLAUDE_JSON).mcpServers?.one?.args[0],
		// Its file is written by another program, which fails here instead.
		async cut(s, start) {
			for (const call of [1, 2, 3]) s.claude.fail(call, "no");
			await start();
			s.clearCalls();
			for (const call of [1, 2, 3]) {
				s.claude.fail(call, "", { code: 0, applies: true });
			}
		},
	},
	"a skill": {
		target: "claude",
		declares(value, s) {
			const name = "diagnosing-bugs";
			if (corpusSkill(s, name) !== String(value)) {
				s.corpus.commit(name, { "SKILL.md": String(value) });
			}
			return { skills: [{ from: "corpus", name }] };
		},
		put: (s, value) => s.write(SKILL, value),
		get: (s) => (s.exists(SKILL) ? s.read(SKILL) : undefined),
	},
	"a rules block": {
		target: "claude",
		part: "fx-rules",
		declares: (value) => ({
			rules: [{ id: "fx", category: "testing", rule: `Rule ${value}.` }],
		}),
		// The user edits what is there.
		put(s, value) {
			const text = s.read(CLAUDE).replace(/BY HAND .\n\n/, "");
			const own = Number(value) ? "" : `BY HAND ${value}\n\n`;
			const rule = Number(value) ? `Rule ${value}.` : "$&";
			s.write(
				CLAUDE,
				text.replace("### ", `${own}### `).replace(/Rule \d\./, rule),
			);
		},
		get: (s) =>
			matchIn(s, CLAUDE, /BY HAND (.)/) ?? matchIn(s, CLAUDE, /Rule (\d)\./),
	},
};

function box(kind) {
	const { target, part = PART, declares, get, put } = kind;
	const s = sandbox({ targets: ["claude", "codex", "antigravity"] });
	if (part === PART) {
		const more = { targets: [target], ...declares(1, s) };
		s.addPart({ id: PART, label: "One", description: "x", ...more });
	}
	const argv = ["--parts", part, "--targets", target];
	const it = {
		s,
		get: () => get(s),
		put: (value) => put(s, value),
		declare: (value) =>
			s.editPart(part, (it) => Object.assign(it, declares(value, s))),
		update: () => runOk(s, [...argv, "--yes"]),
		// Without an answer, so that a question about the value fails the test.
		confirm: (answers) => runOk(s, argv, answers),
		// The user agrees that creedify's value takes the place of theirs, and the run is cut off before that.
		async approve(value) {
			it.declare(value);
			const held = it.get();
			const start = () => s.run(argv, OURS_EVERYWHERE);
			if (kind.cut) await kind.cut(s, start);
			else await cutBeforeWrite(s, start, () => it.get() === held);
			assert.equal(it.get(), held);
		},
	};
	it.declare(1);
	return it;
}

// How the user came to a value of their own.
const ORIGINS = {
	"an edit": async (it) => {
		await it.update();
		it.put("A");
	},
	"one from before creedify": async (it) => it.put("A"),
};

// A block from before creedify is replaced without a question, and a hook from then not at all.
const ONLY_EDITS = ["a rules block", "a hook"];

for (const [name, kind] of Object.entries(KINDS)) {
	for (const [origin, make] of Object.entries(ORIGINS)) {
		if (origin !== "an edit" && ONLY_EDITS.includes(name)) continue;

		const cutOff = async () => {
			const it = box(kind);
			await make(it);
			await it.approve(2);
			return it;
		};

		test(`${name}, ${origin}: a replacement that was approved and cut off goes on without a question`, async () => {
			const it = await cutOff();
			await it.confirm();
			assert.equal(it.get(), "2");
		});

		test(`${name}, ${origin}: a yes to one value is none to another`, async () => {
			const silent = await cutOff();
			silent.declare(3);
			await silent.update();
			assert.equal(silent.get(), "A");

			const it = await cutOff();
			it.declare(3);
			const asked = await it.confirm(OURS_EVERYWHERE);
			assert.equal(questions(asked).length, 1);
			assert.equal(it.get(), "3");
		});

		test(`${name}, ${origin}: a no ends the yes from before it`, async () => {
			for (const next of [2, 3]) {
				const it = await cutOff();
				it.put("B");
				await it.update();
				assert.equal(it.get(), "B");
				it.put("A");
				it.declare(next);
				await it.update();
				assert.equal(it.get(), "A", `value ${next}`);
				it.declare(2);
				await it.update();
				assert.equal(it.get(), "A", `value 2 after ${next}`);
			}
		});

		test(`${name}, ${origin}: a removal leaves what was yet to be replaced`, async () => {
			const it = await cutOff();
			await runOk(it.s, ["remove", "--yes"]);
			assert.equal(it.get(), "A");
		});
	}

	test(`${name}: creedify's own value is updated to any other after a cut-off run`, async () => {
		const it = box(kind);
		await it.update();
		await it.approve(2);
		it.declare(3);
		await it.confirm();
		assert.equal(it.get(), "3");
	});

	test(`${name}: creedify's own value that came back is updated after a cut-off replacement of an edit`, async () => {
		for (const next of [2, 3]) {
			const it = box(kind);
			await it.update();
			it.put("A");
			await it.approve(2);
			it.put("1");
			it.declare(next);
			await it.confirm();
			assert.equal(it.get(), String(next));
		}
	});
}

test("a no to the whole run takes back no yes to a value", async () => {
	const it = box(KINDS["a key of a JSON file"]);
	it.put("A");
	await it.approve(2);
	const run = await it.confirm({ confirm: false });
	assert.match(run.out, /Nothing was changed/);
	await it.confirm();
	assert.equal(it.get(), "2");
});

// An edit in the block of an agent that has two parts with rules, whose approved replacement was cut off.
async function editedBlock() {
	const s = sandbox({ targets: ["claude", "codex"] });
	s.write(CLAUDE, "orig\n");
	const give = (id, rule) =>
		s.editPart(id, (part) => {
			part.rules = [{ id, category: "testing", rule }];
		});
	for (const id of RULES) give(id, `Of ${id}.`);
	const argv = ["--parts", RULES.join(), "--targets", "claude"];
	await runOk(s, [...argv, "--yes"]);
	s.write(CLAUDE, s.read(CLAUDE).replace("### ", "BY HAND\n\n### "));
	const edited = s.read(CLAUDE);
	give("fx-rules", "Another rule.");
	await cutBeforeWrite(
		s,
		() => s.run(argv, OURS_EVERYWHERE),
		() => s.read(CLAUDE) === edited,
	);
	return { s, edited };
}

const OTHERS = {
	memorize: (s) => memorize(s, "memo"),
	render: (s) => render(s),
	"a removal of another part with rules": (s) =>
		runOk(s, ["remove", "fx-skills", "--yes"]),
	"a removal of its own part": (s) => runOk(s, ["remove", "fx-rules", "--yes"]),
	"unticking its agent": (s) =>
		runOk(s, [], { parts: RULES, targets: ["codex"], confirm: true }),
	"a full removal": (s) => runOk(s, ["remove", "--yes"]),
};

for (const [how, start] of Object.entries(OTHERS)) {
	test(`an edit that was yet to be replaced stays the user's through ${how}`, async () => {
		const { s, edited } = await editedBlock();
		await start(s);
		assert.equal(s.read(CLAUDE), edited);
	});
}

for (const how of ["a removal of its own part", "unticking its agent"]) {
	test(`an edit that was yet to be replaced is asked about when its block comes back after ${how}`, async () => {
		const { s, edited } = await editedBlock();
		await OTHERS[how](s);
		const back = ["--parts", RULES.join(), "--targets", "claude"];
		const answers = { [`block:claude:${CLAUDE}`]: "theirs", confirm: true };
		assert.equal(questions(await runOk(s, back, answers)).length, 1);
		assert.equal(s.read(CLAUDE), edited);
	});
}

test("a removal leaves a block from before creedify that was yet to be replaced", async () => {
	const s = sandbox({ targets: ["claude"] });
	const argv = ["--parts", "fx-rules", "--targets", "claude", "--yes"];
	await runOk(s, argv);
	const own = `mine\n\n${s.read(CLAUDE).replace("### ", "OLD\n\n### ")}`;
	await runOk(s, ["remove", "--yes"]);
	s.write(CLAUDE, own);
	await cutBeforeWrite(
		s,
		() => runOk(s, argv),
		() => s.read(CLAUDE) === own,
	);
	await runOk(s, ["remove", "--yes"]);
	assert.equal(s.read(CLAUDE), own);
});
