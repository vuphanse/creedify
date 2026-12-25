// What `remove` does with the real parts, installed into a used home in which the user had
// values of their own.
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "smol-toml";
import { BEGIN, END, readBlock } from "../src/preferences/block.mjs";
import {
	CONFIG,
	corpusSkill,
	SETTINGS,
	STATE,
	under,
} from "./helpers/install.mjs";
import {
	INSTRUCTIONS,
	MCP_CONFIG,
	livedInHome,
	realSandbox,
	SUPERPOWERS,
} from "./helpers/lived-in.mjs";
import {
	conflictingValues,
	editHook,
	editJson,
	editState,
	findHookBy,
	fixtureHome,
	fullHome,
	hookCommands,
	isCortex,
	runOk,
	state,
} from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

const JSON_FILES = [
	".claude/settings.json",
	".gemini/config/hooks.json",
	".gemini/config/mcp_config.json",
];
const TEXT_FILES = [
	".codex/config.toml",
	".claude/CLAUDE.md",
	".codex/AGENTS.md",
	".gemini/AGENTS.md",
];
const LOCAL = ".creedify/preferences.local.json";
const OWN_SKILL = ".codex/skills/shaping-specs/SKILL.md";

const remove = (s, argv = ["--yes"], answers) =>
	runOk(s, ["remove", ...argv], answers);

const backups = (s) => Object.keys(s.filesUnder(".creedify/backups"));

test("remove after a full install restores every settings file", async () => {
	const { s, before } = await fullHome();
	// Each was really changed.
	for (const f of [...JSON_FILES, ...TEXT_FILES]) {
		assert.notEqual(s.read(f), before[f], f);
	}
	assert.equal(s.read(OWN_SKILL), corpusSkill(s, "shaping-specs"));
	const installed = Object.fromEntries(
		[...JSON_FILES, ...TEXT_FILES, OWN_SKILL].map((f) => [f, s.read(f)]),
	);
	const earlier = backups(s);

	const r = await s.run(["remove"], { confirm: true });
	assert.equal(r.code, 0, r.out);
	// Every file it changed and every skill it took away is in a backup of its own.
	const added = backups(s).filter((path) => !earlier.includes(path));
	for (const [file, text] of Object.entries(installed)) {
		const copy = added.find((path) => path.endsWith(`Z/${file}`));
		assert.equal(copy && s.read(copy), text, file);
	}
	assert.ok(!added.some((path) => path.endsWith(".claude.json")));
	for (const f of JSON_FILES) {
		assert.deepEqual(s.json(f), JSON.parse(before[f]), f);
	}
	for (const f of TEXT_FILES) assert.equal(s.read(f), before[f], f);
	assert.deepEqual(
		s.json(".claude.json").mcpServers,
		JSON.parse(before[".claude.json"]).mcpServers,
	);
	assert.deepEqual(s.skillFolders(), before.skillFolders);
	assert.deepEqual(s.filesUnder(".creedify/local-docs"), before.localDocs);
	assert.equal(s.read(LOCAL), before[LOCAL]);
	for (const gone of [STATE, ".creedify/cache", ".creedify/lock"]) {
		assert.ok(!s.exists(gone), gone);
	}
	assert.throws(() => s.read(".creedify/repo"), { code: "ENOENT" });
	assert.ok(s.exists(".creedify/backups"));
	// The last line says where the files are as they were before this run.
	assert.match(r.out.split("\n").at(-1), /~\/\.creedify\/backups\/\S+/);
});

const UNTERMINATED = {
	"a key of the user's": 'model = "o3"',
	"an MCP server of the user's": '[mcp_servers.own]\ncommand = "own-server"',
};
for (const [what, config] of Object.entries(UNTERMINATED)) {
	test(`remove gives back a config.toml that ends in ${what} without a newline`, async () => {
		const s = realSandbox();
		s.write(CONFIG, config);
		await runOk(s, ["--yes"]);
		const r = await remove(s);
		assert.doesNotMatch(r.out, /changed after the preview/);
		assert.equal(s.read(CONFIG), config);
		assert.ok(!s.exists(STATE));
	});
}

