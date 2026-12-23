import { statSync } from "node:fs";

export const TARGETS = [
	{
		id: "claude",
		label: "Claude Code",
		detect: "~/.claude",
		skillsDir: "~/.claude/skills",
		instructions: "~/.claude/CLAUDE.md",
	},
	{
		id: "codex",
		label: "Codex",
		detect: "~/.codex",
		skillsDir: "~/.codex/skills",
		instructions: "~/.codex/AGENTS.md",
	},
	{
		id: "antigravity",
		label: "Antigravity",
		detect: "~/.gemini/config",
		skillsDir: "~/.gemini/config/skills",
		instructions: "~/.gemini/AGENTS.md",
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
