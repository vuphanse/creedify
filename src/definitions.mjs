import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { realPath } from "./context.mjs";
import { matcherKey } from "./json-settings.mjs";
import { BEGIN, END } from "./preferences/block.mjs";
import { TARGETS } from "./targets.mjs";

export const PUBLIC_FIELDS = [
	"id",
	"label",
	"description",
	"recommended",
	"targets",
	"requires",
	"needs",
	"cli",
	"skills",
	"skillCommand",
	"settings",
	"lists",
	"hooks",
	"mcp",
	"rules",
	"notes",
];

const TARGET_IDS = TARGETS.map((target) => target.id);
const HOOKS_FILE = "~/.claude/settings.json";
export const CLAUDE_FILE = ".claude.json";
// Where these are kept, relative to home, so that a second name of one can be told.
export const CREDENTIAL_FILES = [
	CLAUDE_FILE,
	".claude/.credentials.json",
	".codex/auth.json",
	".codex/.credentials.json",
	".codex/secrets/gateway_oauth.json",
	".gemini/oauth_creds.json",
	".gemini/mcp-oauth-tokens.json",
	".gemini/a2a-oauth-tokens.json",
	".gemini/gemini-credentials.json",
	".npmrc",
	".netrc",
	".pgpass",
	".ssh/id_rsa",
	".ssh/id_dsa",
	".ssh/id_ecdsa",
	".ssh/id_ed25519",
];
const PROTECTED_NAMES = [
	"auth.json",
	".credentials.json",
	"id_rsa",
	"id_dsa",
	"id_ecdsa",
	"id_ed25519",
	".npmrc",
	".netrc",
	".pgpass",
	// Gemini CLI's token files.
	"oauth_creds.json",
	"mcp-oauth-tokens.json",
	"a2a-oauth-tokens.json",
];
const KEY_EXTENSIONS = [".pem", ".key", ".p12", ".pfx"];
const ENV_EXAMPLES = [".env.example", ".env.sample", ".env.template"];
// A list of exact names trails every agent release, so a telling name is enough.
const PROTECTED_WORDS = ["credential", "oauth", "secret", "token"];
const PROTECTED_FOLDER = "secrets";
// Documents, styles and code are about tokens far more often than they hold one.
// Not so .txt, a usual place for a bare token.
const TEXT_EXTENSIONS = [
	".md",
	".mdx",
	".css",
	".scss",
	".html",
	".js",
	".mjs",
	".cjs",
	".ts",
	".tsx",
	".jsx",
	".py",
	".sh",
	".rb",
	".go",
	".rs",
];
// Joined here so that no tracked file holds the name in one piece.
const FORBIDDEN = ["skipDangerousMode", "PermissionPrompt"]
	.join("")
	.toLowerCase();

export class DefinitionError extends Error {
	name = "DefinitionError";

	constructor(file, field, problem) {
		super([file, field, problem].filter(Boolean).join(": "));
		this.file = file;
		this.field = field;
	}
}

// Raised by the checks, which do not know which file they are reading.
class FieldError extends Error {
	constructor(field, problem) {
		super(problem);
		this.field = field;
	}
}

function fail(field, problem) {
	throw new FieldError(field, problem);
}

// macOS takes more than case variants for one name, "ſ" for "s" among them.
// Lowercasing first is what turns "ẞ" into "ss".
const foldName = (name) =>
	name.normalize("NFKD").toLowerCase().toUpperCase().toLowerCase();

const foldedNames = (path) =>
	resolve(path).split(sep).filter(Boolean).map(foldName);

// Whether a folded file name is one that credentials are kept under, whatever its extension.
const isCredentialName = (name) =>
	PROTECTED_NAMES.includes(name) ||
	KEY_EXTENSIONS.some((extension) => name.endsWith(extension)) ||
	name === ".env" ||
	(name.startsWith(".env.") && !ENV_EXAMPLES.includes(name));

// Skills that belong to a tool, by how their names begin. The corpus has copies of them.
const RESERVED_SKILLS = [
	{
		prefix: "ai-whisper-",
		bundled: true,
		why: "the ai-whisper-* skills come only from the ai-whisper command, through creedify's own part for it",
	},
	{
		prefix: "ai-14all-",
		bundled: false,
		why: "the ai-14all-* skills are never installed",
	},
];