test("remove previews and asks, and --dry-run and no change nothing", async () => {
	const { s } = await fullHome();
	const before = s.snapshot();

	const dry = await remove(s, ["--dry-run"]);
	assert.deepEqual(dry.asked, []);
	assert.deepEqual(s.snapshot(), before);

	const no = await s.run(["remove"], { confirm: false });
	assert.equal(no.code, 0, no.out);
	assert.deepEqual(
		no.asked.map((entry) => entry.type),
		["confirm"],
	);
	assert.match(no.out, /Nothing was changed/);
	assert.deepEqual(s.snapshot(), before);
	// The whole preview is on the screen when the question is asked.
	const [{ shown }] = no.asked;
	assert.equal(shown, dry.out);
	for (const line of [
		/General skills \(general-skills\)/,
		/shaping-specs: put back your folder/,
		/anti-slop-comments: delete the skill/,
		/effortLevel: "xhigh" → "low"/,
		/remove the rules block/,
		/put back your MCP server ai-cortex/,
		/~\/\.creedify\/state\.json/,
	]) {
		assert.match(shown, line);
	}
	assert.doesNotMatch(dry.out, /old-cortex|mark-/);
	assert.deepEqual(
		s.calls().filter((call) => call.args[0] !== "--version"),
		[],
	);

	s.isTTY = false;
	const piped = await s.run(["remove"]);
	assert.equal(piped.code, 2);
	assert.match(piped.out, /--yes/);
	assert.deepEqual(s.snapshot(), before);
});

const itemsOfPart = (s, id) => state(s).items.filter((i) => i.part === id);

test("remove of one part leaves the others", async () => {
	const { s, before } = await fullHome();
	const installedSettings = s.json(SETTINGS);
	const installedItems = state(s).items;
	const skills = s.skillFolders();
	const config = parse(s.read(CONFIG));

	await remove(s, ["ai-cortex", "--yes"]);

	// Only its items are gone from the record, and no other one changed but for the
	// block, which no longer holds its rule.
	const unblocked = (items) =>
		items.map((item) =>
			item.kind === "block" ? { ...item, value: "" } : item,
		);
	assert.deepEqual(
		unblocked(state(s).items),
		unblocked(installedItems.filter((item) => item.part !== "ai-cortex")),
	);
	assert.equal(state(s).parts["ai-cortex"], undefined);
	assert.deepEqual(s.skillFolders(), skills);
	const settings = s.json(SETTINGS);
	assert.equal(settings.autoMemoryEnabled, true);
	assert.deepEqual(hookCommands(s).filter(isCortex), []);
	// The containers that both parts use stay, with the other part's entries.
	assert.deepEqual(settings.env, installedSettings.env);
	assert.deepEqual(settings.permissions, installedSettings.permissions);
	assert.equal(settings.effortLevel, "xhigh");
	assert.deepEqual(parse(s.read(CONFIG)).features, config.features);
	assert.deepEqual(s.json(MCP_CONFIG), JSON.parse(before[MCP_CONFIG]));
	// The rule it gave the block goes, and the block stays.
	for (const file of Object.values(INSTRUCTIONS)) {
		const { body } = readBlock(s.read(file));
		assert.doesNotMatch(body, /use ai-cortex for codebase search/);
		assert.match(body, /Co-Authored-By/);
	}
	for (const kept of [STATE, ".creedify/repo", ".creedify/cache"]) {
		assert.ok(s.exists(kept), kept);
	}

	// What is left is still removed in full.
	await remove(s);
	for (const f of JSON_FILES) {
		assert.deepEqual(s.json(f), JSON.parse(before[f]), f);
	}
	for (const f of TEXT_FILES) assert.equal(s.read(f), before[f], f);
	assert.deepEqual(s.skillFolders(), before.skillFolders);
	assert.ok(!s.exists(STATE));
});

