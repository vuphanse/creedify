// What a part needs on the machine, and the CLIs that are installed or upgraded only after a yes.
import assert from "node:assert/strict";
import {
	chmodSync,
	mkdirSync,
	readdirSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { main } from "../src/cli.mjs";
import { checkCli, missingNeeds, nodeEntry } from "../src/tools.mjs";
import { questions, SETTINGS, STATE } from "./helpers/install.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { STAND_INS } from "./helpers/stubs/box.mjs";

const cliBox = (options) => sandbox({ parts: "fixture-cli", ...options });
const without = (...names) => STAND_INS.filter((cmd) => !names.includes(cmd));
const skill = (name) => `.claude/skills/${name}/SKILL.md`;
const installs = (s) =>
	s.calls().filter((c) => ["install", "add"].includes(c.args[0]));
const commands = (s) =>
	s.json(STATE).commands.map(({ part, argv }) => ({ part, argv }));

const ADD_SHAKESPII = ["bun", "add", "-g", "shakespii"];
const ADD_WHISPER = ["npm", "install", "-g", "ai-whisper"];
const TOOL = ["--parts", "fx-tool", "--targets", "claude"];
const BUNDLE = ["--parts", "fx-bundle", "--targets", "claude"];
// A part's failed install, with what the command said under it.
const said = (id) =>
	new RegExp(`${id}: \`bun add -g shakespii\` failed.*\\n +registry is down`);
const RULE = { id: "fx-rule", category: "workflow", rule: "Say fx." };

test("missing need skips the whole part and names it", async () => {
	const cases = [
		{ missing: "bun", out: ["fx-tool"], hint: /bun\.sh/ },
		{
			missing: "npm",
			out: ["fx-bundle", "fx-memory"],
			hint: /nodejs\.org/,
		},
		{ missing: "claude", out: ["fx-memory"], hint: /claude\.com/ },
	];
	for (const { missing, out, hint } of cases) {
		const s = cliBox({ clis: without(missing) });
		const r = await s.run(["--yes"]);
		assert.equal(r.code, 0, r.out);
		for (const id of out) {
			assert.match(r.out, new RegExp(`${id}: .*needs ${missing}`), r.out);
		}
		assert.match(r.out, hint);
		assert.ok(s.exists(skill("shaping-specs")));
		assert.equal(s.exists(skill("authoring-skills")), !out.includes("fx-tool"));
		assert.equal(s.exists(skill("ai-whisper-sdd")), !out.includes("fx-bundle"));
		const memory = !out.includes("fx-memory");
		assert.equal(s.exists(SETTINGS), memory);
		assert.equal(s.exists(".claude.json"), memory);
		assert.equal(s.exists(".codex/config.toml"), memory);
		assert.deepEqual(installs(s), []);
	}
	// Claude Code is needed only for what is set up in it.
	const codex = cliBox({ clis: without("claude") });
	const r = await codex.run(["--targets", "codex", "--yes"]);
	assert.equal(r.code, 0, r.out);
	assert.ok(codex.exists(".codex/config.toml"), r.out);
});

test("a Claude Code MCP entry needs the claude command, declared or not", () => {
	const s = cliBox({ clis: without("claude") });
	const part = {
		targets: ["claude", "codex"],
		needs: [],
		mcp: [{ target: "claude", name: "x", entry: { command: "x" } }],
	};
	const needs = missingNeeds(s.context(), part, ["claude"]);
	assert.deepEqual(
		needs.map((need) => need.command),
		["claude"],
	);
	assert.deepEqual(missingNeeds(s.context(), part, ["codex"]), []);
});

test("an installed CLI is used and its version reported", async () => {
	const s = cliBox();
	const r = await s.run(["--targets", "claude"]);
	assert.equal(r.code, 0, r.out);
	assert.deepEqual(questions(r), []);
	assert.deepEqual(installs(s), []);
	assert.match(r.out, /ai-cortex 0\.20\.0 is installed/);
	assert.match(r.out, /whisper 0\.24\.0 is installed/);
	assert.match(r.out, /shakespii 0\.3\.2 is installed/);
	assert.deepEqual(
		commands(s).filter((c) => c.argv[0] !== "claude"),
		[],
	);
	assert.doesNotMatch(s.read(STATE), /0\.20\.0|0\.3\.2/);
});

test("a missing CLI is installed only after a yes", async () => {
	const fresh = () => cliBox({ clis: without("shakespii") });
	const yes = { "cli:-:shakespii": "yes" };

	const s = fresh();
	let before;
	const r = await s.run(TOOL, {
		...yes,
		confirm: () => {
			before = installs(s).length;
			return true;
		},
	});
	assert.equal(r.code, 0, r.out);
	assert.equal(before, 0);
	const [asked] = questions(r);
	assert.equal(asked.type, "cli");
	assert.match(asked.text, /bun add -g shakespii/);
	assert.match(r.asked.at(-1).shown, /bun add -g shakespii/);
	assert.deepEqual(
		installs(s).map((c) => [c.cmd, ...c.args]),
		[ADD_SHAKESPII],
	);
	assert.deepEqual(commands(s), [{ part: "fx-tool", argv: ADD_SHAKESPII }]);
	assert.ok(s.exists(skill("authoring-skills")));

	for (const [flags, answers] of [
		[[], { ...yes, confirm: false }],
		[["--dry-run"], yes],
		[[], { "cli:-:shakespii": "no" }],
		[["--yes"], {}],
	]) {
		const left = fresh();
		const untouched = left.snapshot();
		const run = await left.run([...TOOL, ...flags], answers);
		assert.equal(run.code, 0, run.out);
		assert.deepEqual(installs(left), []);
		assert.deepEqual(left.snapshot(), untouched);
		if (answers["cli:-:shakespii"] !== "yes") {
			assert.match(run.out, /fx-tool: .*bun add -g shakespii/);
		}
	}
});

test("an old CLI is upgraded only after a yes", async () => {
	const old = () => {
		const s = cliBox();
		s.setVersion("whisper", "0.23.0");
		return s;
	};
	for (const [flags, answers] of [
		[[], { "cli:-:whisper": "no" }],
		[["--yes"], {}],
	]) {
		const s = old();
		const before = s.snapshot();
		const r = await s.run([...BUNDLE, ...flags], answers);
		assert.equal(r.code, 0, r.out);
		assert.match(r.out, /whisper 0\.23\.0.*0\.24\.0/);
		assert.match(r.out, /fx-bundle: .*npm install -g ai-whisper/);
		assert.deepEqual(installs(s), []);
		assert.equal(s.whisper.runs().length, 0);
		assert.deepEqual(s.snapshot(), before);
	}

	const s = old();
	const r = await s.run(BUNDLE, { "cli:-:whisper": "yes" });
	assert.equal(r.code, 0, r.out);
	const [asked] = questions(r);
	assert.match(asked.text, /0\.23\.0/);
	assert.match(asked.text, /0\.24\.0/);
	assert.deepEqual(commands(s), [{ part: "fx-bundle", argv: ADD_WHISPER }]);
	// The old release's skills are never staged.
	assert.equal(s.whisper.runs().length, 1);
	assert.match(s.read(skill("ai-whisper-sdd")), /ai-whisper 0\.24\.0/);

	const newer = cliBox();
	newer.setVersion("whisper", "1.2.0");
	const run = await newer.run([...BUNDLE, "--yes", "--install-clis"]);
	assert.equal(run.code, 0, run.out);
	assert.deepEqual(installs(newer), []);
});

test("a pre-release counts as older, and an unreadable version is asked about", () => {
	const s = cliBox();
	const cli = {
		command: "whisper",
		version: ["whisper", "--version"],
		minVersion: "0.24.0",
	};
	const check = (version, given = cli) => {
		s.setVersion("whisper", version);
		return checkCli(s.context(), given);
	};
	const old = (version) => ({ found: true, version, tooOld: true });
	assert.deepEqual(check("0.24.0-rc.1"), old("0.24.0-rc.1"));
	assert.deepEqual(check("0.9.9"), old("0.9.9"));
	assert.deepEqual(check("dev build"), old(null));
	assert.deepEqual(check("v0.24.1 (1.0.0)"), {
		found: true,
		version: "0.24.1",
		tooOld: false,
	});
	assert.equal(
		check("dev build", { ...cli, minVersion: undefined }).tooOld,
		false,
	);
	assert.deepEqual(check("1.0.0", { ...cli, command: "nothing-here" }), {
		found: false,
		version: null,
		tooOld: false,
	});
});

test("--install-clis allows installs and upgrades", async () => {
	const s = cliBox({ clis: without("shakespii") });
	s.setVersion("whisper", "0.23.0");
	const r = await s.run(["--targets", "claude", "--yes", "--install-clis"]);
	assert.equal(r.code, 0, r.out);
	assert.deepEqual(r.asked, []);
	// The part whose skills are listed only after its install goes first.
	assert.deepEqual(
		commands(s).filter((c) => c.argv[0] !== "claude"),
		[
			{ part: "fx-bundle", argv: ADD_WHISPER },
			{ part: "fx-tool", argv: ADD_SHAKESPII },
		],
	);
	assert.ok(s.exists(skill("authoring-skills")));
	assert.ok(s.exists(skill("ai-whisper-sdd")));

	// Without --yes it answers the CLI questions and no other.
	const asking = cliBox({ clis: without("shakespii") });
	asking.write(skill("authoring-skills"), "mine\n");
	const run = await asking.run([...TOOL, "--install-clis"], {
		"skill:claude:.claude/skills/authoring-skills": "skip",
	});
	assert.equal(run.code, 0, run.out);
	assert.deepEqual(
		questions(run).map((q) => q.type),
		["skill"],
	);
	assert.equal(installs(asking).length, 1);
});

test("an install's command is shown before it runs, and not by a dry run", async () => {
	const s = cliBox({ clis: without("shakespii") });
	// Any change to a part puts the parts in place, which the sandbox's own `run` would do.
	s.editPart("fx-tool", () => {});
	async function linesOf(argv) {
		const lines = [];
		const ctx = s.context({
			prompter: s.prompter(argv),
			out: (text) => lines.push({ text, installed: installs(s).length }),
		});
		assert.equal(await main(argv, ctx), 0);
		ctx.cleanup();
		return lines.filter(({ text }) => text.startsWith("Running "));
	}
	const argv = [...TOOL, "--yes", "--install-clis"];
	assert.deepEqual(await linesOf([...argv, "--dry-run"]), []);
	assert.deepEqual(await linesOf(argv), [
		{ text: "Running bun add -g shakespii …", installed: 0 },
	]);
	assert.equal(installs(s).length, 1);
	assert.deepEqual(await linesOf(argv), []);
});

test("a CLI that is still missing after its install fails the part", async () => {
	const s = cliBox({ clis: without("shakespii") });
	s.installLeavesNothing("shakespii");
	const r = await s.run([...TOOL, "--yes", "--install-clis"]);
	assert.equal(r.code, 1, r.out);
	assert.match(r.out, /fx-tool: .*installed, but .*not on your PATH/);
	assert.ok(r.out.includes(join(s.root, "g", "bin")), r.out);
	assert.ok(!s.exists(skill("authoring-skills")));
	assert.deepEqual(commands(s), [{ part: "fx-tool", argv: ADD_SHAKESPII }]);
	assert.equal(s.json(STATE).parts["fx-tool"], undefined);

	// An install that fails is not recorded, and shows what it said.
	const broken = cliBox({ clis: without("shakespii") });
	broken.failInstalls("registry is down");
	const run = await broken.run([
		"--targets",
		"claude",
		"--yes",
		"--install-clis",
	]);
	assert.equal(run.code, 1, run.out);
	assert.match(run.out, said("fx-tool"));
	assert.ok(!commands(broken).some((c) => c.argv[0] === "bun"));
	assert.ok(broken.exists(skill("shaping-specs")));

	const stale = cliBox();
	stale.setVersion("whisper", "0.22.0");
	stale.whisper.release("0.23.0");
	stale.setVersion("whisper", "0.22.0");
	const third = await stale.run([...BUNDLE, "--yes", "--install-clis"]);
	assert.equal(third.code, 1, third.out);
	assert.match(third.out, /fx-bundle: .*0\.23\.0.*0\.24\.0/);
	assert.ok(!stale.exists(skill("ai-whisper-sdd")));
});

test("two parts that share a CLI get one question and one install", async () => {
	const shared = () => {
		const s = cliBox({ clis: without("shakespii") });
		s.editPart("fx-plain", (part) => {
			part.cli = {
				command: "shakespii",
				package: "shakespii",
				version: ["shakespii", "--version"],
				install: ADD_SHAKESPII,
				uninstall: ["bun", "remove", "-g", "shakespii"],
			};
		});
		return s;
	};
	const flags = ["--parts", "fx-plain,fx-tool", "--targets", "claude"];
	const s = shared();
	const r = await s.run(flags, { "cli:-:shakespii": "yes" });
	assert.equal(r.code, 0, r.out);
	assert.equal(questions(r).length, 1);
	assert.equal(installs(s).length, 1);
	assert.ok(s.exists(skill("shaping-specs")));
	assert.ok(s.exists(skill("authoring-skills")));

	const no = shared();
	const run = await no.run(flags, { "cli:-:shakespii": "no" });
	assert.equal(questions(run).length, 1);
	assert.match(run.out, /fx-plain: .*shakespii/);
	assert.match(run.out, /fx-tool: .*shakespii/);
	assert.ok(!no.exists(skill("shaping-specs")));

	const broken = shared();
	broken.failInstalls("registry is down");
	const failed = await broken.run([...flags, "--yes", "--install-clis"]);
	assert.equal(failed.code, 1, failed.out);
	assert.match(failed.out, said("fx-plain"));
	assert.match(failed.out, said("fx-tool"));
	assert.equal(installs(broken).length, 1);
});

test("a declined CLI skips the part's hooks, MCP entries, rules and dependants", async () => {
	const s = cliBox({ clis: without("ai-cortex") });
	s.editPart("fx-plain", (part) => (part.rendersRules = true));
	s.editPart("fx-memory", (part) => (part.rules = [RULE]));
	s.editPart("fx-tool", (part) => (part.requires = ["fx-memory"]));
	const r = await s.run(["--targets", "claude,codex"], {
		"cli:-:ai-cortex": "no",
	});
	assert.equal(r.code, 0, r.out);
	assert.ok(!s.exists(SETTINGS));
	assert.ok(!s.exists(".claude.json"));
	assert.ok(!s.exists(".codex/config.toml"));
	assert.doesNotMatch(s.read(".claude/CLAUDE.md"), /Say fx/);
	assert.match(r.out, /fx-tool: requires fx-memory, which is skipped/);
	assert.ok(!s.exists(skill("authoring-skills")));
	assert.deepEqual(installs(s), []);
});

// A `whisper` that is a shell script, as version managers leave one, so that npm is asked where
// its package is.
function behindShim(s) {
	mkdirSync(join(s.root, "s"));
	renameSync(join(s.bin, "whisper"), join(s.root, "s", "whisper"));
	writeFileSync(
		join(s.bin, "whisper"),
		'#!/bin/sh\nexec "${0%/*}/../s/whisper" "$@"\n',
		{ mode: 0o755 },
	);
	return s;
}

const asked = (s, ...args) =>
	s.calls("npm").filter((c) => c.args.join(" ") === args.join(" ")).length;

test("asking npm where things are writes nothing at home", async () => {
	// Also with a cache of the user's own named in the environment.
	for (const named of [false, true]) {
		const s = behindShim(cliBox());
		if (named) s.env.NPM_CONFIG_CACHE = s.path(".my-npm");
		const before = s.snapshot();
		const dry = await s.run([...BUNDLE, "--dry-run", "--yes"]);
		assert.equal(dry.code, 0, dry.out);
		assert.deepEqual(s.snapshot(), before);
		assert.equal(asked(s, "root", "-g"), 1);

		const first = await s.run([...BUNDLE, "--yes"]);
		assert.equal(first.code, 0, first.out);
		const installed = s.snapshot();
		const again = await s.run([...BUNDLE, "--yes"]);
		assert.match(again.out, /Nothing to change\./);
		assert.deepEqual(s.snapshot(), installed);
		assert.equal(asked(s, "root", "-g"), 3);
		assert.ok(!s.exists(".npm"));
		assert.ok(!s.exists(".my-npm"));
	}
});

test("an install keeps the user's npm cache, and the look for it afterwards does not", async () => {
	const s = cliBox({ clis: without("whisper") });
	s.installLeavesNothing("whisper");
	const r = await s.run([...BUNDLE, "--yes", "--install-clis"]);
	assert.equal(r.code, 1, r.out);
	assert.equal(asked(s, "prefix", "-g"), 1);
	const logs = readdirSync(s.path(".npm", "_logs"));
	assert.equal(logs.length, 1);
	assert.match(s.read(`.npm/_logs/${logs[0]}`), /^install -g ai-whisper/);
});

test("nodeEntry follows links, falls back to npm root, then to the command", () => {
	const s = cliBox();
	const ctx = s.context();
	const shim = join(s.bin, "whisper");
	const put = (file, text) => {
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, text);
		return realpathSync(file);
	};
	const replace = (make) => {
		rmSync(shim, { force: true });
		make();
	};
	const asShell = () =>
		replace(() => {
			writeFileSync(shim, "#!/bin/sh\nexit 0\n");
			chmodSync(shim, 0o755);
		});
	const start = () => nodeEntry(ctx, "whisper", "ai-whisper");

	const script = put(join(s.root, "x", "cli.js"), "");
	chmodSync(script, 0o755);
	replace(() => symlinkSync(script, shim));
	assert.deepEqual(start(), [process.execPath, script]);

	// A script without an extension that says it is for node.
	const bare = put(join(s.root, "x", "bare"), "#!/usr/bin/env node\n");
	chmodSync(bare, 0o755);
	replace(() => symlinkSync(bare, shim));
	assert.deepEqual(start(), [process.execPath, bare]);

	asShell();
	const pkg = join(s.root, "g", "lib", "node_modules", "ai-whisper");
	const entry = put(join(pkg, "dist", "cli.js"), "");
	for (const bin of [{ whisper: "dist/cli.js" }, "./dist/cli.js"]) {
		put(join(pkg, "package.json"), JSON.stringify({ bin }));
		assert.deepEqual(start(), [process.execPath, entry]);
	}

	rmSync(pkg, { recursive: true });
	assert.deepEqual(start(), ["whisper"]);
});
