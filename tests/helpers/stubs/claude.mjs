import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	boxPaths,
	fail,
	readSettings,
	stateCopy,
	unsupported,
} from "./box.mjs";

const REMOTE = ["type", "url", "headers", "timeout"];
// The fields the released command (2.1.354) stores for each type; it drops every other.
const STORED = {
	stdio: ["type", "command", "args", "env", "timeout", "alwaysLoad"],
	http: [...REMOTE, "headersHelper", "oauth", "alwaysLoad", "discoveryCache"],
	sse: REMOTE,
	ws: REMOTE,
};
const STORED_IN_OAUTH = [
	"clientId",
	"callbackPort",
	"authServerMetadataUrl",
	"scopes",
];

const pick = (object, fields) =>
	Object.fromEntries(
		Object.entries(object).filter(([field]) => fields.includes(field)),
	);

// Null for an entry the command would not take.
function stored(entry) {
	const given = entry.type ?? "stdio";
	const type = given === "streamable-http" ? "http" : given;
	if (!Object.hasOwn(STORED, type)) return null;
	if (!(type === "stdio" ? entry.command : entry.url)) return null;
	const kept = pick(entry, STORED[type]);
	if (kept.oauth) kept.oauth = pick(kept.oauth, STORED_IN_OAUTH);
	if (entry.type !== undefined) kept.type = type;
	if (type === "stdio") kept.args ??= [];
	return kept;
}

function readEntry(text, fromStdin) {
	if (fromStdin && process.env.CLAUDECODE) {
		fail(
			"Reading the JSON from stdin is refused inside a Claude Code session, because its permission prompt would not show the server. Run the command outside the session.",
		);
		return null;
	}
	const entry = stored(JSON.parse(text));
	if (!entry) fail("Invalid MCP server configuration");
	return entry;
}

// What the record held when the command was called.
function keepState(root, call) {
	const state = join(process.env.HOME, ".creedify", "state.json");
	const copy = stateCopy(root, call);
	rmSync(copy, { force: true });
	if (existsSync(state)) writeFileSync(copy, readFileSync(state));
}

const callNumber = (root) =>
	readFileSync(boxPaths(root).calls, "utf8")
		.split("\n")
		.filter((line) => line && JSON.parse(line).cmd === "claude").length;

export default function claude(args, root) {
	const call = callNumber(root);
	keepState(root, call);

	const [group, action, scopeFlag, scope, name, json] = args;
	const add = action === "add-json" && args.length === 6;
	const remove = action === "remove" && args.length === 5;
	if (group !== "mcp" || scopeFlag !== "-s" || scope !== "user") {
		return unsupported("claude", args);
	}
	if (!add && !remove) return unsupported("claude", args);

	const fromStdin = json === "-";
	const given = add && (fromStdin ? readFileSync(0, "utf8") : json);
	const file = join(process.env.HOME, ".claude.json");
	const failure = readSettings(root).claudeFailures?.[call];
	if (failure) {
		// "{json}" in the message stands for what was received, as a command might echo it.
		fail(failure.message.replace("{json}", given || ""), failure.code);
		if (failure.breaks) writeFileSync(file, "{");
		if (!failure.applies) return;
	}

	const config = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
	const servers = (config.mcpServers ??= {});
	if (add) {
		if (name in servers) {
			return fail(`MCP server ${name} already exists in user config`);
		}
		const entry = readEntry(given, fromStdin && !failure);
		if (!entry) return;
		servers[name] = entry;
	} else {
		if (!(name in servers)) {
			return fail(`No MCP server named "${name}" in user scope`);
		}
		delete servers[name];
	}
	writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
}
