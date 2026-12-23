import assert from "node:assert/strict";
import {
	appendFileSync,
	chmodSync,
	existsSync,
	readdirSync,
	readFileSync,
} from "node:fs";
import { join, sep } from "node:path";
import { test } from "node:test";
import {
	cachedCorpus,
	fetchCorpus,
	FetchError,
	keepCorpus,
} from "../src/corpus.mjs";
import { scratchRepo } from "./helpers/git-env.mjs";
import { startModule } from "./helpers/module-child.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

const CACHE = ".creedify/cache/ai-skills";

function box(env) {
	const s = sandbox();
	Object.assign(s.env, env);
	const ctx = s.context();
	return { s, ctx };
}

const skillFile = (dir, name = "shaping-specs") =>
	readFileSync(join(dir, "skills", name, "SKILL.md"), "utf8");

function fetchFails(ctx) {
	let failure;
	assert.throws(
		() => fetchCorpus(ctx),
		(error) => {
			failure = error;
			return error instanceof FetchError;
		},
	);
	return failure.message;
}

test("fetch stays outside the home folder", () => {
	const { s, ctx } = box();
	const before = s.snapshot();
	const { dir, commit } = fetchCorpus(ctx);
	assert.deepEqual(s.snapshot(), before);
	assert.ok(dir.startsWith(`${ctx.tmp()}${sep}`));
	assert.equal(commit, s.corpus.head());
	assert.equal(
		skillFile(dir),
		readFileSync(s.corpus.path("skills/shaping-specs/SKILL.md"), "utf8"),
	);
	assert.ok(!existsSync(join(dir, ".git")));
});

test("the cached corpus is not a git checkout", () => {
	const { s, ctx } = box();
	assert.equal(cachedCorpus(ctx), null);
	s.write(`${CACHE}/stale.txt`, "old");
	assert.equal(cachedCorpus(ctx), null);

	keepCorpus(ctx, fetchCorpus(ctx));
	assert.equal(cachedCorpus(ctx), s.path(CACHE));
	assert.ok(!s.exists(`${CACHE}/.git`));
	assert.ok(!s.exists(`${CACHE}/stale.txt`));
	assert.equal(
		skillFile(s.path(CACHE)),
		skillFile(s.corpus.dir, "shaping-specs"),
	);
	assert.deepEqual(readdirSync(s.path(".creedify/cache")), ["ai-skills"]);
});

test(
	"a cache that cannot be replaced is left whole",
	{ skip: process.getuid?.() === 0 && "file modes do not bind root" },
	() => {
		const { s, ctx } = box();
		s.write(`${CACHE}/skills/old/SKILL.md`, "old");
		const corpus = fetchCorpus(ctx);
		const before = s.snapshot(["ai-skills"]);
		chmodSync(s.path(".creedify/cache"), 0o500);
		try {
			assert.throws(
				() => keepCorpus(ctx, corpus),
				(error) => error.message.includes(`~/${CACHE}`),
			);
			assert.deepEqual(s.snapshot(["ai-skills"]), before);
		} finally {
			chmodSync(s.path(".creedify/cache"), 0o700);
		}
	},
);

test("a failed fetch reports git's message", () => {
	const { s, ctx } = box();
	const missing = `file://${join(s.root, "no-such-repo")}`;
	ctx.env.CREEDIFY_SKILLS_REPO = missing;
	const message = fetchFails(ctx);
	assert.ok(message.includes(missing), message);
	assert.match(message, /fatal: .*no-such-repo/);

	ctx.env.PATH = join(s.root, "empty");
	assert.match(fetchFails(ctx), /cannot run git/);
});

test("the public repo is fetched unless the address is overridden", () => {
	const { ctx } = box();
	delete ctx.env.CREEDIFY_SKILLS_REPO;
	const argvs = [];
	ctx.run = (argv) => {
		argvs.push(argv);
		return { code: argv.includes("clone") ? 1 : 0, stdout: "", stderr: "no" };
	};
	fetchFails(ctx);
	const clone = argvs.find((argv) => argv.includes("clone"));
	const address = "https://github.com/vuphanse/ai-skills.git";
	assert.equal(clone.at(clone.indexOf("--") + 1), address);
});

