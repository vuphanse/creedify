// Runs in which something goes wrong, and what that leaves behind.
import assert from "node:assert/strict";
import {
	chmodSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadParts } from "../src/definitions.mjs";
import { makePlan } from "../src/plan.mjs";
import { BEGIN, END } from "../src/preferences/block.mjs";
import { openRecord } from "../src/record.mjs";
import {
	CONFIG,
	items,
	SETTINGS,
	skillId,
	STATE,
	under,
} from "./helpers/install.mjs";
import { appears, moduleUrl, startModule } from "./helpers/module-child.mjs";
import { sandbox, walk } from "./helpers/sandbox.mjs";
import { repoRoot } from "./helpers/test-paths.mjs";

const SKILL = ".claude/skills/shaping-specs/SKILL.md";
const notAsRoot = {
	skip: process.getuid?.() === 0 && "file modes do not bind root",
};

test("a failing part stops alone", async () => {
	const s = sandbox();
	s.write(".claude/settings.json", "{ not json");
	const r = await s.run([
		...["--parts", "fx-skills,fx-settings"],
		...["--targets", "claude", "--yes"],
	]);
	assert.equal(r.code, 1);
	assert.match(r.out, /fx-settings.*settings\.json/s);
	assert.equal(s.read(".claude/settings.json"), "{ not json");
	assert.ok(s.exists(SKILL));
	assert.deepEqual(Object.keys(s.json(STATE).parts), ["fx-skills"]);
});

test("a settings link to a credential file stops its part", async () => {
	const s = sandbox();
	const marker = "mark-credential";
	s.write(".codex/auth.json", marker);
	chmodSync(s.path(".codex/auth.json"), 0o000);
	symlinkSync(s.path(".codex/auth.json"), s.path(SETTINGS));
	const before = under(s.snapshot(), ".codex/auth.json");
	const r = await s.run([
		...["--parts", "fx-skills,fx-settings"],
		...["--targets", "claude", "--yes"],
	]);
	assert.equal(r.code, 1);
	assert.match(r.out, /fx-settings: .*settings\.json.*auth\.json/);
	assert.ok(s.exists(SKILL), r.out);
	assert.deepEqual(under(s.snapshot(), ".codex/auth.json"), before);
	const own = walk(s.path(".creedify")).filter((path) =>
		lstatSync(path).isFile(),
	);
	assert.ok(own.length > 0);
	for (const path of own) {
		assert.ok(!readFileSync(path, "utf8").includes(marker), path);
	}
});

test("a value changed after the preview is not overwritten", async () => {
	const s = sandbox();
	const r = await s.run(
		["--parts", "fx-skills,fx-settings", "--targets", "claude"],
		{
			confirm: () => {
				s.write(SETTINGS, `{"effortLevel":"mine"}`);
				s.write(SKILL, "mine\n");
				return true;
			},
		},
	);
	assert.equal(r.code, 1);
	assert.equal(s.read(SETTINGS), `{"effortLevel":"mine"}`);
	assert.equal(s.read(SKILL), "mine\n");
	const failed = r.out.split("Failed:")[1];
	assert.match(failed, /fx-skills: .*shaping-specs.*changed after the preview/);
	assert.match(failed, /fx-settings: .*effortLevel.*changed after the preview/);
	assert.deepEqual(
		items(s).filter((item) => item.location.includes("shaping-specs")),
		[],
	);
});