// Why no part may install a skill of this name, or null. `bundled` says that a command of one of
// creedify's own parts wrote it.
export function reservedSkill(name, { bundled = false } = {}) {
	const found = RESERVED_SKILLS.find(({ prefix }) =>
		foldName(name).startsWith(prefix),
	);
	return !found || (bundled && found.bundled) ? null : found.why;
}

const hasProtectedWord = (name) =>
	PROTECTED_WORDS.some((word) => name.includes(word));

// Whether an entry in a folder about to be copied may hold a credential. `parts` leads from that
// folder, its own name included, to the entry. A link's own name tells nothing: it is not followed.
export function mayHoldCredential(parts, { link }) {
	const folders = parts.map(foldName);
	const name = folders.pop();
	if (folders.includes(PROTECTED_FOLDER)) return true;
	if (link) return false;
	return (
		isCredentialName(name) ||
		(hasProtectedWord(name) &&
			!TEXT_EXTENSIONS.some((extension) => name.endsWith(extension)))
	);
}

// Whether an absolute path names a file that creedify never reads or writes.
// Links are not followed here: a caller that opens the file passes where the path leads.
export function isProtectedPath(ctx, path) {
	const names = foldedNames(path);
	// A resolved path leads through the real home, which may differ from the one given.
	const home = [ctx.home, realPath(ctx.home)]
		.map(foldedNames)
		.find((folders) => folders.every((folder, i) => folder === names[i]));
	// The folders that lead to home say nothing about the files in it.
	const folders = names.slice(home?.length ?? 0);
	const name = folders.pop() ?? "";
	return (
		isCredentialName(name) ||
		hasProtectedWord(name) ||
		folders.includes(PROTECTED_FOLDER) ||
		(home !== undefined && !folders.length && name === CLAUDE_FILE)
	);
}

const isObject = (value) =>
	value !== null && typeof value === "object" && !Array.isArray(value);
const member = (at, key) => (at ? `${at}.${key}` : key);

function text(value, at) {
	if (typeof value !== "string" || !value || value.includes("\0")) {
		fail(at, "must be a non-empty string without NUL");
	}
	return value;
}

const matching = (pattern, problem) => (value, at) => {
	if (!pattern.test(text(value, at))) fail(at, problem);
	return value;
};

const oneOf = (allowed) => (value, at) => {
	if (!allowed.includes(value)) {
		fail(at, `must be one of: ${allowed.join(", ")}`);
	}
	return value;
};

function string(value, at) {
	if (typeof value !== "string") fail(at, "must be a string");
	return value;
}

function flag(value, at) {
	if (typeof value !== "boolean") fail(at, "must be true or false");
	return value;
}

const json = (value) => value;

const list =
	(item, { min = 0 } = {}) =>
	(value, at) => {
		if (!Array.isArray(value)) fail(at, "must be a list");
		if (value.length < min) fail(at, "must not be empty");
		return value.map((entry, i) => item(entry, `${at}[${i}]`));
	};

const argv = list(text, { min: 1 });

const mapOf = (key, item) => (value, at) => {
	if (!isObject(value)) fail(at, "must be an object");
	return Object.fromEntries(
		Object.entries(value).map(([name, inner]) => [
			key(name, member(at, name)),
			item(inner, member(at, name)),
		]),
	);
};

const required = (check) => ({ check, required: true });
// Without a fallback, an absent field stays absent.
const optional = (check, fallback) => ({ check, fallback });

const record = (fields) => (value, at) => {
	if (!isObject(value)) fail(at, "must be an object");
	for (const key of Object.keys(value)) {
		if (!Object.hasOwn(fields, key)) fail(member(at, key), "unknown field");
	}
	const result = {};
	for (const [key, field] of Object.entries(fields)) {
		if (Object.hasOwn(value, key)) {
			result[key] = field.check(value[key], member(at, key));
		} else if (field.required) {
			fail(member(at, key), "is missing");
		} else if (field.fallback !== undefined) {
			result[key] = structuredClone(field.fallback);
		}
	}
	return result;
};

