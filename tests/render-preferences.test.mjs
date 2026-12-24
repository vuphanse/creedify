import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { BEGIN, END, writeBlock } from "../src/preferences/block.mjs";
import { loadLayers, renderBody } from "../src/preferences/layers.mjs";
import { repoRoot, scriptPath } from "./helpers/test-paths.mjs";

const renderScript = scriptPath("render-preferences.mjs");
const CODEX = ".codex/AGENTS.md";
const CLAUDE = ".claude/CLAUDE.md";
const ANTIGRAVITY = ".gemini/AGENTS.md";
const LEGACY = ".codex/instructions.md";

function setup(dirs = [".codex", ".claude"]) {
	const home = mkdtempSync(join(tmpdir(), "r-"));
	for (const dir of dirs) mkdirSync(join(home, dir), { recursive: true });
	const read = (file) => readFileSync(join(home, file), "utf8");
	const write = (file, content) => {
		mkdirSync(dirname(join(home, file)), { recursive: true });
		writeFileSync(join(home, file), content);
	};
	const writeLocal = (hard, selectedProfile = "personal") =>
		write(
			".creedify/preferences.local.json",
			JSON.stringify({ selectedProfile, preferences: { hard } }),
		);
	return { home, read, write, writeLocal };
}

function rule(id, category, text) {
	return {
		id,
		category,
		scope: "global",
		rule: text,
		source: "local-machine",
		createdAt: "2026-12-16T00:00:00.000Z",
	};
}

function render(home, extraArgs = []) {
	return execFileSync(
		process.execPath,
		[renderScript, "--home", home, ...extraArgs],
		{ stdio: "pipe", encoding: "utf8" },
	);
}

function tryRender(home) {
	return spawnSync(process.execPath, [renderScript, "--home", home], {
		encoding: "utf8",
	});
}

function profileRules(name) {
	const file = join(repoRoot, "preferences", "profiles", `${name}.json`);
	return JSON.parse(readFileSync(file, "utf8")).preferences.hard;
}

test("renderer writes both assistant instruction files with the contradiction policy", () => {
	const { home, read } = setup();
	render(home);

	for (const content of [read(CODEX), read(CLAUDE)]) {
		assert.match(content, /my preferences come first/);
		assert.match(content, /covers a different category, follow both/);
		assert.match(
			content,
			/ask me which applies unless a saved resolution exists/,
		);
		assert.match(content, /save it automatically and tell me/);
		assert.doesNotMatch(content, /ask whether to save it/);
	}
});

test("renderer includes all migrated hard rules", () => {
	const { home, read } = setup();
	render(home);

	const expectedFragments = [
		"describe the approach and the execution mode",
		"ask clarifying questions or for guidance instead of guessing",
		"list the edge cases",
		"more than 3 files",
		"write a test that reproduces it",
		"record the correction as a durable rule",
		"hand it back and stop",
		"test-driven development",
		"one root per test run",
		"read the repo's CI workflow files",
		"load the running page or app as the affected user",
		"explain a non-obvious why",
		"push a release tag",
		"Never include Co-Authored-By trailers",
		"use a compact handoff format",
	];

	for (const content of [read(CODEX), read(CLAUDE)]) {
		for (const fragment of expectedFragments) {
			assert.ok(
				content.includes(fragment),
				`Missing rule fragment: "${fragment}"`,
			);
		}
	}
});

test("renderer preserves content outside sentinel markers", () => {
	const { home, read, write } = setup();
	const existing = "# My Custom Header\n\nSome important notes here.\n\n\n\n";
	write(CODEX, existing);
	write(CLAUDE, existing);

	render(home);

	for (const content of [read(CODEX), read(CLAUDE)]) {
		assert.ok(content.startsWith(`${existing}${BEGIN}\n`));
		assert.ok(content.endsWith(`\n${END}\n`));
	}
});

test("re-rendering replaces only the sentinel section", () => {
	const { home, read, write } = setup();
	const before = "# Before\n";
	const after = "\n# After\n\n\n";
	const old = `${before}${BEGIN}\nold content\n${END}${after}`;
	write(CODEX, old);
	write(CLAUDE, old);

	render(home);

	for (const content of [read(CODEX), read(CLAUDE)]) {
		assert.ok(content.startsWith(`${before}${BEGIN}\n`));
		assert.ok(content.endsWith(`\n${END}${after}`));
		assert.ok(!content.includes("old content"));
		assert.match(content, /my preferences come first/);
		assert.equal(content.split(BEGIN).length, 2);
	}
});

