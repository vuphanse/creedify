// Which names mark a file that may hold a credential. Nothing is opened to tell.
import { resolve, sep } from "node:path";
import { realPath } from "./context.mjs";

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

// macOS takes more than case variants for one name, "ſ" for "s" among them.
// Lowercasing first is what turns "ẞ" into "ss".
export const foldName = (name) =>
	name.normalize("NFKD").toLowerCase().toUpperCase().toLowerCase();

const foldedNames = (path) =>
	resolve(path).split(sep).filter(Boolean).map(foldName);

// Whether a folded file name is one that credentials are kept under, whatever its extension.
const isCredentialName = (name) =>
	PROTECTED_NAMES.includes(name) ||
	KEY_EXTENSIONS.some((extension) => name.endsWith(extension)) ||
	name === ".env" ||
	(name.startsWith(".env.") && !ENV_EXAMPLES.includes(name));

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
// `below` is a folder that the user chose for such files, wherever it stands.
export function isProtectedPath(ctx, path, below) {
	const names = foldedNames(path);
	// How many names lead to `folder`, when the path does. A resolved path leads through the real
	// folder, which may differ from the one given.
	const depthOf = (folder) =>
		[folder, realPath(folder)]
			.map(foldedNames)
			.find((folders) => folders.every((name, i) => name === names[i]))?.length;
	const home = depthOf(ctx.home);
	// The folders that lead there say nothing about the files in it.
	const start = (below && depthOf(below)) ?? home ?? 0;
	const folders = names.slice(start);
	const name = folders.pop() ?? "";
	return (
		isCredentialName(name) ||
		hasProtectedWord(name) ||
		folders.includes(PROTECTED_FOLDER) ||
		(names.length - 1 === home && name === CLAUDE_FILE)
	);
}
