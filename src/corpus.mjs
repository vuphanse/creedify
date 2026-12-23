import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { attempt, makeOwnFolder, ownFolder } from "./files.mjs";
import { putInPlace } from "./skills.mjs";

const DEFAULT_REPO = "https://github.com/vuphanse/ai-skills.git";
// Outranks every attributes file, so that a checkout writes the commit's own bytes.
const AS_COMMITTED = "* -text -ident -filter !working-tree-encoding\n";
const NO_HOOKS = ["core.hooksPath=/dev/null", "core.fsmonitor=false"].flatMap(
	(setting) => ["-c", setting],
);

export class FetchError extends Error {
	name = "FetchError";
}

// Hides whatever stands before the host, in the address and wherever git repeats a part of it.
function redactor(address) {
	const [, scheme, userinfo = ""] = /^([^:/]+):\/\/(.*)@/.exec(address) ?? [];
	const colon = userinfo.indexOf(":");
	const password = userinfo.slice(colon + 1);
	// A name on its own is a token over http, but over ssh only the name of an account.
	const secrets =
		colon !== -1 || /^https?$/i.test(scheme) ? [userinfo, password] : [];
	try {
		if (secrets.length) secrets.push(decodeURIComponent(password));
	} catch {
		// Not percent-encoded, so there is no second spelling.
	}
	return (text) =>
		secrets
			.filter(Boolean)
			.reduce((shown, secret) => shown.replaceAll(secret, "***"), text)
			.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/\s'"]*@/gi, "$1***@");
}

// The variables that point git at a repo other than the one it is run for, as a hook sets them.
function repoVariables(ctx, fail) {
	const { code, stdout, stderr } = ctx.run([
		"git",
		"rev-parse",
		"--local-env-vars",
	]);
	if (code !== 0) fail(stderr);
	return Object.fromEntries(
		stdout
			.split("\n")
			.filter(Boolean)
			.map((name) => [name, undefined]),
	);
}

export function fetchCorpus(ctx) {
	const address = ctx.env.CREEDIFY_SKILLS_REPO || DEFAULT_REPO;
	const redact = redactor(address);
	const fail = (problem) => {
		throw new FetchError(
			`cannot fetch the skills from ${redact(address)}: ${redact(problem.trim())}`,
		);
	};
	const env = { ...repoVariables(ctx, fail), GIT_TERMINAL_PROMPT: "0" };
	const git = (...args) => {
		const { code, stdout, stderr } = ctx.run(["git", ...NO_HOOKS, ...args], {
			env,
		});
		if (code !== 0) fail(stderr);
		return stdout.trim();
	};

	const dir = mkdtempSync(join(ctx.tmp(), "corpus-"));
	const gitDir = join(dir, ".git");
	git(
		"clone",
		"--quiet",
		"--depth",
		"1",
		"--no-checkout",
		"--template=",
		"--",
		address,
		dir,
	);
	mkdirSync(join(gitDir, "info"), { recursive: true });
	writeFileSync(join(gitDir, "info", "attributes"), AS_COMMITTED);
	git("-C", dir, "reset", "--quiet", "--hard");
	const commit = git("-C", dir, "rev-parse", "HEAD");
	rmSync(gitDir, { recursive: true, force: true });
	if (!existsSync(join(dir, "skills"))) fail("it has no skills folder");
	return { dir, commit };
}

const cacheDir = (ctx) => join(ownFolder(ctx), "cache", "ai-skills");

export function keepCorpus(ctx, corpus) {
	makeOwnFolder(ctx);
	const cache = cacheDir(ctx);
	attempt(ctx, "write", cache, () =>
		putInPlace(ctx, cache, (made) =>
			cpSync(corpus.dir, made, { recursive: true, verbatimSymlinks: true }),
		),
	);
}

export function cachedCorpus(ctx) {
	const cache = cacheDir(ctx);
	return existsSync(join(cache, "skills")) ? cache : null;
}