// A path under home in its ~/ form, so that two spellings of one file compare equal.
const homeFile = (ctx, extensions) => (value, at) => {
	if (!text(value, at).startsWith("~/")) {
		fail(at, "must be a path under home that starts with ~/");
	}
	const path = resolve(ctx.expand(value));
	const inHome = relative(ctx.home, path);
	if (!inHome || inHome === ".." || inHome.startsWith(`..${sep}`)) {
		fail(at, "leads outside the home folder");
	}
	if (isProtectedPath(ctx, path)) {
		fail(at, "names a file that creedify never reads or writes");
	}
	if (!extensions.some((extension) => path.endsWith(extension))) {
		fail(at, `must be a ${extensions.join(" or ")} file`);
	}
	return ctx.tilde(path);
};

const targetList = (allowed) => (value, at) => {
	const ids = list(oneOf(allowed), { min: 1 })(value, at);
	if (new Set(ids).size !== ids.length) fail(at, "names a target twice");
	return ids;
};

const folderName = matching(
	/^(?!\.)[^/\\]+$/,
	"must be a plain folder name without a leading dot",
);

const ruleText = (value, at) => {
	if (text(value, at).includes(BEGIN) || value.includes(END)) {
		fail(at, "must not hold a marker of the rules block");
	}
	return value;
};

const hookEntry = record({
	type: required(oneOf(["command"])),
	command: required(text),
	timeout: optional((value, at) => {
		if (typeof value !== "number" || !(value > 0)) {
			fail(at, "must be a positive number");
		}
		return value;
	}),
	async: optional(flag),
	statusMessage: optional(text),
});

const url = matching(/^https?:\/\/./, "must be an http or https address");

const commandEntry = record({
	command: required(text),
	args: optional(list(string)),
	env: optional(mapOf(text, string)),
});

const httpEntry = record({
	type: required(oneOf(["http"])),
	url: required(url),
});

const mcpEntry = (value, at) =>
	(isObject(value) && Object.hasOwn(value, "type") ? httpEntry : commandEntry)(
		value,
		at,
	);

function holdsNull(value) {
	if (value === null) return true;
	return typeof value === "object" && Object.values(value).some(holdsNull);
}

function definitionShape(ctx, targets) {
	// An entry for a target the part never installs to would be ignored without a word.
	const ownTarget = (value, at) => {
		oneOf(TARGET_IDS)(value, at);
		if (!targets.includes(value)) {
			fail(at, `the part does not apply to ${value}`);
		}
		return value;
	};
	const ownTargets = (value, at) => {
		const ids = targetList(TARGET_IDS)(value, at);
		ids.forEach((id, i) => ownTarget(id, `${at}[${i}]`));
		return ids;
	};
	const keyPath = list(text, { min: 1 });
	const setting = record({
		target: required(ownTarget),
		file: required(homeFile(ctx, [".json", ".toml"])),
		path: required(keyPath),
		value: required(json),
	});

	return record({
		id: required(
			matching(/^[a-z0-9-]+$/, "must hold only a-z, 0-9 and hyphens"),
		),
		label: required(text),
		description: required(text),
		recommended: optional(flag, false),
		targets: optional(targetList(TARGET_IDS), TARGET_IDS),
		requires: optional(list(text), []),
		needs: optional(
			list(
				record({
					command: required(text),
					hint: required(text),
					target: optional(ownTarget),
				}),
			),
			[],
		),
		cli: optional(
			record({
				command: required(text),
				package: required(text),
				version: required(argv),
				install: required(argv),
				uninstall: required(argv),
				minVersion: optional(
					matching(/^\d+\.\d+\.\d+$/, "must be a version like 1.2.3"),
				),
			}),
			null,
		),
		skills: optional(
			list(
				record({
					from: required(oneOf(["corpus", "part"])),
					name: required(folderName),
					targets: optional(ownTargets, targets),
				}),
			),
			[],
		),
		skillCommand: optional(
			record({
				run: required((value, at) => {
					if (!argv(value, at).some((item) => item.includes("{target}"))) {
						fail(at, "must hold {target} in one of its items");
					}
					return value;
				}),
				targetNames: optional(mapOf(oneOf(TARGET_IDS), text), {}),
			}),
			null,
		),
		settings: optional(
			list((value, at) => {
				const entry = setting(value, at);
				if (entry.file.endsWith(".toml") && holdsNull(entry.value)) {
					fail(`${at}.value`, "holds null, which TOML cannot express");
				}
				return entry;
			}),
			[],
		),
		lists: optional(
			list(
				record({
					target: required(ownTarget),
					file: required(homeFile(ctx, [".json"])),
					path: required(keyPath),
					add: required(list(json, { min: 1 })),
				}),
			),
			[],
		),
		hooks: optional((value, at) => {
			const hooks = list(
				record({
					event: required(text),
					matcher: optional(string),
					hook: required(hookEntry),
				}),
			)(value, at);
			if (hooks.length && !targets.includes("claude")) {
				fail(at, "the part does not apply to claude, which alone has these");
			}
			return hooks;
		}, []),
		mcp: optional(
			list(
				record({
					target: required(ownTarget),
					name: required(
						matching(
							/^\w[\w-]*$/,
							"must hold only letters, digits, _ and hyphens",
						),
					),
					entry: required(mcpEntry),
				}),
			),
			[],
		),
		rules: optional(
			list(
				record({
					id: required(text),
					category: required(text),
					scope: optional(text, "global"),
					appliesWhen: optional(list(text), []),
					rule: required(ruleText),
					source: optional(text),
					createdAt: optional(text),
					updatedAt: optional(text),
				}),
			),
			[],
		),
		rendersRules: optional(flag, false),
		notes: optional(
			list(record({ text: required(text), target: optional(ownTarget) })),
			[],
		),
	});
}