test("renderer merges base, selected profile, and local overlay", () => {
	const { home, read, writeLocal } = setup();
	writeLocal([rule("local-hard-rule", "workflow", "Local overlay rule.")]);

	render(home);

	assert.match(read(CODEX), /my preferences come first/);
	assert.match(read(CODEX), /Local overlay rule/);
});

test("renderer reads the local file it is given", () => {
	const { home, read, write } = setup();
	write(
		"elsewhere.json",
		JSON.stringify({
			preferences: { hard: [rule("x", "workflow", "From a named file.")] },
		}),
	);

	render(home, ["--local-file", join(home, "elsewhere.json")]);

	assert.match(read(CLAUDE), /From a named file\./);
});

test("renderer includes the local-docs default location rule from personal profile", () => {
	const { home, read } = setup();
	render(home);

	assert.ok(read(CODEX).includes("~/.creedify/local-docs/<project-name>/"));
	assert.ok(!read(CODEX).includes("ai-pref-nsync"));
});

test("renderer honours the minimal profile", () => {
	const { home, read, writeLocal } = setup();
	writeLocal([], "minimal");

	render(home);

	const [only, ...rest] = profileRules("minimal");
	assert.equal(rest.length, 0);
	assert.ok(read(CLAUDE).includes(`- ${only.rule}`));
	for (const { rule: text } of profileRules("personal")) {
		assert.ok(!read(CLAUDE).includes(text));
	}
});

test("rendered body stays under Antigravity's 24,000-byte limit", () => {
	const data = loadLayers({ home: "/nowhere", repoRoot });
	const { text } = writeBlock(null, renderBody(data));

	assert.ok(text.includes("### Conditional"));
	assert.ok(Buffer.byteLength(text) < 24_000);
});

test("layers apply in order: base, profile, part rules, local file", () => {
	const { home, writeLocal } = setup();
	writeLocal([rule("ask-when-unsure", "workflow", "Local wins.")]);
	const partRules = [
		rule("ask-when-unsure", "workflow", "Part loses to local."),
		rule("comments-explain-why", "code_style", "Part beats profile."),
		{
			...rule("part-when", "tooling", "Part conditional."),
			appliesWhen: ["x"],
		},
	];
	const localFile = join(home, ".creedify", "preferences.local.json");

	const { preferences } = loadLayers(
		{ home, repoRoot },
		{ localFile, partRules },
	);
	const text = (id) => preferences.hard.find((r) => r.id === id).rule;

	assert.equal(text("ask-when-unsure"), "Local wins.");
	assert.equal(text("comments-explain-why"), "Part beats profile.");
	assert.ok(preferences.conditional.some((r) => r.id === "part-when"));
	assert.ok(!preferences.hard.some((r) => r.id === "part-when"));
});

test("a named profile overrides the one the local file selects", () => {
	const { home, writeLocal } = setup();
	writeLocal([], "minimal");
	const localFile = join(home, ".creedify", "preferences.local.json");

	const data = loadLayers(
		{ home, repoRoot },
		{ localFile, profile: "personal" },
	);

	assert.ok(data.preferences.hard.some((r) => r.id === "ask-when-unsure"));
	assert.ok(!data.preferences.hard.some((r) => r.id === "do-not-hallucinate"));
});

test("renderer writes only for detected assistant homes", () => {
	const { home } = setup([".codex", ".gemini"]);

	render(home);

	assert.ok(existsSync(join(home, CODEX)));
	assert.ok(!existsSync(join(home, CLAUDE)));
	assert.ok(!existsSync(join(home, ANTIGRAVITY)));
});

test("renderer writes the Antigravity file when .gemini/config exists", () => {
	const { home, read } = setup([".gemini/config"]);

	assert.match(render(home), /antigravity/);
	assert.match(read(ANTIGRAVITY), /my preferences come first/);
});

test("renderer fails clearly when selectedProfile is missing", () => {
	const { home, writeLocal } = setup();
	writeLocal([], "missing-profile");

	assert.throws(() => render(home), /Unknown selectedProfile/);
});