test("a skill whose source changes after the preview is not copied", async () => {
	const s = sandbox();
	const folder = join(s.root, "extra");
	const source = join(folder, "mine", "skills", "sample");
	const supply = (text) => {
		mkdirSync(source, { recursive: true });
		writeFileSync(join(source, "SKILL.md"), text);
		return true;
	};
	const sample = ".claude/skills/sample";
	const file = `${sample}/SKILL.md`;
	const mine = { id: "mine", label: "Mine", description: "A skill of mine" };
	s.addPart({ ...mine, skills: [{ from: "part", name: "sample" }] }, folder);
	const argv = [
		...["--extra-parts", folder, "--parts", "mine"],
		...["--targets", "claude"],
	];
	const swap = async (from, to, answers) => {
		supply(from);
		const run = await s.run(argv, { ...answers, confirm: () => supply(to) });
		assert.equal(run.code, 1, run.out);
		assert.match(run.out, /sample: .*changed after the preview/);
	};

	await swap("A\n", "B\n");
	assert.ok(!s.exists(sample));
	assert.deepEqual(items(s, "skill"), []);
	assert.equal(s.json(STATE).parts.mine, undefined);

	s.write(file, "the user's\n");
	const theirs = s.snapshot(["sample"]);
	await swap("A\n", "B\n", { [skillId("sample")]: "replace" });
	assert.deepEqual(s.snapshot(["sample"]), theirs);
	assert.deepEqual(items(s, "skill"), []);

	supply("A\n");
	const first = await s.run(argv, { [skillId("sample")]: "replace" });
	assert.equal(first.code, 0, first.out);
	const installed = s.snapshot(["sample"]);
	await swap("B\n", "C\n");
	assert.deepEqual(s.snapshot(["sample"]), installed);
	const next = await s.run([...argv, "--yes"]);
	assert.equal(next.code, 0, next.out);
	assert.equal(s.read(file), "C\n");

	const removed = await s.run(["remove", "--yes"]);
	assert.equal(removed.code, 0, removed.out);
	assert.equal(s.read(file), "the user's\n");
	assert.ok(!s.exists(STATE));
});

test("a key changed by another program beside ours is kept", async () => {
	const s = sandbox();
	const r = await s.run(["--parts", "fx-settings", "--targets", "claude"], {
		confirm: () => {
			s.write(SETTINGS, `{"other":"theirs"}`);
			return true;
		},
	});
	assert.equal(r.code, 0, r.out);
	assert.equal(s.json(SETTINGS).other, "theirs");
	assert.equal(s.json(SETTINGS).effortLevel, "xhigh");
});

test("a record another run changed ends the run", async () => {
	const s = sandbox();
	const r = await s.run(["--parts", "fx-skills", "--targets", "claude"], {
		confirm: () => {
			s.write(
				STATE,
				JSON.stringify({
					version: 1,
					corpusCommit: null,
					knownParts: [],
					link: null,
					parts: {},
					files: {},
					items: [],
					kept: [],
					commands: [],
				}),
			);
			return true;
		},
	});
	assert.equal(r.code, 1);
	assert.match(r.out, /state\.json changed/);
	assert.ok(!s.exists(".claude/skills"));
	assert.ok(!s.exists(".creedify/lock"));
});

test(
	"a failure in the middle of a part leaves a true record",
	notAsRoot,
	async () => {
		const s = sandbox();
		s.write(CONFIG, "# mine\n");
		chmodSync(s.path(".codex"), 0o500);
		let r;
		try {
			r = await s.run([
				...["--parts", "fx-settings,fx-skills,fx-requires"],
				...["--targets", "claude,codex", "--yes"],
			]);
		} finally {
			chmodSync(s.path(".codex"), 0o700);
		}
		assert.equal(r.code, 1);
		assert.equal(s.read(CONFIG), "# mine\n");
		assert.equal(s.json(SETTINGS).effortLevel, "xhigh");
		assert.equal(s.json(SETTINGS).permissions, undefined);
		const settings = items(s, "key").filter((i) => i.part === "fx-settings");
		assert.deepEqual(
			settings.map((i) => [i.target, i.status, i.before]),
			[
				["claude", "done", undefined],
				["codex", "pending", { present: false }],
			],
		);
		assert.deepEqual(items(s, "list"), []);
		assert.match(r.out.split("Done:")[1], /fx-settings: .*effortLevel/);
		assert.match(r.out.split("Failed:")[1], /fx-settings: .*config\.toml/);
		// fx-skills fails on the same folder, so what requires it is skipped.
		assert.match(r.out, /fx-requires: requires fx-skills/);
		assert.equal(s.json(SETTINGS).outputStyle, undefined);
	},
);

