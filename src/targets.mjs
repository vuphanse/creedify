import { statSync } from "node:fs";

// `mcp` is the file that holds the agent's MCP servers, and the key they are under.
export const TARGETS = [
	{
		id: "claude",
		label: "Claude Code",
		detect: "~/.claude",
		skillsDir: "~/.claude/skills",
		instructions: "~/.claude/CLAUDE.md",
		mcp: { file: "~/.claude.json", key: "mcpServers" },
	},
	{
		id: "codex",
		label: "Codex",
		detect: "~/.codex",
		skillsDir: "~/.codex/skills",
		instructions: "~/.codex/AGENTS.md",
		mcp: { file: "~/.codex/config.toml", key: "mcp_servers" },
	},
	{
		id: "antigravity",
		label: "Antigravity",
		detect: "~/.gemini/config",
		skillsDir: "~/.gemini/config/skills",
		instructions: "~/.gemini/AGENTS.md",
		mcp: { file: "~/.gemini/config/mcp_config.json", key: "mcpServers" },
	},
];

function isFolder(path) {
	try {
		return statSync(path).isDirectory();
	} catch (error) {
		if (error.code === "ENOENT" || error.code === "ENOTDIR") return false;
		throw error;
	}
}

export function detectTargets(ctx) {
	return TARGETS.filter((target) => isFolder(ctx.expand(target.detect)));
}
