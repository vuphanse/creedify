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

const DEFAULT_ADDRESS = "https://github.com/vuphanse/ai-skills.git";
const LEFT_OUT =
	"git's message is left out because it may hold a password or token. " +
	"Check the address in CREEDIFY_SKILLS_REPO, if you set it, and the url, " +
	"credential, proxy and ssh settings in your git configuration.";

const HIDDEN = "the address in CREEDIFY_SKILLS_REPO";

const failureText = (shown, problem) =>
	`cannot fetch the skills from ${shown}: ${problem}`;

// Makes the clone fail with `stderr`, whatever the address.
function cloneSays(ctx, stderr) {
	const run = ctx.run.bind(ctx);
	ctx.run = (argv, options) =>
		argv.includes("clone")
			? { code: 128, stdout: "", stderr }
			: run(argv, options);
}

// Answers every request with `status`, from its own process because a fetch blocks this one.
async function withServer(status, use) {
	const server = startModule(`
		import { createServer } from "node:http";
		const server = createServer((request, response) => {
			response.writeHead(${status}, { "WWW-Authenticate": 'Basic realm="x"' });
			response.end();
		});
		server.listen(0, "127.0.0.1", () => console.log(server.address().port));
	`);
	try {
		use(`http://127.0.0.1:${await server.firstLine}`);
	} finally {
		server.child.kill();
		await server.done;
	}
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
	assert.equal(clone.at(clone.indexOf("--") + 1), DEFAULT_ADDRESS);
});

test("everyday failures say what went wrong", async () => {
	const access =
		"Please make sure you have the correct access rights\n" +
		"and the repository exists.";
	for (const said of [
		`fatal: unable to access '${DEFAULT_ADDRESS}/': Could not resolve host: github.com`,
		`remote: Repository not found.\nfatal: repository '${DEFAULT_ADDRESS}/' not found`,
		`ssh: Could not resolve hostname github.com: nodename nor servname provided, or not known\nfatal: Could not read from remote repository.\n\n${access}`,
		`ERROR: Repository not found.\nfatal: Could not read from remote repository.\n\n${access}`,
		`git@example.com: Permission denied (publickey).\nfatal: Could not read from remote repository.\n\n${access}`,
	]) {
		const { s, ctx } = box();
		delete ctx.env.CREEDIFY_SKILLS_REPO;
		// Settings that many people have, and that hold nothing to hide.
		s.write(
			".gitconfig",
			"[core]\n\tsshCommand = ssh\n[credential]\n\thelper = store\n" +
				'[url "git@example.com:"]\n\tinsteadOf = https://github.com/\n',
		);
		cloneSays(ctx, `${said}\n`);
		assert.equal(fetchFails(ctx), failureText(DEFAULT_ADDRESS, said));
	}

	const { s, ctx } = box();
	const closed = "http://127.0.0.1:1/x.git";
	ctx.env.CREEDIFY_SKILLS_REPO = closed;
	assert.match(
		fetchFails(ctx),
		/from http:\/\/127\.0\.0\.1:1\/x\.git: fatal: .*Failed to connect to 127\.0\.0\.1 port 1/,
	);
	await withServer(404, (host) => {
		const address = `${host}/x.git`;
		ctx.env.CREEDIFY_SKILLS_REPO = address;
		assert.equal(
			fetchFails(ctx),
			failureText(address, `fatal: repository '${address}/' not found`),
		);
	});
	ctx.env.CREEDIFY_SKILLS_REPO = closed;
	ctx.env.PATH = join(s.root, "empty");
	assert.equal(
		fetchFails(ctx),
		failureText(closed, "cannot run git: spawnSync git ENOENT"),
	);
});

test("a user name that is also in the path does not hide git's message", () => {
	const plain = "https://example.com/owner/x.git";
	const said = `fatal: unable to access '${plain}/': Could not resolve host: example.com`;
	for (const [address, config] of [
		["https://owner@example.com/owner/x.git", ""],
		[
			plain,
			'[url "https://owner@example.com/"]\n\tinsteadOf = https://example.com/\n',
		],
	]) {
		const { s, ctx } = box();
		ctx.env.CREEDIFY_SKILLS_REPO = address;
		s.write(".gitconfig", config);
		cloneSays(ctx, said);
		assert.equal(fetchFails(ctx), failureText(plain, said));
	}
});