test("a part that cannot be planned changes nothing and takes its dependants", async () => {
	const s = sandbox();
	s.write(".codex/skills/shaping-specs", "a file, not a folder");
	const r = await s.run(["--parts", "fx-requires,fx-settings", "--yes"]);
	assert.equal(r.code, 1);
	assert.ok(!s.exists(SKILL));
	assert.ok(!s.exists(".claude/skills/diagnosing-bugs"));
	assert.match(r.out, /fx-skills: .*shaping-specs: not a skill folder/);
	assert.match(r.out, /fx-requires: requires fx-skills/);
	assert.equal(s.json(SETTINGS).outputStyle, undefined);
	assert.equal(s.json(SETTINGS).effortLevel, "xhigh");
});

test("a file that two parts need fails both", async () => {
	const s = sandbox();
	s.write(SETTINGS, "[]");
	const r = await s.run([
		...["--parts", "fx-settings,fx-requires"],
		...["--targets", "claude", "--yes"],
	]);
	assert.equal(r.code, 1);
	const failed = r.out.split("Failed:")[1];
	assert.match(failed, /fx-settings: ~\/\.claude\/settings\.json: does not/);
	assert.match(failed, /fx-requires: ~\/\.claude\/settings\.json: does not/);
	assert.equal(s.read(SETTINGS), "[]");
	assert.ok(s.exists(SKILL), "fx-skills needs no settings");
});

test("a rules file of the user's that cannot be read stops the rules", async () => {
	const s = sandbox();
	s.write(".creedify/preferences.local.json", "{ mark-private");
	const r = await s.run([
		...["--parts", "fx-rules,fx-skills"],
		...["--targets", "claude", "--yes"],
	]);
	assert.equal(r.code, 1);
	assert.match(
		r.out,
		/fx-rules: .*preferences\.local\.json: is not valid JSON/,
	);
	assert.doesNotMatch(r.out, /mark-private/);
	assert.ok(!s.exists(".claude/CLAUDE.md"));
	assert.ok(s.exists(SKILL));
});

test("a part that is skipped or fails gives the block no rules", async () => {
	const s = sandbox();
	const rule = (id) => [{ id, category: "testing", rule: `Do ${id}.` }];
	s.editPart("fx-skills", (part) => (part.rules = rule("from-the-failed")));
	s.editPart("fx-requires", (part) => (part.rules = rule("from-the-skipped")));
	// A skill the corpus does not have fails the part that declares it.
	s.corpus.commit("shaping-specs", { "SKILL.md": null });
	rmSync(s.corpus.path("skills", "shaping-specs"), { recursive: true });
	s.corpus.commit("shaping-specs", {});
	const r = await s.run([
		...["--parts", "fx-rules,fx-requires"],
		...["--targets", "claude", "--yes"],
	]);
	assert.equal(r.code, 1, r.out);
	const block = s.read(".claude/CLAUDE.md");
	assert.doesNotMatch(block, /from-the-(failed|skipped)/);
});

const rule = (id) => [{ id, category: "testing", rule: `Do ${id}.` }];
const BLOCK = ".claude/CLAUDE.md";
const ruleIds = (s, part) =>
	(s.json(STATE).parts[part]?.rules ?? []).map(({ id }) => id);

test("a part that fails while applying, and its dependant, give the block no rules", async () => {
	const s = sandbox();
	s.editPart("fx-mcp", (part) => (part.rules = rule("from-the-failed")));
	s.editPart("fx-requires", (part) => {
		part.requires = ["fx-mcp"];
		part.rules = rule("from-the-dependant");
	});
	s.claude.fail(1, "boom");
	const run = [
		...["--parts", "fx-rules,fx-requires"],
		...["--targets", "claude", "--yes"],
	];
	const failed = await s.run(run);
	assert.equal(failed.code, 1, failed.out);
	assert.match(failed.out, /fx-requires: requires fx-mcp, which failed/);
	assert.doesNotMatch(s.read(BLOCK), /from-the-/);
	assert.deepEqual(ruleIds(s, "fx-mcp"), []);
	assert.deepEqual(ruleIds(s, "fx-requires"), []);

	const again = await s.run(run);
	assert.equal(again.code, 0, again.out);
	assert.match(s.read(BLOCK), /from-the-failed/);
	assert.match(s.read(BLOCK), /from-the-dependant/);
	assert.deepEqual(ruleIds(s, "fx-mcp"), ["from-the-failed"]);
	assert.deepEqual(ruleIds(s, "fx-requires"), ["from-the-dependant"]);
	const unchanged = await s.run(run);
	assert.match(unchanged.out, /^Nothing to change\.$/m);
});

