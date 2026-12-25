// A run that stops after any of its writes is finished by running the command again.
import assert from "node:assert/strict";
import { rmSync, symlinkSync } from "node:fs";
import { basename } from "node:path";
import { test } from "node:test";
import {
	afterEachCut,
	cutAfterRemoval,
	cutBeforeWrite,
	repeatAfterEachCut,
} from "./helpers/cut-off.mjs";
import { CONFIG, items, SETTINGS, STATE } from "./helpers/install.mjs";
import { editState, runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

const CLAUDE = ".claude/CLAUDE.md";
const CODEX = ".codex/AGENTS.md";
const AGY = ".gemini/config/mcp_config.json";

test("a first install cut off after any write is finished by the next run", async () => {
	const s = sandbox();
	s.write(SETTINGS, `{"effortLevel":"low","env":{"A":"1"}}`);
	const states = await repeatAfterEachCut(s, ["--yes"]);
	assert.ok(states > 20, `only ${states} states`);
});

const inSettings = { target: "claude", file: `~/${SETTINGS}` };
// Each is put into a container that the file does not have. `empty` is the file with that container made
// by hand.
const IN_CONTAINERS = {
	"a key": {
		target: "claude",
		file: SETTINGS,
		before: `{\n\t"mine": true\n}\n`,
		empty: `{\n\t"mine": true,\n\t"env": {}\n}\n`,
		declares: { settings: [{ ...inSettings, path: ["env", "A"], value: "X" }] },
	},
	"a list entry": {
		target: "claude",
		file: SETTINGS,
		before: "{}\n",
		empty: `{\n  "permissions": {\n    "ask": []\n  }\n}\n`,
		declares: {
			lists: [
				{ ...inSettings, path: ["permissions", "ask"], add: ["Bash(x)"] },
			],
		},
	},
	"a hook": {
		target: "claude",
		file: SETTINGS,
		before: "{}\n",
		empty: `{\n  "hooks": {\n    "Stop": []\n  }\n}\n`,
		declares: {
			hooks: [{ event: "Stop", hook: { type: "command", command: "x" } }],
		},
	},
	"a key of a TOML file": {
		target: "codex",
		file: CONFIG,
		before: `model = "mine"\n`,
		empty: `model = "mine"\n\n[features]\n`,
		declares: {
			settings: [
				{
					target: "codex",
					file: `~/${CONFIG}`,
					path: ["features", "a"],
					value: true,
				},
			],
		},
	},
	"an MCP entry of Antigravity": {
		target: "antigravity",
		file: AGY,
		before: `{\n\t"mine": true\n}\n`,
		empty: `{\n\t"mine": true,\n\t"mcpServers": {}\n}\n`,
		declares: {
			mcp: [{ target: "antigravity", name: "m", entry: { command: "x" } }],
		},
	},
	"an MCP entry of Codex": {
		target: "codex",
		file: CONFIG,
		before: `model = "mine"\n`,
		empty: `model = "mine"\n\n[mcp_servers]\n`,
		declares: {
			mcp: [{ target: "codex", name: "m", entry: { command: "x" } }],
		},
	},
};

// What is written without a container of creedify's: `claude mcp` makes its own.
const OTHERS = {
	"an MCP entry of Claude Code": {
		target: "claude",
		file: ".claude.json",
		before: `{\n  "mcpServers": {}\n}\n`,
		declares: {
			mcp: [{ target: "claude", name: "m", entry: { command: "x" } }],
		},
	},
	"the rules block": {
		target: "codex",
		file: CODEX,
		before: "mine\n",
		declares: {
			rendersRules: true,
			rules: [{ id: "a", category: "testing", rule: "A rule." }],
		},
	},
};

// A home with the file as it was `before`, or without it, and what installs the part that `declares`
// the item.
function boxOf({ target, file, declares }, before) {
	const s = sandbox({ targets: ["claude", "codex", "antigravity"] });
	const part = { id: "one", label: "One", description: "x" };
	s.addPart({ ...part, targets: [target], ...declares });
	if (before !== undefined) s.write(file, before);
	const argv = ["--parts", "one", "--targets", target, "--yes"];
	return { s, install: () => runOk(s, argv) };
}

const readOr = (s, file) => (s.exists(file) ? s.read(file) : undefined);

for (const [name, kind] of Object.entries({ ...IN_CONTAINERS, ...OTHERS })) {
	const { file } = kind;
	// `claude mcp` leaves the file that it made.
	const starts =
		file === ".claude.json" ? [kind.before] : [kind.before, undefined];
	for (const before of starts) {
		const what = before === undefined ? "the file" : "the container";
		test(`${name}: ${what} goes too when the install was cut off after any write`, async () => {
			for (const isRepeated of [true, false]) {
				const { s, install } = boxOf(kind, before);
				const states = await afterEachCut(s, install, async () => {
					if (isRepeated) await install();
					await s.run(["remove", "--yes"]);
					assert.equal(readOr(s, file), before);
				});
				assert.ok(states > 5, `only ${states} states`);
			}
		});
	}
}

for (const [name, kind] of Object.entries(IN_CONTAINERS)) {
	const { file, before, empty } = kind;
	const box = () => boxOf(kind, before);

	test(`${name}: a container that the user made after the install was cut off stays`, async () => {
		const { s, install } = box();
		await cutBeforeWrite(s, install, () => s.read(file) === before);
		s.write(file, empty);
		await install();
		assert.notEqual(s.read(file), empty);
		await runOk(s, ["remove", "--yes"]);
		assert.equal(s.read(file), empty);
	});

	test(`${name}: a container that the user made after the removal was cut off stays`, async () => {
		const { s, install } = box();
		await install();
		await cutAfterRemoval(
			s,
			() => runOk(s, ["remove", "one", "--yes"]),
			() => s.read(file) === before,
		);
		s.write(file, empty);
		await runOk(s, ["remove", "one", "--yes"]);
		assert.equal(s.read(file), empty);
	});

	// It cannot be told from one that the user made anew.
	test(`${name}: a container that the user emptied stays`, async () => {
		const { s, install } = box();
		await install();
		s.write(file, empty);
		const one = ["--parts", "one", "--targets", kind.target];
		const idle = async (...argv) => {
			const all = s.snapshot();
			const run = await runOk(s, [...argv, "--yes"]);
			assert.deepEqual(s.snapshot(), all);
			return run.out;
		};
		await idle("remove", "--dry-run");
		await idle(...one, "--dry-run");
		// Remembers that the value stays away.
		await install();
		assert.match(await idle(...one), /Nothing to change\./);
		await runOk(s, ["remove", "--yes"]);
		assert.equal(s.read(file), empty);
	});
}

// How the container goes while another part keeps the record. Each ends with the user's file as it was,
// or without it.
const DEPARTURES = {
	"its part was removed": (s) => runOk(s, ["remove", "one", "--yes"]),
	"the user deleted it and its part was removed"(s, { file, before }) {
		s.write(file, before);
		return runOk(s, ["remove", "one", "--yes"]);
	},
	"the user deleted its file and its part was removed"(s, { file }) {
		rmSync(s.path(file));
		return runOk(s, ["remove", "one", "--yes"]);
	},
	async "an install finished the removal of its part that was cut off"(
		s,
		{ file, before },
	) {
		await cutAfterRemoval(
			s,
			() => runOk(s, ["remove", "one", "--yes"]),
			() => readOr(s, file) === before,
		);
		// One with nothing to change would not write the record.
		const all = "claude,codex,antigravity";
		await runOk(s, ["--parts", "fx-skills", "--targets", all, "--yes"]);
		assert.ok(items(s).every(({ status }) => status === "done"));
	},
	"the removal of its part was cut off": (s, { file, before }) =>
		cutAfterRemoval(
			s,
			() => runOk(s, ["remove", "one", "--yes"]),
			() => readOr(s, file) === before,
		),
};

for (const [name, kind] of Object.entries(IN_CONTAINERS)) {
	const { target, file, before, empty } = kind;
	for (const [how, leave] of Object.entries(DEPARTURES)) {
		test(`${name}: a container that the user made stays, where creedify's went because ${how}`, async () => {
			const { s, install } = boxOf(kind, before);
			await runOk(s, ["--parts", "fx-skills", "--targets", target, "--yes"]);
			await install();
			await leave(s, kind);
			s.write(file, empty);
			await install();
			assert.notEqual(s.read(file), empty);
			await runOk(s, ["remove", "--yes"]);
			assert.equal(s.read(file), empty);
		});
	}
}

const EMPTY_FILES = { [CONFIG]: "", [CODEX]: "" };

for (const [name, kind] of Object.entries({
	...IN_CONTAINERS,
	"the rules block": OTHERS["the rules block"],
})) {
	const { target, file } = kind;
	const nothing = EMPTY_FILES[file] ?? "{}\n";
	const others = ["--parts", "fx-skills", "--targets", target, "--yes"];
	const without = { ...kind, before: undefined };
	const remove = (s, ...parts) => runOk(s, ["remove", ...parts, "--yes"]);

	for (const [how, leave] of Object.entries(DEPARTURES)) {
		if (how === "the user deleted it and its part was removed") continue;
		// Any install writes the block again while its part is on record.
		if (file === CODEX && how.startsWith("an install finished")) continue;
		test(`${name}: an empty file that the user made stays, where creedify's went because ${how}`, async () => {
			const { s, install } = boxOf(without);
			await runOk(s, others);
			await install();
			await leave(s, without);
			assert.ok(!s.exists(file));
			s.write(file, nothing);
			await install();
			assert.notEqual(s.read(file), nothing);
			await remove(s);
			assert.equal(readOr(s, file), nothing);
		});
	}

	test(`${name}: an empty file that the user made in place of creedify's stays`, async () => {
		for (const between of [
			() => {},
			(s, install) => install(),
			(s) => remove(s, "fx-skills"),
		]) {
			const { s, install } = boxOf(without);
			await runOk(s, others);
			await install();
			rmSync(s.path(file));
			await between(s, install);
			s.write(file, nothing);
			await remove(s);
			assert.equal(readOr(s, file), nothing);
		}
	});

	test(`${name}: an empty file that the user made after a run was cut off stays`, async () => {
		const { s, install } = boxOf(without);
		await cutBeforeWrite(s, install, () => !s.exists(file));
		s.write(file, nothing);
		await install();
		assert.notEqual(s.read(file), nothing);
		await remove(s);
		assert.equal(readOr(s, file), nothing);

		await install();
		await cutAfterRemoval(
			s,
			() => remove(s, "one"),
			() => readOr(s, file) === nothing,
		);
		await remove(s, "one");
		assert.equal(readOr(s, file), nothing);
	});

	test(`${name}: an empty file that the user made where a link was stays`, async () => {
		const { s, install } = boxOf(without);
		await runOk(s, others);
		await install();
		const moved = `dotfiles/${basename(file)}`;
		s.write(moved, s.read(file));
		rmSync(s.path(file));
		symlinkSync(s.path(moved), s.path(file));
		await remove(s, "fx-skills");
		rmSync(s.path(file));
		s.write(file, nothing);
		await install();
		await remove(s);
		assert.equal(readOr(s, file), nothing);
	});
}

test("a text edited after the install of the block was cut off is as it was after its removal", async () => {
	const kind = OTHERS["the rules block"];
	for (const text of ["mine\nmore", "mine", "mine\n\n", "", undefined]) {
		const { s, install } = boxOf(kind, kind.before);
		await cutBeforeWrite(s, install, () => s.read(CODEX) === kind.before);
		if (text === undefined) rmSync(s.path(CODEX));
		else s.write(CODEX, text);
		await install();
		assert.match(s.read(CODEX), /A rule\./);
		await runOk(s, ["remove", "--yes"]);
		assert.equal(readOr(s, CODEX), text);
	}
});

test("a removal that was cut off names its rule in a block that was edited since", async () => {
	const s = sandbox({ targets: ["claude"] });
	s.editPart("fx-skills", (part) => {
		part.skills = [];
		part.rules = [{ id: "a", category: "testing", rule: "Of skills." }];
	});
	await runOk(s, ["--parts", "fx-rules,fx-skills", "--yes"]);
	const record = s.json(STATE);
	const text = s.read(CLAUDE);
	await runOk(s, ["remove", "fx-skills", "--yes"]);
	const [{ value }] = items(s, "block");
	// As a removal leaves it that is killed once the new value is on record, before it is written.
	editState(s, (state) => {
		Object.assign(state, record);
		const block = state.items.find((item) => item.kind === "block");
		const before = { present: true, value: block.value };
		Object.assign(block, { before, value, status: "pending" });
	});
	const edited = text.replace("### ", "by hand\n\n### ");
	s.write(CLAUDE, edited);
	const run = await runOk(s, ["remove", "fx-skills", "--yes"]);
	assert.equal(s.read(CLAUDE), edited);
	assert.match(run.out, /take these rules out by hand: Of skills\./);
});

for (const shared of [false, true]) {
	const where = shared ? "from one shared file" : "from two files";
	test(`a removal cut off after any write takes the part's rule ${where} when it is repeated`, async () => {
		const s = sandbox();
		s.write(CLAUDE, "mine\n");
		if (shared) symlinkSync(s.path(CLAUDE), s.path(CODEX));
		s.editPart("fx-skills", (part) => {
			part.skills = [];
			part.rules = [{ id: "a", category: "testing", rule: "Of skills." }];
		});
		await runOk(s, ["--parts", "fx-rules,fx-skills", "--yes"]);
		assert.match(s.read(CODEX), /Of skills\./);
		const states = await repeatAfterEachCut(s, [
			"remove",
			"fx-skills",
			"--yes",
		]);
		assert.ok(states > 5, `only ${states} states`);
		assert.doesNotMatch(s.read(CODEX), /Of skills\./);
	});
}
