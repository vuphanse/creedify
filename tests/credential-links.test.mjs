// Files of the user's that are a second name of a credential file, as a link or as a hard link:
// each command says so, and neither reads nor writes them.
import assert from "node:assert/strict";
import { linkSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { dirname } from "node:path";
import { test } from "node:test";
import { items, STATE } from "./helpers/install.mjs";
import { runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { LOCAL, memorize, render } from "./helpers/scripts.mjs";

const AUTH = ".codex/auth.json";
const CLAUDE_FILE = ".claude.json";
const CLAUDE = ".claude/CLAUDE.md";
const CODEX = ".codex/AGENTS.md";
const OLD = ".ai-pref-nsync/preferences.local.json";
const MARK = "mark-credential";
// All that creedify could make use of, so that reading it would show.
const HELD = JSON.stringify({
	mcpServers: { fx: { command: MARK } },
	preferences: { hard: [{ id: "m", category: "testing", rule: MARK }] },
});
const NAMED = /~\/\.codex\/auth\.json.*creedify never reads or writes/;

const LINKS = { "a link": symlinkSync, "a hard link": linkSync };

function lead(s, rel, link, to = AUTH) {
	mkdirSync(dirname(s.path(rel)), { recursive: true });
	link(s.path(to), s.path(rel));
}

function linked(rel, link, options) {
	const s = sandbox(options);
	s.write(AUTH, HELD);
	lead(s, rel, link);
	return s;
}

function untouched(s, said) {
	assert.equal(s.read(AUTH), HELD);
	assert.ok(!said.includes(MARK), said);
	assert.match(said, NAMED);
}

for (const [kind, link] of Object.entries(LINKS)) {
	test(`~/.claude.json as ${kind} to a credential file stops its part`, async () => {
		const s = linked(CLAUDE_FILE, link);
		const run = await s.run([
			...["--parts", "fx-mcp,fx-skills"],
			...["--targets", "claude", "--yes"],
		]);
		assert.equal(run.code, 1, run.out);
		untouched(s, run.out);
		assert.deepEqual(s.calls("claude"), []);
		assert.deepEqual(items(s, "mcp"), []);
		assert.equal(items(s, "skill").length > 0, true);
	});

	test(`the user's rules as ${kind} to a credential file reach no block`, async () => {
		const s = linked(LOCAL, link);
		const run = await s.run(["--parts", "fx-rules", "--yes"]);
		assert.equal(run.code, 1, run.out);
		untouched(s, run.out);

		const rendered = await render(s);
		assert.equal(rendered.code, 1);
		untouched(s, rendered.stderr);
		const saved = await memorize(s, "memo");
		assert.equal(saved.code, 1);
		untouched(s, saved.stderr);
		for (const file of [CLAUDE, CODEX]) assert.ok(!s.exists(file), file);

		// Removing a part whose rules are in the block writes the block again.
		const later = sandbox();
		later.editPart("fx-skills", (part) => {
			part.rules = [{ id: "one", category: "testing", rule: "Do one." }];
		});
		await runOk(later, ["--parts", "fx-rules,fx-skills", "--yes"]);
		later.write(AUTH, HELD);
		lead(later, LOCAL, link);
		const removed = await later.run(["remove", "fx-skills", "--yes"]);
		assert.equal(removed.code, 1, removed.out);
		untouched(later, removed.out);
		assert.match(later.read(CLAUDE), /Do one\./);
	});

	test(`the render script leaves an instruction file that is ${kind} to a credential file`, async () => {
		for (const file of [CLAUDE, ".codex/instructions.md"]) {
			const s = linked(file, link);
			const run = await render(s);
			assert.equal(run.code, 1, run.stdout);
			untouched(s, run.stderr);
			assert.match(s.read(CODEX), /PERSONAL-PREFERENCES/);
		}
	});

	test(`the older preferences as ${kind} to a credential file are not imported`, async () => {
		const RUN = ["--parts", "fx-rules", "--targets", "claude"];
		const s = linked(OLD, link);
		const run = await runOk(s, RUN);
		assert.deepEqual(
			run.asked.filter((entry) => entry.type === "import"),
			[],
		);
		untouched(s, run.out);
		assert.ok(!s.exists(LOCAL));

		const swapped = sandbox();
		swapped.write(AUTH, HELD);
		swapped.write(OLD, '{"preferences":{}}');
		const late = await swapped.run(RUN, {
			import: "ours",
			confirm() {
				rmSync(swapped.path(OLD));
				lead(swapped, OLD, link);
				return true;
			},
		});
		assert.equal(late.code, 1, late.out);
		untouched(swapped, late.out);
		assert.ok(!swapped.exists(LOCAL));
	});

	test(`a record that is ${kind} to a credential file is not read`, async () => {
		const s = linked(STATE, link);
		for (const argv of [["--yes"], ["remove", "--yes"]]) {
			const run = await s.run(argv);
			assert.equal(run.code, 1, run.out);
			untouched(s, run.out);
		}
	});
}

test("~/.claude.json may be a link to an ordinary file", async () => {
	for (const to of ["dotfiles/claude.json", "dotfiles/.claude.json"]) {
		const s = sandbox();
		const entry = { command: "fx", args: ["mcp"] };
		s.write(to, JSON.stringify({ mcpServers: { fx: entry } }));
		lead(s, CLAUDE_FILE, symlinkSync, to);
		const run = await runOk(s, [
			...["--parts", "fx-mcp"],
			...["--targets", "claude", "--yes"],
		]);
		assert.match(run.out, /MCP server fx: already there, only recorded/);
		assert.equal(items(s, "mcp").length, 1);
	}
});

test("~/.claude.json may not be a link to a file with a telling name", async () => {
	const s = sandbox();
	s.write("elsewhere/my-token.json", HELD);
	lead(s, CLAUDE_FILE, symlinkSync, "elsewhere/my-token.json");
	const run = await s.run(["--parts", "fx-mcp", "--yes"]);
	assert.equal(run.code, 1, run.out);
	assert.match(run.out, /leads to ~\/elsewhere\/my-token\.json/);
	assert.ok(!run.out.includes(MARK), run.out);
});

test("no file but ~/.claude.json itself gets past by that name", async () => {
	const s = sandbox();
	s.write(CLAUDE_FILE, HELD);
	lead(s, LOCAL, symlinkSync, CLAUDE_FILE);
	const run = await s.run(["--parts", "fx-rules", "--yes"]);
	assert.equal(run.code, 1, run.out);
	assert.match(run.out, /leads to ~\/\.claude\.json/);
	assert.ok(!s.exists(CLAUDE));
	assert.equal(s.read(CLAUDE_FILE), HELD);
});

test("a selected profile is one of creedify's, not a path", async () => {
	const s = sandbox();
	s.write("other.json", HELD);
	const selectedProfile = `../../../../../../../../../..${s.path("other")}`;
	s.write(LOCAL, JSON.stringify({ selectedProfile }));
	const run = await render(s);
	assert.equal(run.code, 1);
	assert.match(run.stderr, /Unknown selectedProfile/);
	assert.ok(!s.exists(CLAUDE));
});