test("an installed part that fails keeps its rules in the block and the record", async () => {
	const s = sandbox();
	s.editPart("fx-mcp", (part) => (part.rules = rule("earlier")));
	const run = [
		...["--parts", "fx-rules,fx-mcp"],
		...["--targets", "claude", "--yes"],
	];
	await s.run(run);
	s.editPart("fx-mcp", (part) => {
		part.rules = rule("later");
		part.mcp[0].entry.args = ["serve"];
	});
	s.clearCalls();
	s.claude.fail(1, "boom");
	const before = under(s.snapshot(), BLOCK);
	const failed = await s.run(run);
	assert.equal(failed.code, 1, failed.out);
	assert.deepEqual(under(s.snapshot(), BLOCK), before);
	assert.deepEqual(ruleIds(s, "fx-mcp"), ["earlier"]);
});

const CODEX_BLOCK = ".codex/AGENTS.md";
const BOTH = ["claude", "codex"];
const partTargets = (s, part) => s.json(STATE).parts[part]?.targets;
// The rules of the tests in an instruction file, in the order they have there.
const rulesIn = (s, file) =>
	s.exists(file) ? s.read(file).match(/(?<=Do )from-[a-z-]+/g) : null;

test("a part that fails on an agent added to it gives that agent's block no rules", async () => {
	const s = sandbox();
	s.editPart("fx-mcp", (part) => (part.rules = rule("from-mcp")));
	s.editPart("fx-requires", (part) => {
		part.requires = ["fx-mcp"];
		part.rules = rule("from-requires");
	});
	const run = (targets) =>
		s.run([
			...["--parts", "fx-rules,fx-requires"],
			...["--targets", targets, "--yes"],
		]);
	await run("codex");
	const codexBlock = under(s.snapshot(), CODEX_BLOCK);
	s.claude.fail(1, "boom");
	const failed = await run("claude,codex");
	assert.equal(failed.code, 1, failed.out);
	assert.ok(s.exists(BLOCK));
	assert.equal(rulesIn(s, BLOCK), null);
	assert.deepEqual(under(s.snapshot(), CODEX_BLOCK), codexBlock);
	assert.deepEqual(partTargets(s, "fx-rules"), BOTH);
	assert.deepEqual(partTargets(s, "fx-mcp"), ["codex"]);
	assert.deepEqual(partTargets(s, "fx-requires"), ["codex"]);

	const again = await run("claude,codex");
	assert.equal(again.code, 0, again.out);
	assert.deepEqual(rulesIn(s, BLOCK), ["from-mcp", "from-requires"]);
	assert.deepEqual(partTargets(s, "fx-mcp"), BOTH);
	assert.deepEqual(partTargets(s, "fx-requires"), BOTH);
	const unchanged = await run("claude,codex");
	assert.match(unchanged.out, /^Nothing to change\.$/m);
});

