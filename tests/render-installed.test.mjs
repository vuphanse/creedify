// The render script on a home that creedify set up, and both scripts while creedify is removed.
import assert from "node:assert/strict";
import { rmSync, symlinkSync, watch } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { applyPlan } from "../src/apply.mjs";
import { BEGIN, END } from "../src/preferences/block.mjs";
import { openRecord, withLock } from "../src/record.mjs";
import { planRemoval } from "../src/remove.mjs";
import { STATE } from "./helpers/install.mjs";
import { runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { LOCAL, memorize, render } from "./helpers/scripts.mjs";

const CLAUDE = ".claude/CLAUDE.md";
const CODEX = ".codex/AGENTS.md";
const LEGACY = ".codex/instructions.md";
const LOCK = ".creedify/lock";

const localRules = (id, more) =>
	JSON.stringify({
		...more,
		preferences: { hard: [{ id, category: "testing", rule: `Rule ${id}.` }] },
	});

// The block for Claude Code alone, though Codex is there too, with a rule of an extra part.
async function installedBox(targets = "claude") {
	const s = sandbox();
	const folder = join(s.root, "extra");
	s.addPart(
		{
			id: "my-extra",
			label: "My extra part",
			description: "A rule of my own",
			rules: [{ id: "extra", category: "testing", rule: "Do extra." }],
		},
		folder,
	);
	await runOk(s, [
		...["--extra-parts", folder],
		...["--parts", "fx-rules,my-extra"],
		...["--targets", targets, "--yes"],
	]);
	assert.match(s.read(CLAUDE), /Do extra\./);
	return s;
}

async function renderOk(s) {
	const run = await render(s);
	assert.equal(run.code, 0, run.stderr);
	return run;
}

test("the render script writes the installed blocks as memorize does", async () => {
	const s = await installedBox();
	// The installer's block always has the personal profile.
	s.write(LOCAL, localRules("own", { selectedProfile: "minimal" }));
	const run = await renderOk(s);
	assert.match(run.stdout, /Updated the rules block for claude/);
	const text = s.read(CLAUDE);
	assert.match(text, /Do extra\./);
	assert.match(text, /Rule own\./);
	assert.match(text, /ask clarifying questions/);
	assert.ok(!s.exists(CODEX));
	assert.ok(!s.exists(LOCK));

	const before = s.contents();
	const again = await renderOk(s);
	assert.match(again.stdout, /No rules block was changed/);
	assert.deepEqual(s.contents(), before);
	const plain = await runOk(s, []);
	assert.deepEqual(plain.plan.changes, []);
	assert.match(plain.out, /Nothing to change\./);

	const memo = await memorize(s, "memo");
	assert.equal(memo.code, 0, memo.stderr);
	assert.doesNotMatch(memo.stdout, /edited by hand/);
	assert.match(s.read(CLAUDE), /Rule memo\./);
	assert.match(s.read(CLAUDE), /Do extra\./);
	await runOk(s, ["remove", "--yes"]);
	assert.ok(!s.exists(CLAUDE));
});

test("the render script leaves a block that the user edited or deleted", async () => {
	const s = await installedBox("claude,codex");
	const edited = s.read(CLAUDE).replace("### ", "by hand\n\n### ");
	s.write(CLAUDE, edited);
	s.write(LOCAL, localRules("own"));
	const run = await renderOk(s);
	assert.equal(s.read(CLAUDE), edited);
	assert.match(run.stdout, /~\/\.claude\/CLAUDE\.md.*edited by hand/);
	assert.match(s.read(CODEX), /Rule own\./);

	s.write(CODEX, "mine\n");
	const gone = await renderOk(s);
	assert.equal(s.read(CODEX), "mine\n");
	assert.match(gone.stdout, /AGENTS\.md.*no longer there/);
});

// What can be wrong with one agent's file alone, and how that is said.
const BAD = {
	"broken markers": [
		(s, file) => s.write(file, `${s.read(file)}\n${BEGIN}\n`),
		/begin and one end marker/,
	],
	"bytes that are no text": [
		(s, file) => s.write(file, Buffer.from([0xff, 0xfe, 0x41])),
		/not UTF-8 text/,
	],
	"a link to a credential file": [
		(s, file) => {
			rmSync(s.path(file));
			s.write(".claude/.credentials.json", "{}");
			symlinkSync(s.path(".claude/.credentials.json"), s.path(file));
		},
		/a file that creedify never reads or writes/,
	],
};

for (const [name, start] of [
	["the render script", render],
	["memorize", (s) => memorize(s, "own")],
]) {
	test(`${name} goes on after a file it cannot update`, async () => {
		for (const [what, [spoil, why]] of Object.entries(BAD)) {
			for (const [agent, bad, good] of [
				["codex", CLAUDE, CODEX],
				["claude", CODEX, CLAUDE],
			]) {
				const s = await installedBox("claude,codex");
				spoil(s, bad);
				const before = s.snapshot()[bad];
				if (start === render) s.write(LOCAL, localRules("own"));
				const run = await start(s);
				assert.equal(run.code, 1, `${what} in ${bad}: ${run.stdout}`);
				assert.match(s.read(good), /Rule own\./);
				assert.match(s.read(good), /Do extra\./);
				assert.equal(s.snapshot()[bad], before);
				assert.ok(
					run.stdout.includes(`Updated the rules block for ${agent}\n`),
					run.stdout,
				);
				assert.ok(run.stderr.includes(`~/${bad}`), run.stderr);
				assert.match(run.stderr, why);
				assert.ok(!run.stderr.includes(`~/${good}`), run.stderr);
				if (start !== render) {
					assert.match(run.stderr, /^The preference is saved\. /);
				}
			}
		}
	});
}

test("both scripts name every file they cannot update, and still clear the old block", async () => {
	const s = await installedBox("claude,codex");
	for (const file of [CLAUDE, CODEX]) {
		s.write(file, `${s.read(file)}\n${BEGIN}\n`);
	}
	s.write(LEGACY, `# Mine\n\n${BEGIN}\nold\n${END}\n`);
	for (const run of [await render(s), await memorize(s, "own")]) {
		assert.equal(run.code, 1);
		assert.doesNotMatch(run.stdout, /Updated the rules block/);
		for (const file of [CLAUDE, CODEX]) {
			assert.ok(run.stderr.includes(`~/${file}`), run.stderr);
		}
	}
	assert.equal(s.read(LEGACY), "# Mine\n");
});

test("the render script waits for a lock and then gives up", async () => {
	const s = await installedBox();
	s.write(LOCK, String(process.pid));
	s.write(LOCAL, localRules("own"));
	const before = s.contents();
	const from = Date.now();
	const run = await render(s);
	assert.equal(run.code, 1);
	assert.ok(Date.now() - from >= 4000);
	assert.ok(run.stderr.includes(`process ${process.pid}`), run.stderr);
	assert.deepEqual(s.contents(), before);
});

test("the render script still clears the block that Codex no longer reads", async () => {
	const old = `# Mine\n\n${BEGIN}\nold\n${END}\n`;
	const s = await installedBox("claude,codex");
	s.write(LEGACY, old);
	await renderOk(s);
	assert.equal(s.read(LEGACY), "# Mine\n");

	// Not where creedify was not to touch Codex.
	const other = await installedBox();
	other.write(LEGACY, old);
	await renderOk(other);
	assert.equal(other.read(LEGACY), old);
});

test("without a block on record the render script writes one for every agent", async () => {
	const bare = sandbox();
	await renderOk(bare);
	for (const file of [CLAUDE, CODEX]) assert.ok(bare.read(file).includes(END));
	assert.ok(!bare.exists(".creedify"));

	const s = sandbox();
	await runOk(s, ["--parts", "fx-skills", "--yes"]);
	await renderOk(s);
	for (const file of [CLAUDE, CODEX]) assert.ok(s.read(file).includes(END));
});

// Starts a run while the lock is held, and returns it once it waits: each try to take the lock
// shows as a file for a moment. A run that does not wait is returned when it is done.
async function startWaiting(s, start) {
	const watcher = watch(s.path(".creedify"));
	const own = `lock.${process.pid}`;
	const tried = new Promise((done) => {
		watcher.on("change", (_, name) => {
			if (/^lock\.\d+$/.test(name) && name !== own) done();
		});
	});
	const run = start(s);
	await Promise.race([tried, run]);
	watcher.close();
	return { run };
}

for (const [name, start] of [
	["memorize", (s) => memorize(s, "late")],
	["the render script", render],
]) {
	test(`${name} that waits while creedify is removed writes no block`, async () => {
		const s = await installedBox();
		s.write(LOCAL, localRules("own"));
		const ctx = s.context();
		let waiting;
		await withLock(ctx, async () => {
			waiting = await startWaiting(s, start);
			const store = openRecord(ctx);
			await applyPlan(ctx, store, planRemoval(ctx, store, null));
		});
		const run = await waiting.run;
		ctx.cleanup();
		assert.equal(run.code, 0, run.stderr);
		for (const file of [CLAUDE, CODEX, STATE, LOCK]) {
			assert.ok(!s.exists(file), file);
		}
		assert.match(run.stdout, /creedify was removed meanwhile/);
		assert.match(s.read(LOCAL), /Rule own\./);
		if (start !== render) assert.match(s.read(LOCAL), /Rule late\./);
	});
}