test("a password in the address is never printed", () => {
	const { ctx } = box();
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
		["https:/s3cr3t@example.com/x.git", HIDDEN, "s3cr3t"],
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
		[
			"https://S3CR^3T{1}@example.com/x.git",
			"https://example.com/x.git",
			"S3CR%5E3T%7B1%7D",
		],
		["https://s3cr3t#pw@example.com/x.git", HIDDEN, "s3cr3t"],
		["https://s3cr3t?pw@example.com/x.git", HIDDEN, "s3cr3t"],
		// Host names are matched without regard to case, and ssh prints them in lower case.
		["ssh://S3CR3T#pw@example.com/x.git", HIDDEN, "s3cr3t"],
		["https://user:1234#rest@example.com/x.git", HIDDEN, "1234"],
		["https://user:1234#rest@example.com/x.git", HIDDEN, "rest"],
	]) {
		const { ctx } = box();
		ctx.env.CREEDIFY_SKILLS_REPO = address;
		cloneSays(
			ctx,
			`fatal: unable to access '${address}'\n` +
				`remote: no such token ${repeated}\n` +
				"fatal: a plain line\n",
		);
		assert.equal(
			fetchFails(ctx),
			failureText(
				shown,
				`fatal: unable to access '${shown}'\nfatal: a plain line`,
			),
		);
	}
});

test("a line of git's message that holds more than a plain address is left out", () => {
	const { ctx } = box();
	const kept = [
		"git@example.com: Permission denied (publickey).",
		"fatal: 'git@example.com:x.git' does not appear to be a git repository",
		"ssh: connect to host example.com port 22: Connection refused",
		"fatal: unable to access 'https://example.com:8443/x.git/': Empty reply",
		"@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @",
		"@@@@@@@@@@@@",
	];
	const leftOut = [
		"fatal: http://other:hidden@example.com/ too",
		"fatal: could not read Password for 'http://hidden@example.com'",
		"fatal: could not read Password for 'http://HID%5EDEN%7B1%7D@example.com'",
		"fatal: unable to access 'http://user:hidden git@example.com/'",
		"fatal: unable to access 'http:/hidden@example.com/'",
		"warning: redirecting to https://example.com/x.git?token=hidden",
		"warning: redirecting to https://example.com/x.git#hidden",
		"hidden@example.com: Permission denied (publickey).",
		"user:hidden@example.com: Permission denied (publickey).",
		"fatal: 'git@hidden@example.com:x.git' does not appear to be a git repository",
	];
	cloneSays(
		ctx,
		leftOut.flatMap((line, index) => [kept[index] ?? "", line]).join("\n"),
	);
	assert.deepEqual(
		fetchFails(ctx).split("\n").filter(Boolean),
		failureText(ctx.env.CREEDIFY_SKILLS_REPO, kept.join("\n")).split("\n"),
	);
});