test("a part that fails is reported as it stands, with the command for it alone", async () => {
	const { s } = await fullHome();
	const block = s.read(INSTRUCTIONS.claude);
	// Claude Code refuses to take the earlier entry back inside its own session.
	s.env.CLAUDECODE = "1";
	const r = await s.run(["remove", "ai-cortex", "--yes"]);
	assert.equal(r.code, 1, r.out);
	const report = r.out.slice(r.out.indexOf("\nDone:"));

	// Nothing was written to the block, so nothing is said to have been.
	assert.equal(s.read(INSTRUCTIONS.claude), block);
	assert.doesNotMatch(r.out, /: updated: .*rules block/);

	const failed = itemsOfPart(s, "ai-cortex").filter(
		(item) => item.status === "removing",
	);
	assert.equal(failed.length, 1);
	const unattempted = report
		.split("\n")
		.filter((line) => line.includes("not attempted"));
	assert.equal(unattempted.length, itemsOfPart(s, "ai-cortex").length - 1);
	for (const named of [
		/ai-cortex memory surface-hook/,
		/autoMemoryEnabled/,
		/creedify-ai-cortex/,
	]) {
		assert.match(unattempted.join("\n"), named);
	}

	const commands = r.out.match(/\.\/install\.sh remove[^,\n]*?(?= in| again)/g);
	assert.ok(commands?.length, report);
	for (const command of commands) {
		assert.equal(command, "./install.sh remove ai-cortex");
	}

	// With no ids given, the command takes none.
	const { s: all } = await fullHome();
	all.env.CLAUDECODE = "1";
	const whole = await all.run(["remove", "--yes"]);
	assert.match(whole.out, /\.\/install\.sh remove in a plain terminal/);
});

test("remove keeps what the user changed since", async () => {
	const { s, before } = await fullHome();
	const skill = ".claude/skills/anti-slop-comments/SKILL.md";
	s.write(skill, "edited by hand\n");
	editJson(s, SETTINGS, (settings) => (settings.effortLevel = "medium"));
	editJson(s, MCP_CONFIG, (file) => (file.mcpServers["ai-cortex"].args = []));
	s.write(
		CONFIG,
		s.read(CONFIG).replace('personality = "pragmatic"', 'personality = "none"'),
	);
	const block = INSTRUCTIONS.claude;
	s.write(block, s.read(block).replace(END, `- my own line\n${END}`));
	const edited = s.read(block);

	const r = await remove(s);

	assert.equal(s.read(skill), "edited by hand\n");
	assert.equal(s.json(SETTINGS).effortLevel, "medium");
	assert.deepEqual(s.json(MCP_CONFIG).mcpServers["ai-cortex"], {
		command: "ai-cortex",
		args: [],
	});
	assert.equal(parse(s.read(CONFIG)).personality, "none");
	assert.equal(s.read(block), edited);
	const skipped = r.out.slice(r.out.indexOf("Skipped:"));
	for (const named of [
		/anti-slop-comments.*you edited it/,
		/settings\.json: effortLevel.*you changed it.*"low"/,
		/MCP server ai-cortex.*differs in: args/,
		/config\.toml: personality.*you changed it/,
		/CLAUDE\.md: the rules block.*you edited/,
	]) {
		assert.match(skipped, named);
	}
	// What was not changed is put back all the same.
	assert.equal(s.read(INSTRUCTIONS.codex), before[INSTRUCTIONS.codex]);
	assert.equal(s.json(SETTINGS).autoMemoryEnabled, true);
	// Kept items leave the record, so nothing is left to remove.
	assert.ok(!s.exists(STATE));
});

test("remove keeps a hook whose timeout the user changed", async () => {
	const { s } = await fullHome();
	editHook(s, "ai-cortex memory surface-hook", (h) => {
		h.timeout = 99;
	});
	const r = await s.run(["remove", "ai-cortex", "--yes"]);
	assert.equal(r.code, 0, r.out);
	// The other four are gone.
	assert.deepEqual(hookCommands(s).filter(isCortex), [
		"ai-cortex memory surface-hook",
	]);
	assert.equal(findHookBy(s, "ai-cortex memory surface-hook").timeout, 99);
	assert.match(r.out, /surface-hook.*timeout/);
	assert.deepEqual(
		itemsOfPart(s, "ai-cortex").map((item) => item.kind),
		[],
	);
});

