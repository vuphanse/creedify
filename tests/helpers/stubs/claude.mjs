import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	boxPaths,
	fail,
	readSettings,
	stateCopy,
	unsupported,
} from "./box.mjs";

// The released command drops keys it does not know and gives a stdio entry an empty argument list.
function stored(entry) {
	const { type, command, args, env, url, headers } = entry;
	if (url) return { type, url, ...(headers && { headers }) };
	return {
		...(type && { type }),
		command,
		args: args ?? [],
		...(env && { env }),
	};
}

function readEntry(text, fromStdin) {
	if (!fromStdin) return JSON.parse(text);
	if (process.env.CLAUDECODE) {
		fail(
			"Reading the JSON from stdin is refused inside a Claude Code session, because its permission prompt would not show the server. Run the command outside the session.",
		);
		return null;
	}
	return JSON.parse(text);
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
	// "{json}" in the message stands for what was received, as a command might echo it.
	const failure = readSettings(root).claudeFailures?.[call];
	if (failure !== undefined) {
		return fail(failure.replace("{json}", given || ""));
	}

	const file = join(process.env.HOME, ".claude.json");
	const config = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
	const servers = (config.mcpServers ??= {});
	if (add) {
		if (name in servers) {
			return fail(`MCP server ${name} already exists in user config`);
		}
		const entry = readEntry(given, fromStdin);
		if (!entry) return;
		servers[name] = stored(entry);
	} else {
		if (!(name in servers)) {
			return fail(`No MCP server named "${name}" in user scope`);
		}
		delete servers[name];
	}
	writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
}
