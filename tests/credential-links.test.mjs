// Files of the user's that are a second name of a credential file, as a link or as a hard link:
// each command says so, and neither reads nor writes them.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	cpSync,
	linkSync,
	mkdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { items, STATE } from "./helpers/install.mjs";
import { runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { LOCAL, memorize, render } from "./helpers/scripts.mjs";
import { repoFilePath } from "./helpers/test-paths.mjs";

const AUTH = ".codex/auth.json";
const CLAUDE_FILE = ".claude.json";
const CLAUDE = ".claude/CLAUDE.md";
const CODEX = ".codex/AGENTS.md";
const OLD = ".ai-pref-nsync/preferences.local.json";
const LOCK = ".creedify/lock";
const GUARD = ".creedify/lock.takeover";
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

// A copy of what a clone has to run, below the sandbox's home, and a way to start its commands.
function cloneAt(s, ...names) {
	const clone = s.path(...names);
	for (const name of ["install.sh", "src", "scripts", "parts", "preferences"]) {
		cpSync(repoFilePath(name), join(clone, name), { recursive: true });
	}
	const start = (file, ...argv) => {
		const program = file.endsWith(".mjs") ? "node" : "sh";
		const args = [join(clone, file), ...argv];
		const run = spawnSync(program, args, { env: s.env, encoding: "utf8" });
		return { ...run, out: `${run.stdout}${run.stderr}` };
	};
	return { clone, start };
}

// A part with a rule and a skill of its own, in `folder`.
function extraPart(s, folder) {
	const id = "mine";
	const definition = {
		...{ id, label: "Mine", description: "A part of my own" },
		skills: [{ from: "part", name: "my-skill" }],
		rules: [{ id: "mine", category: "testing", rule: "Do mine." }],
	};
	s.addPart(definition, folder);
	const skill = join(folder, id, "skills", "my-skill");
	mkdirSync(skill, { recursive: true });
	writeFileSync(join(skill, "SKILL.md"), "---\nname: my-skill\n---\n");
	return { id, folder, skill };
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

	test(`a lock that is ${kind} to a credential file is neither read nor deleted`, async () => {
		for (const file of [LOCK, GUARD]) {
			const s = linked(file, link);
			// The second is looked at only where a run has left the first behind.
			if (file === GUARD) s.write(LOCK, "");
			const before = s.contents();
			const run = await s.run(["--parts", "fx-skills", "--yes"]);
			assert.equal(run.code, 1, run.out);
			untouched(s, run.out);
			for (const start of [render, (s) => memorize(s, "memo")]) {
				const { code, stderr } = await start(s);
				assert.equal(code, 1, stderr);
				untouched(s, stderr);
			}
			assert.deepEqual(s.contents(), before);
			assert.ok(s.exists(file));
		}
	});

	test(`a definition that is ${kind} to a credential file stops the run`, async () => {
		const mine = linked("extra/mine/part.json", link);
		const cases = [[mine, ["--extra-parts", mine.path("extra")]]];
		for (const name of ["order.json", "fx-skills/part.json"]) {
			const s = sandbox();
			s.write(AUTH, HELD);
			s.editPart("fx-skills", () => {});
			rmSync(join(s.partsDir, name));
			link(s.path(AUTH), join(s.partsDir, name));
			cases.push([s, []]);
		}
		for (const [s, argv] of cases) {
			const before = s.snapshot();
			const run = await s.run([...argv, "--parts", "fx-skills", "--yes"]);
			assert.equal(run.code, 1, run.out);
			untouched(s, run.out);
			assert.deepEqual(s.snapshot(), before);
		}
	});

	test(`the clone's own rules as ${kind} to a credential file reach no block`, async () => {
		for (const name of ["base.json", "profiles/personal.json"]) {
			const s = sandbox();
			s.write(AUTH, HELD);
			const { clone, start } = cloneAt(s, "clone");
			rmSync(join(clone, "preferences", name));
			link(s.path(AUTH), join(clone, "preferences", name));
			const parts = ["--parts", "working-setup", "--targets", "claude"];
			for (const [file, ...argv] of [
				["install.sh", ...parts, "--yes"],
				["scripts/render-preferences.mjs"],
			]) {
				const run = start(file, ...argv);
				assert.equal(run.status, 1, run.out);
				untouched(s, run.out);
				assert.ok(!s.exists(CLAUDE));
			}
		}
	});
}

test("a skill of an extra part with a hard link to a credential file is not copied", async () => {
	const s = sandbox();
	s.write(AUTH, HELD);
	const { id, folder, skill } = extraPart(s, s.path("extra"));
	linkSync(s.path(AUTH), join(skill, "notes.txt"));
	const run = await s.run([
		...["--extra-parts", folder, "--parts", `fx-skills,${id}`],
		...["--targets", "claude", "--yes"],
	]);
	assert.equal(run.code, 1, run.out);
	untouched(s, run.out);
	assert.ok(!s.exists(".claude/skills/my-skill"));
	assert.equal(items(s, "skill").length > 0, true);
});

test("a clone and extra parts that stand in a folder called secrets work", async () => {
	const s = sandbox({ targets: ["claude"] });
	const { start } = cloneAt(s, "secrets", "clone");
	const { id, folder } = extraPart(s, s.path("secrets", "extra"));
	// The folder given may be a link to such a place too.
	symlinkSync(folder, s.path("parts"));
	for (const given of [folder, s.path("parts")]) {
		const run = start(
			"install.sh",
			...["--extra-parts", given],
			...["--parts", `working-setup,${id}`, "--yes"],
		);
		assert.equal(run.status, 0, run.out);
		assert.ok(s.exists(".claude/skills/my-skill/SKILL.md"));
		assert.match(s.read(CLAUDE), /Do mine\./);
	}
	const rendered = start("scripts/render-preferences.mjs");
	assert.equal(rendered.status, 0, rendered.out);
	s.assertClean();
});

test("a definition may be a link, unless that leads to a place for credentials", async () => {
	const s = sandbox();
	const { id, folder } = extraPart(s, s.path("secrets", "extra"));
	const file = join(folder, id, "part.json");
	const text = readFileSync(file, "utf8");
	for (const [to, allowed] of [
		["secrets/extra/shared/mine.json", true],
		["elsewhere/mine.json", true],
		["secrets/mine.json", false],
		["elsewhere/my-token.json", false],
		["secrets/extra/shared/my-token.json", false],
	]) {
		s.write(to, text);
		rmSync(file);
		symlinkSync(s.path(to), file);
		const run = await s.run(["--extra-parts", folder, "--dry-run", "--yes"]);
		assert.equal(run.code, allowed ? 0 : 1, `${to}: ${run.out}`);
		assert.equal(run.out.includes(`leads to ~/${to}, a file that`), !allowed);
	}
});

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