test("a password in the address is never printed", () => {
	const { ctx } = box();
	const HIDDEN = "the address in CREEDIFY_SKILLS_REPO";
	for (const [address, shown] of [
		["https://user:s3cr3t-pw@127.0.0.1:1/x.git", "https://127.0.0.1:1/x.git"],
		["https://s3cr3t-pw@127.0.0.1:1/x.git", "https://127.0.0.1:1/x.git"],
		["https://user:s3cr3t@pw@127.0.0.1:1/x.git", "https://127.0.0.1:1/x.git"],
		["https://user:s3cr3t/pw@127.0.0.1:1/x.git", HIDDEN],
		["ssh://git@127.0.0.1:1/x.git", "ssh://127.0.0.1:1/x.git"],
		["s3cr3t@127.0.0.1:x.git", HIDDEN],
	]) {
		ctx.env.CREEDIFY_SKILLS_REPO = address;
		const message = fetchFails(ctx);
		assert.ok(message.includes(`from ${shown}: `), message);
		assert.doesNotMatch(message, /s3cr3t|pw@/);
	}
});

// Makes the clone fail with `stderr`, whatever the address.
function cloneSays(ctx, stderr) {
	const run = ctx.run.bind(ctx);
	ctx.run = (argv, options) =>
		argv.includes("clone")
			? { code: 128, stdout: "", stderr }
			: run(argv, options);
}

test("a secret anywhere in the address is in neither creedify's text nor git's", () => {
	for (const [address, shown, repeated] of [
		[
			"https://example.com/x.git?private_token=s3cr3t",
			"https://example.com/x.git",
			"private_token=s3cr3t",
		],
		[
			"https://user:s3cr3t\n@example.com/x.git",
			"https://example.com/x.git",
			"s3cr3t",
		],
		[
			"https:/s3cr3t@example.com/x.git",
			"the address in CREEDIFY_SKILLS_REPO",
			"s3cr3t",
		],
		[
			"https://s3cr3t:x-oauth-basic@example.com",
			"https://example.com/",
			"s3cr3t",
		],
		[
			"https://user:s3cr%40t@example.com/x.git#s3cr-fragment",
			"https://example.com/x.git",
			"s3cr@t",
		],
	]) {
		const { ctx } = box();
		ctx.env.CREEDIFY_SKILLS_REPO = address;
		cloneSays(
			ctx,
			`fatal: unable to access '${address}'\n` +
				`remote: no such token ${repeated}\n` +
				"fatal: a plain line\n",
		);
		const message = fetchFails(ctx);
		assert.doesNotMatch(message, /s3cr/);
		assert.ok(message.includes(`from ${shown}: `), message);
		assert.ok(message.includes(`unable to access '${shown}'`), message);
		assert.match(message, /fatal: a plain line/);
	}
});

