import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fail, unsupported } from "./box.mjs";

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

function readEntry(json) {
	if (json !== "-") return JSON.parse(json);
	if (process.env.CLAUDECODE) {
		fail(
			"Reading the JSON from stdin is refused inside a Claude Code session, because its permission prompt would not show the server. Run the command outside the session.",
		);
		return null;
	}
	return JSON.parse(readFileSync(0, "utf8"));
}

export default function claude(args) {
	const [group, action, scopeFlag, scope, name, json] = args;
	const add = action === "add-json" && args.length === 6;
	const remove = action === "remove" && args.length === 5;
	if (group !== "mcp" || scopeFlag !== "-s" || scope !== "user") {
		return unsupported("claude", args);
	}
	if (!add && !remove) return unsupported("claude", args);

	const file = join(process.env.HOME, ".claude.json");
	const config = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
	const servers = (config.mcpServers ??= {});
	if (add) {
		if (name in servers) {
			return fail(`MCP server ${name} already exists in user config`);
		}
		const entry = readEntry(json);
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
