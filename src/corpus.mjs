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
const LEFT_OUT =
	"git's message is left out because it may hold a password or token. " +
	"Check the address in CREEDIFY_SKILLS_REPO, if you set it, and the url, " +
	"credential, proxy and ssh settings in your git configuration.";

// An address that goes on to a user name, a query or a fragment, whoever's it is.
const FULL_ADDRESS = /[a-z][a-z0-9+.-]*:\S.*[@?#]/i;
const GIT_ACCOUNT = /(?<![^\s'"])git@/g;
// Git and curl quote a value they cannot use, which may be a bare token or half a password.
const QUOTED_VALUE =
	/(invalid credential line|Could not resolve proxy|Unsupported proxy syntax|Invalid proxy URL).*/g;
const COMMAND_SETTINGS = String.raw`^(credential\.(.*\.)?helper|core\.sshcommand)$`;

// Only what is known to hold no secret: the scheme, host, port and path, or a plain path.
function shownAddress(address) {
	if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(address)) {
		return PLAIN_ADDRESSES.some((plain) => plain.test(address))
			? address
			: UNSHOWN;
	}
	try {
		const { protocol, host, pathname, search, hash } = new URL(address);
		// An "@" past the host means that a name or password was not read as one.
		if (!`${pathname}${search}${hash}`.includes("@")) {
			return `${protocol}//${host}${pathname}`;
		}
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
				...part.split(shown === UNSHOWN ? /[\s@/?#]+/ : /[\s@]+/),
			])
			.flatMap((part) => [part, decoded(part)])
			// The account that git hosts give everyone.
			.filter((part) => part && part !== "git")
	);
}

// What the user's git settings can add to git's message: the parts of the address that
// `insteadOf` puts in place of this one, and the commands that a shell runs for git, since a
// shell reports a failure under the whole text of the command.
function privateSettings(ctx, env, address) {
	// Run outside any repo, as the clone is not subject to a repo's own settings.
	const read = (...args) =>
		ctx.run(["git", "-C", ctx.tmp(), ...args], { env }).stdout;
	const used = read("ls-remote", "--get-url", "--", address).trim();
	const commands = read("config", "--null", "--get-regexp", COMMAND_SETTINGS)
		.split("\0")
		.map((entry) => entry.slice(entry.indexOf("\n") + 1).replace(/^!/, ""));
	return [
		...privateParts(used, shownAddress(used)),
		...[...commands, ctx.env.GIT_SSH_COMMAND ?? ""]
			// A lone word is the name of a program, such as "ssh".
			.filter((command) => /\S\s+\S/.test(command))
			.flatMap((command) => command.split("\n"))
			.map((line) => line.trim())
			.filter(Boolean),
	];
}

function mayHoldSecret(line, parts) {
	const spellings = [line, line.replace(/(?:%[0-9a-f]{2})+/gi, decoded)];
	return (
		FULL_ADDRESS.test(line) ||
		/[^\s@]@/.test(line.replace(GIT_ACCOUNT, "")) ||
		parts.some((part) =>
			spellings.some((text) => text.toLowerCase().includes(part.toLowerCase())),
		)
	);
}

// Git's message without any line that may hold something private.
function safeMessage(ctx, env, address, message) {
	const shown = shownAddress(address);
	const parts = [
		...privateParts(address, shown),
		...privateSettings(ctx, env, address),
		// A user name that is also in the path is shown there already.
	].filter((part) => shown === UNSHOWN || !shown.includes(part));
	const kept = message
		.replaceAll(address, shown)
		.replace(QUOTED_VALUE, "$1")
		.split("\n")
		.filter((line) => !mayHoldSecret(line, parts))
		.join("\n")
		.trim();
	return kept || !message.trim() ? kept : LEFT_OUT;
}

const unset = (names) =>
	Object.fromEntries(names.map((name) => [name, undefined]));

// A trace prints the commands and headers that carry a password.
const withoutTraces = (ctx) => ({
	...unset(
		Object.keys(ctx.env).filter((name) =>
			/^GIT_(TRACE|CURL_VERBOSE)/.test(name),
		),
	),
	// Set, since only a variable outranks the trace2 settings.
	GIT_TRACE2: "0",
	GIT_TRACE2_PERF: "0",
	GIT_TRACE2_EVENT: "0",
});

// The variables that point git at a repo other than the one it is run for, as a hook sets them.
function repoVariables(ctx, env, fail) {
	const result = ctx.run(["git", "rev-parse", "--local-env-vars"], { env });
	if (result.code !== 0) fail(result);
	return unset(result.stdout.split("\n").filter(Boolean));
}

export function fetchCorpus(ctx) {
	const address = ctx.env.CREEDIFY_SKILLS_REPO || DEFAULT_REPO;
	const fail = (problem) => {
		throw new FetchError(
			`cannot fetch the skills from ${shownAddress(address)}: ${problem}`,
		);
	};
	const env = {
		...withoutTraces(ctx),
		GIT_TERMINAL_PROMPT: "0",
		// Set but empty, it stands before core.askPass and SSH_ASKPASS, and runs nothing.
		GIT_ASKPASS: "",
	};
	// What we say about the command holds nothing private, so it is never filtered.
	const failGit = ({ stderr, problem }) =>
		fail(
			[safeMessage(ctx, env, address, stderr), problem]
				.filter(Boolean)
				.join("\n"),
		);
	Object.assign(env, repoVariables(ctx, env, failGit));
	const git = (...args) => {
		const result = ctx.run(["git", ...NO_HOOKS, ...args], { env });
		if (result.code !== 0) failGit(result);
		return result.stdout.trim();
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