test("a block that cannot be written gets the rules of the parts that are done in the next run", async () => {
	const s = sandbox();
	s.editPart("fx-skills", (part) => (part.rules = rule("from-earlier")));
	const run = ["--parts", "fx-rules,fx-skills", "--targets", "claude"];
	await s.run([...run, "--yes"]);
	s.editPart("fx-skills", (part) => (part.rules = rule("from-later")));
	const extra = join(s.root, "x");
	mkdirSync(join(extra, "fx-extra"), { recursive: true });
	writeFileSync(
		join(extra, "fx-extra", "part.json"),
		JSON.stringify({
			id: "fx-extra",
			label: "Extra",
			description: "One rule",
			rules: rule("from-extra"),
		}),
	);
	const written = s.read(BLOCK);
	const edited = written.replace("Do from-earlier.", "Do it by hand.");
	const failed = await s.run(
		[
			...["--parts", "fx-rules,fx-skills,fx-extra", "--extra-parts", extra],
			...["--targets", "claude"],
		],
		{ confirm: () => Boolean(s.write(BLOCK, edited)) },
	);
	assert.equal(failed.code, 1, failed.out);
	assert.match(failed.out, /fx-rules: .*CLAUDE\.md.*changed after the preview/);
	assert.equal(s.read(BLOCK), edited);
	assert.deepEqual(ruleIds(s, "fx-skills"), ["from-later"]);
	assert.deepEqual(ruleIds(s, "fx-extra"), ["from-extra"]);
	assert.deepEqual(partTargets(s, "fx-extra"), ["claude"]);

	s.write(BLOCK, written);
	const again = await s.run([...run, "--yes"]);
	assert.equal(again.code, 0, again.out);
	assert.deepEqual(rulesIn(s, BLOCK), ["from-later", "from-extra"]);
	const unchanged = await s.run([...run, "--yes"]);
	assert.match(unchanged.out, /^Nothing to change\.$/m);
});

test("an agent that a definition drops loses the part's rules once", async () => {
	const s = sandbox();
	s.editPart("fx-skills", (part) => (part.rules = rule("from-skills")));
	const run = [
		...["--parts", "fx-rules,fx-skills"],
		...["--targets", "claude,codex", "--yes"],
	];
	await s.run(run);
	assert.deepEqual(rulesIn(s, CODEX_BLOCK), ["from-skills"]);
	s.editPart("fx-skills", (part) => (part.targets = ["claude"]));
	const claudeBlock = under(s.snapshot(), BLOCK);
	const r = await s.run(run);
	assert.equal(r.code, 0, r.out);
	assert.match(r.out, /AGENTS\.md: update the rules block/);
	assert.equal(rulesIn(s, CODEX_BLOCK), null);
	assert.deepEqual(partTargets(s, "fx-skills"), ["claude"]);
	assert.deepEqual(under(s.snapshot(), BLOCK), claudeBlock);
	// What else the part put there is no longer declared, so it goes too.
	assert.ok(!s.exists(".codex/skills/shaping-specs"));
	assert.equal(
		items(s, "skill").filter((item) => item.target === "codex").length,
		0,
	);
	const unchanged = await s.run(run);
	assert.match(unchanged.out, /^Nothing to change\.$/m);
});

test("a block that fails for one agent does not count its part as installed", async () => {
	const s = sandbox();
	s.editPart("fx-skills", (part) => (part.rules = rule("from-skills")));
	const both = ["--parts", "fx-rules", "--targets", "claude,codex"];
	const failed = await s.run(both, {
		confirm: () => Boolean(s.write(CODEX_BLOCK, `${BEGIN}\nold\n${END}\n`)),
	});
	assert.equal(failed.code, 1, failed.out);
	const claudeBlock = under(s.snapshot(), BLOCK);
	assert.deepEqual(partTargets(s, "fx-rules"), []);
	assert.deepEqual(
		items(s, "block").map((item) => item.target),
		["claude"],
	);

	const other = await s.run([
		...["--parts", "fx-skills"],
		...["--targets", "claude", "--yes"],
	]);
	// The block is in place for Claude Code, so the rules go into it.
	assert.doesNotMatch(other.out, /not installed/);
	assert.notDeepEqual(under(s.snapshot(), BLOCK), claudeBlock);
	assert.deepEqual(rulesIn(s, BLOCK), ["from-skills"]);

	const again = await s.run([...both, "--yes"]);
	assert.equal(again.code, 0, again.out);
	assert.deepEqual(rulesIn(s, BLOCK), ["from-skills"]);
	assert.equal(rulesIn(s, CODEX_BLOCK), null);
	assert.deepEqual(partTargets(s, "fx-rules"), BOTH);
	const unchanged = await s.run([...both, "--yes"]);
	assert.match(unchanged.out, /^Nothing to change\.$/m);
});