const settingsHome = fixtureHome("fx-settings,fx-skills", {}, (s) => {
	s.write(
		".claude/skills/shaping-specs/SKILL.md",
		corpusSkill(s, "shaping-specs"),
	);
	s.write(SETTINGS, `{"effortLevel":"xhigh"}\n`);
});

test("remove leaves items that were already there", async () => {
	const { s } = await settingsHome();
	const adopted = ".claude/skills/shaping-specs/SKILL.md";
	const mine = s.read(adopted);
	const r = await remove(s);
	assert.equal(s.read(adopted), mine);
	assert.equal(s.json(SETTINGS).effortLevel, "xhigh");
	assert.match(r.out, /was there before creedify/);
	assert.ok(!s.exists(".claude/skills/diagnosing-bugs"));

	// Adopted and then updated: the user's earlier content is back.
	const later = (await settingsHome()).s;
	later.corpus.commit("shaping-specs", {
		"SKILL.md": "---\nname: shaping-specs\n---\nnewer\n",
	});
	later.editPart("fx-settings", (part) => (part.settings[0].value = "max"));
	await runOk(later, [
		"--parts",
		"fx-settings,fx-skills",
		"--targets",
		"claude,codex",
		"--yes",
	]);
	assert.notEqual(later.read(adopted), mine);
	await remove(later);
	assert.equal(later.read(adopted), mine);
	assert.equal(later.json(SETTINGS).effortLevel, "xhigh");
});

test("remove brings back a skill it replaced", async () => {
	const { s, before } = await fullHome();
	await remove(s, ["general-skills", "--yes"]);
	assert.equal(s.read(OWN_SKILL), before[OWN_SKILL]);

	const gone = (await fullHome()).s;
	const item = state(gone).items.find(
		(i) => i.location === ".codex/skills/shaping-specs",
	);
	rmSync(gone.path(item.prior.backup), { recursive: true });
	const r = await remove(gone, ["general-skills", "--yes"]);
	assert.ok(!gone.exists(".codex/skills/shaping-specs"));
	assert.match(r.out, /shaping-specs.*backup.*is gone/);
});

const RULES_FOR_CODEX = ["--parts", "fx-rules", "--targets", "codex", "--yes"];
const newRule = (s) =>
	s.editPart("fx-rules", (part) => {
		part.rules = [{ id: "fx", category: "testing", rule: "Another rule." }];
	});

test("every byte around a block from before creedify stays", async () => {
	const agents = ".codex/AGENTS.md";
	for (const [above, below] of [
		["top\n", "\r\ntail\n"],
		["top\n", "\ntail\n"],
		["top\r\n\r\n", "\r\n"],
		["", ""],
	]) {
		const s = sandbox();
		s.write(agents, `${above}${BEGIN}\nold\n${END}${below}`);
		await runOk(s, RULES_FOR_CODEX);
		assert.equal(readBlock(s.read(agents)).after, below);
		newRule(s);
		await runOk(s, RULES_FOR_CODEX);
		await remove(s);
		assert.equal(s.read(agents), above + below);
	}
});

test("what the user puts above the block keeps its line breaks", async () => {
	const agents = ".codex/AGENTS.md";
	const lines = ["x\r\n", "More\n", "A paragraph\n\n", "# notes\n\n", "\n"];
	for (const line of lines) {
		for (const between of [() => {}, newRule]) {
			const s = sandbox();
			s.write(agents, "# notes\n");
			await runOk(s, RULES_FOR_CODEX);
			s.write(agents, s.read(agents).replace(BEGIN, line + BEGIN));
			between(s);
			await runOk(s, RULES_FOR_CODEX);
			await remove(s);
			assert.equal(s.read(agents), `# notes\n\n${line}`);
		}
	}
});

test("the line breaks that creedify added go while the text above the block is as it was", async () => {
	const agents = ".codex/AGENTS.md";
	for (const text of ["# notes", "# notes\n", "# notes\r\n", "# notes\n\n"]) {
		const s = sandbox();
		s.write(agents, text);
		await runOk(s, RULES_FOR_CODEX);
		s.write(agents, `${s.read(agents)}below\n`);
		newRule(s);
		await runOk(s, RULES_FOR_CODEX);
		await remove(s);
		const above = text.endsWith("\n") ? text : `${text}\n`;
		assert.equal(s.read(agents), `${above}below\n`);
	}
});

