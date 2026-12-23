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

// What an address is called when no part of it is known to be safe to show.
const UNSHOWN = "the address in CREEDIFY_SKILLS_REPO";
const PLAIN_ADDRESSES = [/^[^:@?#\p{Cc}]*$/u, /^git@[\w.-]+:[^:@?#\p{Cc}]*$/u];

// Only what is known to hold no secret: the scheme, host, port and path, or a plain path.
function shownAddress(address) {
	if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(address)) {
		return PLAIN_ADDRESSES.some((plain) => plain.test(address))
			? address
			: UNSHOWN;
	}
	try {
		const { protocol, host, pathname } = new URL(address);
		// An "@" in the path means that a name or password was not read as one.
		if (!pathname.includes("@")) return `${protocol}//${host}${pathname}`;
	} catch {
		// Not an address that can be taken apart.
	}
	return UNSHOWN;
}

function decoded(part) {
	try {
		return decodeURIComponent(part);
	} catch {
		return part;
	}
}

// The user name, password, query and fragment, as written and percent-decoded.
function privateParts(address, shown) {
	const rest = address.replace(/^[a-z][a-z0-9+.-]*:\/+/i, "");
	// Where the address cannot be taken apart, all that precedes the last "@" may be private.
	const authority = shown === UNSHOWN ? rest : rest.split(/[/?#]/)[0];
	const userinfo = authority.slice(0, Math.max(authority.lastIndexOf("@"), 0));
	const [user, ...password] = userinfo.split(":");
	const extra = /[?#].*/s.exec(rest)?.[0] ?? "";
	const pairs = extra.split(/[?#&]/);
	const parts = [
		userinfo,
		user,
		password.join(":"),
		...pairs,
		...pairs.map((pair) => pair.slice(pair.indexOf("=") + 1)),
	];
	return (
		parts
			// Git prints line by line, and takes a password apart at an "@", so pieces count too.
			.flatMap((part) => [
				part,
				...part.split(shown === UNSHOWN ? /[\s@/]+/ : /[\s@]+/),
			])
			.flatMap((part) => [part, decoded(part)])
			// The account that git hosts give everyone.
			.filter((part) => part && part !== "git")
	);
}

// Git's message without any line that still holds something private from the address.
function safeMessage(address, shown, message) {
	const parts = privateParts(address, shown);
	const kept = message
		.replaceAll(address, shown)
		.split("\n")
		.filter((line) => !parts.some((part) => line.includes(part)))
		.join("\n")
		.trim();
	if (kept || !message.trim()) return kept;
	return "git's message is left out, since it repeats parts of the address";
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
	const shown = shownAddress(address);
	const fail = (problem) => {
		throw new FetchError(`cannot fetch the skills from ${shown}: ${problem}`);
	};
	const failGit = (message) => fail(safeMessage(address, shown, message));
	const env = {
		...repoVariables(ctx, failGit),
		GIT_TERMINAL_PROMPT: "0",
		// Set but empty, it stands before core.askPass and SSH_ASKPASS, and runs nothing.
		GIT_ASKPASS: "",
	};
	const git = (...args) => {
		const { code, stdout, stderr } = ctx.run(["git", ...NO_HOOKS, ...args], {
			env,
		});
		if (code !== 0) failGit(stderr);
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