// The field to report, which must not spell the name out: its own key is left off.
function forbiddenField(value, at = "") {
	const named = (given) => given.toLowerCase().includes(FORBIDDEN);
	if (typeof value === "string") return named(value) ? at : null;
	if (value === null || typeof value !== "object") return null;
	for (const [key, inner] of Object.entries(value)) {
		if (named(key)) return at;
		const field = Array.isArray(value) ? `${at}[${key}]` : member(at, key);
		const found = forbiddenField(inner, field);
		if (found !== null) return found;
	}
	return null;
}

function readDefinitionFile(file) {
	try {
		return JSON.parse(readFileSync(file, "utf8"));
	} catch (error) {
		const problem =
			error instanceof SyntaxError ? "is not valid JSON" : "cannot be read";
		throw new DefinitionError(file, "", `${problem}: ${error.message}`);
	}
}

function checked(file, check) {
	try {
		return check();
	} catch (error) {
		if (!(error instanceof FieldError)) throw error;
		throw new DefinitionError(file, error.field, error.message);
	}
}

const definitionFile = (dir) => join(dir, "part.json");

function loadPart(ctx, dir, source) {
	const file = definitionFile(dir);
	const raw = readDefinitionFile(file);
	return checked(file, () => {
		const forbidden = forbiddenField(raw);
		if (forbidden !== null) {
			fail(
				forbidden,
				"names the dangerous-mode permission prompt setting, which creedify never writes",
			);
		}
		if (!isObject(raw)) fail("", "must hold an object");
		if (source !== "creedify" && Object.hasOwn(raw, "rendersRules")) {
			fail("rendersRules", "is allowed only in creedify's own parts");
		}
		// Read first, because the other fields are checked against it.
		const targets = Object.hasOwn(raw, "targets")
			? targetList(TARGET_IDS)(raw.targets, "targets")
			: TARGET_IDS;
		const part = definitionShape(ctx, targets)(raw, "");
		part.skills.forEach(({ from, name }, i) => {
			const reserved = reservedSkill(name);
			if (reserved) {
				fail(
					`skills[${i}].name`,
					`part "${part.id}" cannot declare the skill "${name}", because ${reserved}`,
				);
			}
			const skill = join(dir, "skills", name, "SKILL.md");
			if (
				from === "part" &&
				!statSync(skill, { throwIfNoEntry: false })?.isFile()
			) {
				fail(`skills[${i}].name`, `there is no skills/${name}/SKILL.md`);
			}
			if (part.skills.findIndex((other) => other.name === name) !== i) {
				fail(`skills[${i}].name`, "is declared twice");
			}
		});
		return { ...part, dir, source };
	});
}

function builtInFolders(ctx) {
	const file = join(ctx.partsDir, "order.json");
	const names = readDefinitionFile(file);
	return checked(file, () => {
		list(folderName)(names, "");
		return names.map((name, i) => {
			const dir = resolve(ctx.partsDir, name);
			if (names.indexOf(name) !== i) fail(`[${i}]`, "is listed twice");
			if (!existsSync(definitionFile(dir))) {
				fail(`[${i}]`, `there is no ${name}/part.json`);
			}
			return dir;
		});
	});
}