test("a record that does not say what stood above the block costs no line break of the user's", async () => {
	const agents = ".codex/AGENTS.md";
	const s = sandbox();
	s.write(agents, "# notes\n");
	await runOk(s, RULES_FOR_CODEX);
	const block = (record) => record.items.find(({ kind }) => kind === "block");
	assert.ok(block(state(s)).above);
	editState(s, (record) => delete block(record).above);
	newRule(s);
	await runOk(s, RULES_FOR_CODEX);
	await remove(s);
	assert.equal(s.read(agents), "# notes\n\n");
});

test("a byte order mark that the user adds keeps a file that creedify made", async () => {
	const targets = ["claude", "codex", "antigravity"];
	for (const [part, target, file, left] of [
		["fx-rules", "codex", ".codex/AGENTS.md", ""],
		["fx-settings", "codex", CONFIG, ""],
		["fx-mcp", "codex", CONFIG, ""],
		["fx-settings", "claude", SETTINGS, "{}\n"],
		["fx-mcp", "antigravity", MCP_CONFIG, "{}\n"],
	]) {
		const s = sandbox({ targets });
		const install = ["--parts", part, "--targets", target, "--yes"];
		await runOk(s, install);
		s.write(file, `\uFEFF${s.read(file)}`);
		await remove(s);
		assert.equal(s.read(file), `\uFEFF${left}`, `${part} ${file}`);
		// It is the user's from then on.
		await runOk(s, install);
		await remove(s);
		assert.equal(s.read(file), `\uFEFF${left}`, `${part} ${file} again`);
	}
});

test("a created instruction file stays when it holds even whitespace of the user's", async () => {
	const agents = ".codex/AGENTS.md";
	for (const [above, below] of [
		["", ""],
		["  \n", ""],
		["\n", ""],
		["\t", ""],
		["", "\n"],
	]) {
		const s = sandbox();
		await runOk(s, RULES_FOR_CODEX);
		s.write(agents, `${above}${s.read(agents)}${below}`);
		// An update keeps what creedify knows of the line break that it added.
		newRule(s);
		await runOk(s, RULES_FOR_CODEX);
		await remove(s);
		const left = s.exists(agents) ? s.read(agents) : null;
		assert.equal(left, above + below || null);
	}
});

test("created files go, unless someone added to them", async () => {
	const made = [SETTINGS, CONFIG];
	const install = async () => {
		const s = sandbox();
		await runOk(s, [
			"--parts",
			"fx-settings",
			"--targets",
			"claude,codex",
			"--yes",
		]);
		for (const file of made) assert.ok(s.exists(file), file);
		return s;
	};
	const plain = await install();
	await remove(plain);
	for (const file of made) assert.ok(!plain.exists(file), file);

	const added = await install();
	editJson(added, SETTINGS, (settings) => (settings.mine = 1));
	writeFileSync(join(added.home, CONFIG), `${added.read(CONFIG)}# mine\n`);
	await remove(added);
	assert.deepEqual(added.json(SETTINGS), { mine: 1 });
	assert.equal(added.read(CONFIG), "# mine\n");

	// A file the user had stays, also when nothing is left in it.
	const had = sandbox();
	had.write(SETTINGS, "{}\n");
	had.write(".codex/AGENTS.md", "");
	await runOk(had, [
		"--parts",
		"fx-settings,fx-rules",
		"--targets",
		"claude,codex",
		"--yes",
	]);
	assert.ok(had.read(".codex/AGENTS.md").includes(BEGIN));
	await remove(had);
	assert.deepEqual(had.json(SETTINGS), {});
	assert.equal(had.read(".codex/AGENTS.md"), "");
	assert.ok(!had.exists(".claude/CLAUDE.md"));
});