test("each agent's block holds the rules of the parts that are done on it", async () => {
	// fx-mcp is the part that can fail, and fx-requires the one that is skipped with it.
	const version = (s, name) => {
		s.editPart("fx-mcp", (part) => {
			part.rules = rule(`from-mcp-${name}`);
			for (const { entry } of part.mcp) entry.args = [name];
		});
		s.editPart("fx-rules", (part) => (part.rules = rule(`from-own-${name}`)));
		s.editPart("fx-requires", (part) => {
			part.requires = ["fx-mcp"];
			part.rules = rule(`from-requires-${name}`);
		});
	};
	// Where the two parts were installed before, whether the run goes well, and which version of
	// their rules each block and the record then hold.
	for (const [before, works, claude, codex, targets] of [
		[[], true, "later", "later", BOTH],
		[[], false, null, null, []],
		[["claude"], true, "later", "later", BOTH],
		[["claude"], false, "earlier", null, ["claude"]],
		[["codex"], true, "later", "later", BOTH],
		[["codex"], false, null, "earlier", ["codex"]],
		[BOTH, true, "later", "later", BOTH],
		[BOTH, false, "earlier", "earlier", BOTH],
	]) {
		const s = sandbox();
		version(s, "earlier");
		await s.run([
			...["--parts", before.length ? "fx-rules,fx-requires" : "fx-rules"],
			...["--targets", (before.length ? before : BOTH).join(), "--yes"],
		]);
		version(s, "later");
		s.clearCalls();
		if (!works) s.claude.fail(1, "boom");
		const r = await s.run([
			...["--parts", "fx-rules,fx-requires"],
			...["--targets", BOTH.join(), "--yes"],
		]);
		const label = `installed on [${before}], ${works ? "done" : "failed"}`;
		assert.equal(r.code, works ? 0 : 1, `${label}\n${r.out}`);
		if (!works) assert.match(r.out, /fx-requires: requires fx-mcp, which/);

		for (const [file, name] of [
			[BLOCK, claude],
			[CODEX_BLOCK, codex],
		]) {
			// In the order of the parts, with the rule of the block's own part, which is done.
			const expected = [
				...(name ? [`from-mcp-${name}`] : []),
				"from-own-later",
				...(name ? [`from-requires-${name}`] : []),
			];
			assert.deepEqual(rulesIn(s, file), expected, `${label}: ${file}`);
		}

		assert.deepEqual(partTargets(s, "fx-rules"), BOTH, label);
		assert.deepEqual(partTargets(s, "fx-mcp"), targets, label);
		// The new part that failed has begun something; the new one that was skipped has not.
		const isNew = !targets.length;
		if (isNew) assert.equal(items(s, "mcp")[0].status, "pending", label);
		assert.deepEqual(
			partTargets(s, "fx-requires"),
			isNew ? undefined : targets,
			label,
		);
		const name = claude ?? codex;
		assert.deepEqual(
			["fx-mcp", "fx-requires"].map((id) => ruleIds(s, id)),
			name ? [[`from-mcp-${name}`], [`from-requires-${name}`]] : [[], []],
			label,
		);

		if (!works) continue;
		const values = (list) =>
			Object.fromEntries(list.map(({ target, value }) => [target, value]));
		const planned = r.plan.changes.map(({ item }) => item);
		assert.deepEqual(
			values(items(s, "block")),
			values(planned.filter((item) => item?.kind === "block")),
			`${label}: what is applied is what was planned`,
		);
	}
});

