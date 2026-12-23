import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { BEGIN } from "../src/preferences/block.mjs";
import { scriptPath } from "./helpers/test-paths.mjs";

const SCRIPT = scriptPath("memorize-preference.mjs");
const LOCAL = ".creedify/preferences.local.json";

// The script re-renders instruction files into $HOME after saving; child processes inherit this, so no test reaches the real home.
process.env.HOME = mkdtempSync(join(tmpdir(), "m-home-"));

function tempHome(dirs = [".claude"]) {
	const home = mkdtempSync(join(tmpdir(), "m-"));
	for (const dir of dirs) mkdirSync(join(home, dir), { recursive: true });
	return home;
}

function makePrefsFile() {
	const file = join(tempHome([]), "preferences.local.json");
	writeFileSync(
		file,
		JSON.stringify({
			selectedProfile: "personal",
			preferences: {
				hard: [],
				conditional: [],
				repeatableActions: [],
				conflictResolutions: [],
			},
		}),
	);
	return file;
}

const json = (file) => JSON.parse(readFileSync(file, "utf8"));

function flags(values) {
	return Object.entries(values).flatMap(([name, value]) => [
		`--${name}`,
		value,
	]);
}

function memorize(args) {
	return execFileSync(process.execPath, [SCRIPT, ...args], { stdio: "pipe" });
}

const hardRule = (id, rule) => flags({ kind: "hard", id, category: "t", rule });

test("memorize-preference appends a new conditional preference without duplicating ids", () => {
	const file = makePrefsFile();

	memorize(
		flags({
			file,
			kind: "conditional",
			id: "extract-repeated-review-code",
			category: "code_review",
			scope: "global",
			"applies-when": "manual_review_of_agent_generated_code",
			rule: "Repeated code should be broken out to a common helper when it improves readability.",
		}),
	);

	const saved = json(file);
	assert.equal(saved.selectedProfile, "personal");
	assert.equal(saved.preferences.conditional.length, 1);
	assert.equal(
		saved.preferences.conditional[0].id,
		"extract-repeated-review-code",
	);
});

test("memorize-preference rejects duplicate ids", () => {
	const file = makePrefsFile();
	const add = (rule) =>
		memorize([
			...flags({ file, kind: "conditional", id: "dup-test" }),
			...flags({ category: "test", "applies-when": "always", rule }),
		]);
	add("First rule.");

	assert.throws(() => add("Duplicate rule."), /already exists/i);
	assert.equal(json(file).preferences.conditional[0].rule, "First rule.");
});

test("memorize-preference replaces an entry with --replace", () => {
	const file = makePrefsFile();
	memorize(["--file", file, ...hardRule("r", "Old.")]);
	memorize(["--file", file, ...hardRule("r", "New."), "--replace"]);

	assert.deepEqual(
		json(file).preferences.hard.map((r) => r.rule),
		["New."],
	);
});

test("memorize-preference appends a repeatable-action", () => {
	const file = makePrefsFile();

	memorize(
		flags({
			file,
			kind: "repeatable-action",
			id: "default-typecheck",
			category: "verification",
			scope: "repo:example",
			"applies-when": "typescript_edit",
			rule: "Prefer the project's own typecheck command.",
		}),
	);

	const saved = json(file);
	assert.equal(saved.preferences.repeatableActions.length, 1);
	assert.equal(saved.preferences.repeatableActions[0].id, "default-typecheck");
});

test("memorize-preference appends a conflict-resolution", () => {
	const file = makePrefsFile();

	memorize(
		flags({
			file,
			kind: "conflict-resolution",
			id: "cr-test",
			category: "code_review",
			"applies-when": "review_code",
			"when-personal-rule": "extract-helpers",
			"when-external-rule": "keep-inline",
			"chosen-side": "project",
			rationale: "Subsystem prefers inline.",
		}),
	);

	const [saved] = json(file).preferences.conflictResolutions;
	assert.equal(saved.chosenSide, "project");
	assert.equal(saved.rationale, "Subsystem prefers inline.");
});

test("memorize-preference re-renders only into the --home it is given", () => {
	const file = makePrefsFile();
	const target = tempHome();
	const envHomeClaudeMd = join(process.env.HOME, ".claude", "CLAUDE.md");
	mkdirSync(join(process.env.HOME, ".claude"), { recursive: true });
	writeFileSync(envHomeClaudeMd, "untouched\n");

	memorize([
		...flags({ file, home: target }),
		...hardRule("home-target-test", "Rendered into the given home."),
	]);

	assert.match(
		readFileSync(join(target, ".claude", "CLAUDE.md"), "utf8"),
		/Rendered into the given home\./,
	);
	assert.equal(readFileSync(envHomeClaudeMd, "utf8"), "untouched\n");
});

test("memorize saves to ~/.creedify and re-renders", () => {
	const home = tempHome();

	execFileSync(
		process.execPath,
		[SCRIPT, ...hardRule("t1", "Remember this rule.")],
		{ cwd: home, env: { ...process.env, HOME: home }, stdio: "pipe" },
	);

	assert.ok(
		json(join(home, LOCAL)).preferences.hard.some((r) => r.id === "t1"),
	);
	assert.match(
		readFileSync(join(home, ".claude", "CLAUDE.md"), "utf8"),
		/Remember this rule\./,
	);
	assert.equal(statSync(join(home, ".creedify")).mode & 0o777, 0o700);
});

test("memorize creates nothing for an unknown kind", () => {
	const home = tempHome();

	assert.throws(
		() => memorize(["--home", home, "--kind", "nope"]),
		/Invalid --kind/,
	);
	assert.ok(!existsSync(join(home, ".creedify")));
});

test("memorize names a missing or empty required flag and creates nothing", () => {
	const complete = { kind: "hard", id: "a1", category: "t", rule: "R." };

	for (const flag of ["id", "category", "rule"]) {
		const absent = { ...complete };
		delete absent[flag];
		for (const given of [absent, { ...complete, [flag]: "" }]) {
			const home = tempHome();

			const result = spawnSync(
				process.execPath,
				[SCRIPT, "--home", home, ...flags(given)],
				{ encoding: "utf8" },
			);

			assert.equal(result.status, 1, `--${flag}`);
			assert.equal(result.stderr.trim(), `Missing --${flag}`);
			assert.ok(!existsSync(join(home, ".creedify")));
			assert.ok(!existsSync(join(home, ".claude", "CLAUDE.md")));
		}
	}
});

test("memorize keeps the rule and exits non-zero when a file cannot be rendered", () => {
	const home = tempHome();
	const claudeMd = join(home, ".claude", "CLAUDE.md");
	writeFileSync(claudeMd, `${BEGIN}\n`);

	const result = spawnSync(
		process.execPath,
		[SCRIPT, "--home", home, ...hardRule("t2", "Kept.")],
		{ encoding: "utf8" },
	);

	assert.equal(result.status, 1);
	assert.ok(result.stderr.includes(claudeMd));
	assert.ok(!result.stderr.includes("node:child_process"));
	assert.equal(json(join(home, LOCAL)).preferences.hard[0].id, "t2");
});