test("a token in the user's git settings is never printed", async () => {
	const helper = (command) => `[credential]\n\thelper = "${command}"\n`;
	const token = helper("!f() { echo password=s3cr3t; }; f");
	const noAccess =
		"fatal: Could not read from remote repository.\n\n" +
		"Please make sure you have the correct access rights\n" +
		"and the repository exists.";
	await withServer(401, (host) => {
		const web = `${host}/x.git`;
		const ssh = "git@127.0.0.1:x.git";
		const unread = `fatal: could not read Username for '${host}': terminal prompts disabled`;
		const rewritten = `[url "${host.replace("//", "//s3cr3t@")}/"]\n\tinsteadOf = https://github.com/\n`;
		for (const [name, address, config, said, env] of [
			["insteadOf", DEFAULT_ADDRESS, rewritten, LEFT_OUT],
			["username", web, "[credential]\n\tusername = s3cr3t\n", LEFT_OUT],
			[
				"a helper that prints a bare token",
				web,
				helper("!echo s3cr3t"),
				`warning: invalid credential line\n${unread}`,
			],
			[
				"a helper that fails",
				web,
				helper("!f() { echo password=s3cr3t; nosuch; }; f"),
				unread,
			],
			[
				"a helper of several lines that fails",
				web,
				helper("!f() {\\necho password=s3cr3t\\nnosuch\\n}; f"),
				unread,
			],
			[
				"a helper for one host",
				web,
				`[credential "${host}"]\n\thelper = /no/such --token s3cr3t\n`,
				unread,
			],
			[
				"a helper that ends the run",
				web,
				helper("!f() { echo quit=1; : s3cr3t; }; f"),
				LEFT_OUT,
			],
			[
				"core.sshCommand",
				ssh,
				"[core]\n\tsshCommand = nosuch -p s3cr3t ssh\n",
				noAccess,
			],
			[
				"GIT_SSH_COMMAND",
				ssh,
				"",
				noAccess,
				{ GIT_SSH_COMMAND: "nosuch -p s3cr3t ssh" },
			],
			["GIT_TRACE", web, token, unread, { GIT_TRACE: "1" }],
			["GIT_TRACE2", web, token, unread, { GIT_TRACE2: "1" }],
			[
				"trace2 targets",
				web,
				`${token}[trace2]\n\tnormalTarget = 2\n\tperfTarget = 2\n\teventTarget = 2\n`,
				unread,
			],
		]) {
			const { s, ctx } = box(env);
			ctx.env.CREEDIFY_SKILLS_REPO = address;
			s.write(".gitconfig", config);
			assert.equal(fetchFails(ctx), failureText(address, said), name);
		}

		const { ctx } = box();
		ctx.env.CREEDIFY_SKILLS_REPO = web.replace("//", "//S3CR^3T{1}@");
		assert.equal(fetchFails(ctx), failureText(web, LEFT_OUT));
	});
});

test("a setting git misreads does not show a part of its secret", () => {
	const denied = "fatal: unable to access 'https://example.com/x.git/': ";
	const rewritten = (base) =>
		`[url "${base}"]\n\tinsteadOf = https://example.com/\n`;
	for (const [config, stderr, said] of [
		[
			rewritten("https://s3cr3t#pw@example.com/"),
			`${denied}Could not resolve host: s3cr3t`,
			LEFT_OUT,
		],
		[
			rewritten("ssh://S3CR3T/pw@example.com/"),
			"ssh: Could not resolve hostname s3cr3t: not known\nfatal: no access",
			"fatal: no access",
		],
		[
			"",
			`${denied}Could not resolve proxy: s3cr3t`,
			`${denied}Could not resolve proxy`,
		],
		[
			"",
			`${denied}Unsupported proxy syntax in 'user:s3cr3t': Bad port`,
			`${denied}Unsupported proxy syntax`,
		],
		[
			"",
			"fatal: Invalid proxy URL 'http://user:s3cr#3t@example.com'",
			"fatal: Invalid proxy URL",
		],
	]) {
		const { s, ctx } = box();
		const address = "https://example.com/x.git";
		ctx.env.CREEDIFY_SKILLS_REPO = address;
		s.write(".gitconfig", config);
		cloneSays(ctx, `${stderr}\n`);
		assert.equal(fetchFails(ctx), failureText(address, said));
	}
});

test("a git message that only repeats secrets is left out and said to be", () => {
	const { ctx } = box();
	ctx.env.CREEDIFY_SKILLS_REPO = "https://s3cr3t@example.com/x.git";
	cloneSays(ctx, "remote: s3cr3t is wrong\n");
	assert.equal(
		fetchFails(ctx),
		failureText("https://example.com/x.git", LEFT_OUT),
	);
});

test("git never asks an askpass program for a password", async () => {
	await withServer(401, (host) => {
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
			ctx.env.CREEDIFY_SKILLS_REPO = `${host}/x.git`;
			assert.match(fetchFails(ctx), /could not read Username/, source);
			assert.ok(!existsSync(marker), source);
		}
	});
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
