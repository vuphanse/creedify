import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { BEGIN, END } from "../src/preferences/block.mjs";
import { runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { scriptPath } from "./helpers/test-paths.mjs";

const SCRIPT = scriptPath("memorize-preference.mjs");
const LOCAL = ".creedify/preferences.local.json";
const LOCK = ".creedify/lock";
const CLAUDE = ".claude/CLAUDE.md";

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
	assert.match(result.stderr, /^The preference is saved\./m);
	assert.ok(!result.stderr.includes("node:child_process"));
	assert.equal(json(join(home, LOCAL)).preferences.hard[0].id, "t2");
	assert.ok(!existsSync(join(home, LOCK)));
});

// Starts the script without waiting for it.
function start(home, args) {
	return new Promise((done) => {
		const given = [SCRIPT, "--home", home, ...args];
		execFile(process.execPath, given, (error, stdout, stderr) =>
			done({ status: error ? error.code : 0, stdout, stderr }),
		);
	});
}

async function installedBox() {
	const s = sandbox();
	await runOk(s, ["--parts", "fx-rules", "--targets", "claude", "--yes"]);
	return s;
}

test("memorize runs at the same time all keep their rule", async () => {
	// With a record, and where creedify was never installed.
	for (const s of [await installedBox(), sandbox({ targets: ["claude"] })]) {
		const ids = ["one", "two", "three", "four"];
		const runs = await Promise.all(
			ids.map((id) => start(s.home, hardRule(id, `Rule ${id}.`))),
		);
		for (const run of runs) assert.equal(run.status, 0, run.stderr);
		const saved = s.json(LOCAL).preferences.hard.map((rule) => rule.id);
		assert.deepEqual(saved.sort(), ids.toSorted());
		for (const id of ids) {
			assert.ok(s.read(CLAUDE).includes(`- Rule ${id}.\n`), id);
		}
		assert.ok(!s.exists(LOCK));
	}
});

test("memorize waits for a lock, and saves nothing while it stays held", async () => {
	const [freed, held] = [await installedBox(), await installedBox()];
	const holder = String(process.pid);
	for (const s of [freed, held]) s.write(LOCK, holder);
	const before = held.snapshot(["preferences.local.json", "CLAUDE.md"]);
	const from = Date.now();
	const waiting = [freed, held].map((s) =>
		start(s.home, hardRule("late", "Rule late.")),
	);
	await sleep(1500);
	rmSync(freed.path(LOCK));

	const done = await waiting[0];
	assert.equal(done.status, 0, done.stderr);
	assert.match(freed.read(LOCAL), /Rule late\./);
	assert.match(freed.read(CLAUDE), /Rule late\./);

	const refused = await waiting[1];
	assert.equal(refused.status, 1);
	assert.ok(Date.now() - from >= 4000);
	assert.match(refused.stderr, /^Nothing was saved, so run this again: /);
	assert.ok(refused.stderr.includes(`process ${holder}`), refused.stderr);
	assert.equal(refused.stdout, "");
	assert.deepEqual(
		held.snapshot(["preferences.local.json", "CLAUDE.md"]),
		before,
	);
	assert.equal(held.read(LOCK), holder);
});

test("memorize goes ahead beside an install that waits at a question", async () => {
	const s = await installedBox();
	let beside;
	const run = await s.run(["--parts", "fx-skills"], {
		confirm: async () => {
			beside = await start(s.home, hardRule("beside", "Rule beside."));
			return true;
		},
	});
	assert.equal(beside.status, 0, beside.stderr);
	assert.match(s.read(CLAUDE), /Rule beside\./);
	// The plan was made from the record before that.
	assert.equal(run.code, 1);
	assert.match(run.out, /state\.json changed since/);
});

test("memorize that saves nothing says so and lets go of the lock", async () => {
	const s = await installedBox();
	const add = () => start(s.home, hardRule("dup", "Rule dup."));
	assert.equal((await add()).status, 0);
	for (const [text, problem] of [
		[s.read(LOCAL), /already exists: dup/],
		["{", /preferences\.local\.json: is not valid JSON/],
	]) {
		s.write(LOCAL, text);
		const again = await add();
		assert.equal(again.status, 1);
		assert.match(again.stderr, /^Nothing was saved\. /);
		assert.match(again.stderr, problem);
		assert.equal(again.stdout, "");
		assert.equal(s.read(LOCAL), text);
		assert.ok(!s.exists(LOCK));
	}
});

// Each puts a marker of the block into it, through another part of the entry.
const MARKED = [
	hardRule("bad", `Close with ${END}`),
	hardRule("bad", `Open with ${BEGIN} first.`),
	flags({ kind: "conditional", id: END, category: "t", rule: "R." }),
	// The heading shows the underscores of a category as spaces.
	flags({
		kind: "hard",
		id: "bad",
		category: `x ${END.replaceAll(" ", "_")}`,
		rule: "R.",
	}),
	flags({
		kind: "repeatable-action",
		id: "bad",
		category: "t",
		scope: END,
		rule: "R.",
	}),
];

test("memorize refuses an entry that would put a block marker into the block", async () => {
	for (const args of MARKED) {
		const home = tempHome();
		const run = await start(home, args);
		assert.equal(run.status, 1, run.stdout);
		assert.match(run.stderr, /^Nothing was saved\. .*marker/);
		assert.equal(run.stdout, "");
		assert.ok(!existsSync(join(home, ".creedify")));

		const next = await start(home, hardRule("good", "Rule good."));
		assert.equal(next.status, 0, next.stderr);
		assert.match(readFileSync(join(home, CLAUDE), "utf8"), /Rule good\./);
	}
});

test("memorize refuses a block marker with --replace too, and can replace one", async () => {
	const s = await installedBox();
	const replace = (rule) =>
		start(s.home, [...hardRule("r", rule), "--replace"]);
	assert.equal((await replace("Old.")).status, 0);
	const before = s.contents();
	const refused = await replace(`New ${END}`);
	assert.equal(refused.status, 1, refused.stdout);
	assert.match(refused.stderr, /^Nothing was saved\. /);
	assert.deepEqual(s.contents(), before);

	// One that came into the file by hand.
	s.write(LOCAL, s.read(LOCAL).replace("Old.", `Old ${END}`));
	const mended = await replace("New.");
	assert.equal(mended.status, 0, mended.stderr);
	assert.match(s.read(CLAUDE), /- New\.\n/);
});

test("memorize writes through a link and leaves the file's mode as it is", async () => {
	const s = sandbox({ targets: ["claude"] });
	const text = `{"selectedProfile":"personal"}`;
	const file = s.write("dotfiles/preferences.json", text, 0o600);
	mkdirSync(s.path(".creedify"));
	symlinkSync(file, s.path(LOCAL));
	const run = await start(s.home, hardRule("linked", "Rule linked."));
	assert.equal(run.status, 0, run.stderr);
	assert.ok(lstatSync(s.path(LOCAL)).isSymbolicLink());
	assert.match(s.read("dotfiles/preferences.json"), /Rule linked\./);
	assert.equal(statSync(file).mode & 0o777, 0o600);
});