test("a cache that cannot be kept is reported and the changes stay", async () => {
	const s = sandbox();
	s.write(".creedify/cache", "a file, not a folder");
	const r = await s.run([
		...["--parts", "fx-skills"],
		...["--targets", "claude", "--yes"],
	]);
	assert.equal(r.code, 1);
	assert.match(r.out.split("Failed:")[1], /creedify: .*cache/);
	assert.ok(s.exists(SKILL));
	assert.equal(s.json(STATE).corpusCommit, s.corpus.head());
});

test("a change that was cut off is made again, and nothing else is overwritten", async () => {
	const cutOff = async () => {
		const s = sandbox();
		await s.run(["--parts", "fx-settings", "--targets", "claude", "--yes"]);
		const record = s.json(STATE);
		const item = record.items.find((i) => i.kind === "key");
		Object.assign(item, {
			status: "pending",
			before: { present: true, value: "earlier" },
		});
		s.write(STATE, JSON.stringify(record));
		return s;
	};
	for (const [left, expected] of [
		["earlier", "xhigh"],
		["mine", "mine"],
	]) {
		const s = await cutOff();
		s.write(SETTINGS, JSON.stringify({ effortLevel: left }));
		const r = await s.run([
			...["--parts", "fx-settings"],
			...["--targets", "claude", "--yes"],
		]);
		assert.equal(r.code, 0, r.out);
		assert.equal(s.json(SETTINGS).effortLevel, expected);
	}
});

test("an unexpected error names its part", async () => {
	const s = sandbox();
	s.editPart("fx-skills", () => {});
	const ctx = s.context();
	const parts = loadParts(ctx, []);
	const broken = parts.find((part) => part.id === "fx-skills");
	Object.defineProperty(broken, "skills", {
		get() {
			throw new TypeError("a bug");
		},
	});
	const plan = makePlan({
		ctx,
		store: openRecord(ctx),
		parts,
		selection: { targets: ["claude"], install: ["fx-skills"], remove: [] },
		corpus: { dir: s.corpus.dir, commit: s.corpus.head() },
		bundles: new Map(),
	});
	assert.deepEqual(plan.failed, [
		{ part: "fx-skills", reason: "unexpected error: TypeError: a bug" },
	]);
});

test("Ctrl-C during an agent's command stops the run", async () => {
	for (const whole of [true, false]) {
		const s = sandbox();
		const ready = join(s.root, "ready");
		// A claude that is busy until it is signalled, or for a second when only we are.
		const claude = join(s.bin, "claude");
		// The stand-in is a link to a file that every sandbox shares, so it is replaced, not written to.
		rmSync(claude);
		writeFileSync(claude, `#!/bin/sh\n: > '${ready}'\nexec /bin/sleep 1\n`);
		chmodSync(claude, 0o755);
		// Makes the sandbox's copy of the parts.
		s.editPart("fx-mcp", () => {});
		const given = JSON.stringify({
			home: s.home,
			env: s.env,
			repoRoot,
			partsDir: s.partsDir,
		});
		const run = startModule(
			`
import { main } from ${JSON.stringify(moduleUrl("src/cli.mjs"))};
import { createContext } from ${JSON.stringify(moduleUrl("src/context.mjs"))};
const ctx = createContext(${given});
process.exitCode = await main(["--parts", "fx-mcp,fx-rules", "--targets", "claude,codex", "--yes"], ctx);
`,
			{ detached: true },
		);
		await appears(ready);
		process.kill(whole ? -run.child.pid : run.child.pid, "SIGINT");
		const { code, stderr } = await run.done;
		assert.equal(code, 130, stderr);
		// What was begun is in the record; nothing after the command was done.
		assert.equal(items(s, "mcp")[0].target, "claude");
		assert.deepEqual(items(s, "block"), []);
		assert.deepEqual(partTargets(s, "fx-mcp"), []);
		assert.deepEqual(partTargets(s, "fx-rules"), []);
		assert.ok(!s.exists(".claude/CLAUDE.md"));
		assert.ok(!s.exists(CONFIG));
		assert.ok(!s.exists(".creedify/lock"));
		assert.deepEqual(readdirSync(s.env.TMPDIR), []);
	}
});