test("renderer groups hard rules under category headings in first-seen order", () => {
	const { home, read, writeLocal } = setup();
	writeLocal([
		rule("zz-first", "zz_alpha_group", "First alpha rule."),
		rule("zz-second", "zz_beta_group", "Beta rule."),
		rule("zz-third", "zz_alpha_group", "Second alpha rule."),
	]);

	render(home);

	assert.match(
		read(CLAUDE),
		/### Zz alpha group\n- First alpha rule\.\n- Second alpha rule\.\n\n### Zz beta group\n- Beta rule\./,
	);
	assert.doesNotMatch(
		read(CLAUDE),
		/^\d+\. /m,
		"Rules should be bullets, not numbered",
	);
});

test("renderer leaves a file with broken markers, names it and renders the rest", () => {
	const { home, read, write } = setup([".codex", ".claude", ".gemini/config"]);
	const broken = `mine\n${BEGIN}\nno end\n`;
	write(CLAUDE, broken);

	const result = tryRender(home);

	assert.equal(result.status, 1);
	assert.ok(result.stderr.includes(join(home, CLAUDE)));
	assert.equal(read(CLAUDE), broken);
	for (const file of [CODEX, ANTIGRAVITY]) assert.ok(read(file).includes(END));
});

test("renderer leaves a file that is not UTF-8 as it is", () => {
	const { home, write } = setup();
	const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
	write(CLAUDE, latin1);

	const result = tryRender(home);

	assert.equal(result.status, 1);
	assert.ok(result.stderr.includes(join(home, CLAUDE)));
	assert.deepEqual(readFileSync(join(home, CLAUDE)), latin1);
});

test("renderer removes the legacy block from .codex/instructions.md and deletes the file if nothing else is left", () => {
	const { home, read, write } = setup();
	write(LEGACY, `${BEGIN}\nold\n${END}\n`);

	render(home);

	assert.ok(!existsSync(join(home, LEGACY)));
	assert.ok(read(CODEX).includes(BEGIN));
});

test("renderer keeps other content in a legacy .codex/instructions.md", () => {
	const { home, read, write } = setup();
	write(LEGACY, `# Keep me\n\n${BEGIN}\nold\n${END}\n`);

	render(home);

	assert.equal(read(LEGACY), "# Keep me\n");
});

test("renderer keeps the block where .codex/instructions.md leads to a live file", () => {
	const linkTo = (target) => (path) => symlinkSync(target, path);
	for (const [file, make, live] of [
		[LEGACY, linkTo("AGENTS.md"), CODEX],
		[CODEX, linkTo("instructions.md"), LEGACY],
		[LEGACY, linkTo("../.claude/CLAUDE.md"), CLAUDE],
	]) {
		const { home, read, write } = setup();
		write(live, "mine\n");
		make(join(home, file));
		// The second run finds the block that the first one wrote.
		for (const run of [1, 2]) {
			render(home);
			for (const name of [live, CODEX, LEGACY]) {
				assert.ok(read(name).includes(BEGIN), `${file}, ${name}, run ${run}`);
			}
		}
	}

	const { home, read, write } = setup();
	write(CODEX, "mine\n");
	linkSync(join(home, CODEX), join(home, LEGACY));
	render(home);
	assert.ok(read(CODEX).includes(BEGIN));
});

test("renderer leaves a legacy file with broken markers and names it", () => {
	const { home, read, write } = setup();
	write(LEGACY, `${END}\n`);

	const result = tryRender(home);

	assert.equal(result.status, 1);
	assert.ok(result.stderr.includes(join(home, LEGACY)));
	assert.equal(read(LEGACY), `${END}\n`);
	assert.ok(read(CODEX).includes(BEGIN));
});

test("renderer runs from any folder, through a link, into HOME", () => {
	const { home, read } = setup([".claude"]);
	const link = join(home, "repo");
	symlinkSync(repoRoot, link);

	execFileSync(
		process.execPath,
		[join(link, "scripts", "render-preferences.mjs")],
		{ cwd: home, env: { ...process.env, HOME: home }, stdio: "pipe" },
	);

	assert.match(read(CLAUDE), /my preferences come first/);
});