function extraFolders(ctx, given) {
	const folder = resolve(ctx.expand(given));
	let names;
	try {
		names = readdirSync(folder);
	} catch (error) {
		const problem =
			error.code === "ENOENT"
				? "the extra parts folder does not exist"
				: `cannot be read: ${error.message}`;
		throw new DefinitionError(folder, "", problem);
	}
	const dirs = names
		.sort()
		.map((name) => join(folder, name))
		.filter((dir) => existsSync(definitionFile(dir)));
	if (!dirs.length) {
		throw new DefinitionError(
			folder,
			"",
			"the extra parts folder holds no part",
		);
	}
	return dirs;
}

// What a part writes, one claim per place. A "key" claim takes all that lies under its path.
function claimsOf(part) {
	return [
		...part.settings.map(({ file, path }, i) => ({
			kind: "key",
			field: `settings[${i}]`,
			file,
			path,
		})),
		...part.lists.flatMap(({ file, path, add }, i) =>
			add.map((entry, j) => ({
				kind: "list",
				field: `lists[${i}].add[${j}]`,
				file,
				path,
				entry,
			})),
		),
		...part.hooks.map(({ event, matcher, hook }, i) => ({
			kind: "hook",
			field: `hooks[${i}]`,
			file: HOOKS_FILE,
			path: ["hooks", event],
			entry: [matcherKey(matcher), hook.command],
		})),
		...part.mcp.map(({ target, name }, i) => ({
			kind: "mcp",
			field: `mcp[${i}]`,
			target,
			entry: name,
		})),
	];
}

function clashes(a, b) {
	if (a.kind === "mcp" || b.kind === "mcp") {
		return a.kind === b.kind && a.target === b.target && a.entry === b.entry;
	}
	// The place written is what counts, whichever target names it and however it is spelled.
	if (foldName(a.file) !== foldName(b.file)) return false;
	const shared = Math.min(a.path.length, b.path.length);
	if (!a.path.slice(0, shared).every((key, i) => key === b.path[i])) {
		return false;
	}
	if (a.kind === "key" || b.kind === "key") return true;
	if (a.path.length !== b.path.length) return true;
	return a.kind === b.kind && isDeepStrictEqual(a.entry, b.entry);
}

function refuseDuplicates(parts) {
	const claimed = [];
	for (const part of parts) {
		for (const claim of claimsOf(part)) {
			const earlier = claimed.find((other) => clashes(other, claim));
			if (earlier) {
				throw new DefinitionError(
					definitionFile(part.dir),
					claim.field,
					`already declared by part "${earlier.part.id}" (${definitionFile(earlier.part.dir)}, ${earlier.field})`,
				);
			}
			claimed.push({ ...claim, part });
		}
	}
}

function checkRequires(parts) {
	const byId = new Map();
	for (const part of parts) {
		const first = byId.get(part.id);
		if (first) {
			throw new DefinitionError(
				definitionFile(part.dir),
				"id",
				`"${part.id}" is already used by ${definitionFile(first.dir)}`,
			);
		}
		byId.set(part.id, part);
	}
	const cleared = new Set();
	const visit = (part, chain) => {
		if (cleared.has(part)) return;
		if (chain.includes(part)) {
			const cycle = [...chain.slice(chain.indexOf(part)), part];
			throw new DefinitionError(
				definitionFile(part.dir),
				"requires",
				`parts require each other: ${cycle.map((p) => p.id).join(" -> ")}`,
			);
		}
		part.requires.forEach((id, i) => {
			const next = byId.get(id);
			if (!next) {
				throw new DefinitionError(
					definitionFile(part.dir),
					`requires[${i}]`,
					`there is no part "${id}"`,
				);
			}
			visit(next, [...chain, part]);
		});
		cleared.add(part);
	};
	for (const part of parts) visit(part, []);
}

export function loadParts(ctx, extraDirs) {
	const parts = [
		...builtInFolders(ctx).map((dir) => loadPart(ctx, dir, "creedify")),
		...extraDirs
			.flatMap((given) => extraFolders(ctx, given))
			.map((dir) => loadPart(ctx, dir, "extra")),
	];
	checkRequires(parts);
	refuseDuplicates(parts);
	return parts;
}