test("a git message that only repeats secrets is left out and said to be", () => {
	const { ctx } = box();
	ctx.env.CREEDIFY_SKILLS_REPO = "https://s3cr3t@example.com/x.git";
	cloneSays(ctx, "remote: s3cr3t is wrong\n");
	const message = fetchFails(ctx);
	assert.doesNotMatch(message, /s3cr|is wrong/);
	assert.match(message, /git's message is left out/);
});

test("git never asks an askpass program for a password", async () => {
	const server = startModule(`
		import { createServer } from "node:http";
		const server = createServer((request, response) => {
			response.writeHead(401, { "WWW-Authenticate": 'Basic realm="x"' });
			response.end();
		});
		server.listen(0, "127.0.0.1", () => console.log(server.address().port));
	`);
	try {
		const port = await server.firstLine;
		for (const source of ["GIT_ASKPASS", "SSH_ASKPASS", "core.askPass"]) {
			const { s, ctx } = box({ GIT_TERMINAL_PROMPT: "1" });
			const marker = join(s.root, "asked");
			const askpass = s.write(
				"askpass",
				`#!/bin/sh\n: > '${marker}'\necho x\n`,
				0o755,
			);
			if (source === "core.askPass") {
				s.write(".gitconfig", `[core]\n\taskPass = ${askpass}\n`);
			} else ctx.env[source] = askpass;
			ctx.env.CREEDIFY_SKILLS_REPO = `http://127.0.0.1:${port}/x.git`;
			assert.match(fetchFails(ctx), /could not read Username/, source);
			assert.ok(!existsSync(marker), source);
		}
	} finally {
		server.child.kill();
		await server.done;
	}
});

test("an inherited git setup does not redirect the fetch", () => {
	const scratch = scratchRepo();
	const { s, ctx } = box({
		...scratch.hookVars,
		GIT_WORK_TREE: scratch.dir,
		GIT_OBJECT_DIRECTORY: join(scratch.dir, ".git", "objects"),
		GIT_CONFIG_PARAMETERS: "'core.bare'='true'",
		GIT_SSH_COMMAND: "ssh -v",
	});
	const before = scratch.contents();
	const run = ctx.run.bind(ctx);
	const seen = [];
	ctx.run = (argv, options) => {
		if (argv.includes("clone")) seen.push({ ...ctx.env, ...options.env });
		return run(argv, options);
	};
	const { dir, commit } = fetchCorpus(ctx);
	assert.equal(commit, s.corpus.head());
	assert.ok(existsSync(join(dir, "skills")));
	assert.deepEqual(scratch.contents(), before);
	assert.equal(seen[0].GIT_SSH_COMMAND, "ssh -v");
});

test("the copy has the commit's bytes whatever git is set to convert", () => {
	const { s, ctx } = box();
	const config = s.corpus.path(".git/config");
	appendFileSync(config, "[core]\n\tsafecrlf = false\n");
	s.corpus.commit("shaping-specs", { ".gitattributes": "* text eol=crlf\n" });
	s.write("attributes", "* text eol=crlf ident\n");
	s.write(
		".gitconfig",
		"[core]\n\tautocrlf = true\n\tattributesFile = ~/attributes\n",
	);
	const { dir } = fetchCorpus(ctx);
	for (const name of ["shaping-specs", "diagnosing-bugs"]) {
		assert.equal(skillFile(dir, name), skillFile(s.corpus.dir, name));
		assert.doesNotMatch(skillFile(dir, name), /\r/);
	}
});

test("the user's git hooks and template do not run or reach the copy", () => {
	const { s, ctx } = box();
	const marker = join(s.root, "ran");
	const hook = `#!/bin/sh\n: > '${marker}'\n`;
	for (const folder of ["template/hooks", "hooks"]) {
		for (const name of ["post-checkout", "post-index-change"]) {
			s.write(`${folder}/${name}`, hook, 0o755);
		}
	}
	s.write(
		".gitconfig",
		"[init]\n\ttemplateDir = ~/template\n[core]\n\thooksPath = ~/hooks\n",
	);
	const { dir } = fetchCorpus(ctx);
	assert.ok(!existsSync(marker));
	assert.ok(!existsSync(join(dir, ".git")));
	assert.ok(!existsSync(join(dir, "hooks")));
});

test("an address is never read as an option", () => {
	const { s, ctx } = box();
	const marker = join(s.root, "ran");
	ctx.env.CREEDIFY_SKILLS_REPO = `--upload-pack=touch ${marker};false`;
	// Git's own message has to name it, which it does only when it took it for the repo.
	assert.match(fetchFails(ctx), /fatal: .*--upload-pack=touch/);
	assert.ok(!existsSync(marker));
});

test("a repo without a skills folder is refused", () => {
	const { ctx } = box();
	const bare = scratchRepo();
	ctx.env.CREEDIFY_SKILLS_REPO = `file://${bare.dir}`;
	assert.match(fetchFails(ctx), /has no skills folder/);
});