test("superpowers files and settings survive a remove", async () => {
	const s = conflictingValues(livedInHome(realSandbox()));
	const theirs = () => {
		const snapshot = s.snapshot();
		return SUPERPOWERS.map((folder) => under(snapshot, folder));
	};
	const before = theirs();
	const settings = s.json(SETTINGS);
	const plugins = parse(s.read(CONFIG)).plugins;
	await runOk(s, ["--yes"]);
	const r = await remove(s);
	assert.deepEqual(theirs(), before);
	for (const field of ["enabledPlugins", "extraKnownMarketplaces"]) {
		assert.deepEqual(s.json(SETTINGS)[field], settings[field]);
	}
	assert.deepEqual(parse(s.read(CONFIG)).plugins, plugins);
	assert.doesNotMatch(r.out, /superpowers/i);
});

test("remove prints the uninstall command and runs none", async () => {
	const { s } = await fullHome();
	const one = await remove(s, ["ai-cortex", "--yes"]);
	assert.equal(one.out.match(/npm uninstall -g ai-cortex/g).length, 1);
	assert.match(one.out, /creedify does not run/);
	assert.doesNotMatch(one.out, /ai-whisper\n|bun remove/);

	const rest = await remove(s);
	for (const command of [
		"npm uninstall -g ai-whisper",
		"bun remove -g shakespii",
	]) {
		assert.equal(rest.out.split(command).length, 2, command);
	}
	assert.deepEqual(
		s.calls().filter((c) => c.cmd === "npm" || c.cmd === "bun"),
		[],
	);
});

test("remove of a required part stops and names its dependents", async () => {
	const s = sandbox();
	await runOk(s, ["--parts", "fx-requires", "--targets", "claude", "--yes"]);
	const before = s.snapshot();
	const r = await s.run(["remove", "fx-skills", "--yes"]);
	assert.equal(r.code, 2);
	assert.match(r.out, /fx-requires/);
	assert.deepEqual(s.snapshot(), before);
	// Named together with its dependants, it goes.
	await remove(s, ["fx-skills,fx-requires", "--yes"]);
	assert.ok(!s.exists(STATE));
});

test("remove works without the network, the clone's extra parts or the corpus address", async () => {
	const s = sandbox();
	const extra = join(s.root, "x");
	s.write(
		"../x/mine/part.json",
		JSON.stringify({
			id: "mine",
			label: "Mine",
			description: "An extra part",
			settings: [
				{
					target: "claude",
					file: "~/.claude/settings.json",
					path: ["theme"],
					value: "mine",
				},
			],
		}),
	);
	await runOk(s, [
		"--extra-parts",
		extra,
		"--parts",
		"mine,fx-skills",
		"--targets",
		"claude",
		"--yes",
	]);
	for (const folder of [extra, s.partsDir, s.corpus.dir]) {
		rmSync(folder, { recursive: true, force: true });
	}
	s.partsSource = join(s.root, "none");
	delete s.env.CREEDIFY_SKILLS_REPO;
	s.clearCalls();
	await remove(s);
	assert.deepEqual(s.calls(), []);
	assert.ok(!s.exists(STATE));
	assert.ok(!s.exists(SETTINGS));
	assert.ok(!s.exists(".claude/skills/shaping-specs"));
});

test("unknown part id, and nothing installed", async () => {
	const empty = sandbox();
	const before = empty.snapshot();
	const none = await empty.run(["remove"]);
	assert.equal(none.code, 0);
	assert.match(none.out, /Nothing is installed/);
	assert.deepEqual(none.asked, []);
	assert.deepEqual(empty.snapshot(), before);

	await runOk(empty, ["--parts", "fx-skills", "--targets", "claude", "--yes"]);
	const installedState = empty.snapshot();
	const unknown = await empty.run(["remove", "nope", "--yes"]);
	assert.equal(unknown.code, 2);
	assert.match(unknown.out, /no part "nope".*fx-skills/);
	assert.deepEqual(empty.snapshot(), installedState);

	// A part that creedify knows but has not installed is only named.
	const absent = await empty.run(["remove", "fx-settings", "--yes"]);
	assert.equal(absent.code, 0, absent.out);
	assert.match(absent.out, /fx-settings is not installed/);
	assert.deepEqual(empty.snapshot(), installedState);
});
