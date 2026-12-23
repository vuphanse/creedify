import assert from "node:assert/strict";
import { createBackup } from "../../src/files.mjs";
import { readEntry, restoreEntry, writeEntry } from "../../src/mcp.mjs";
import { openRecord } from "../../src/record.mjs";
import { sandbox } from "./sandbox.mjs";

export const TOKEN = "tk-SECRET-123";
export const CONFIG = ".codex/config.toml";
export const AGY = ".gemini/config/mcp_config.json";
export const CLAUDE = ".claude.json";
export const STATE = ".creedify/state.json";

export const OURS = { command: "ai-cortex", args: ["mcp"] };
export const HTTP = { type: "http", url: "https://example.com/mcp" };
export const THEIRS = {
	command: "old-tool",
	args: ["serve", "--port", "7001"],
	env: { API_KEY: TOKEN },
};

export function box({ env } = {}) {
	const s = sandbox({ targets: ["claude", "codex", "antigravity"] });
	Object.assign(s.env, env);
	const ctx = s.context();
	const open = () => ({
		store: openRecord(ctx),
		backup: createBackup(ctx),
		part: "ai-cortex",
	});
	const write = (target, name, entry) =>
		writeEntry(ctx, open(), target, name, entry);
	const restore = (target, name, prior) =>
		restoreEntry(ctx, open(), target, name, prior);
	const read = (target, name) => readEntry(ctx, target, name);
	const items = () => openRecord(ctx).data.items;
	return { s, ctx, open, write, restore, read, items };
}

export const claudeFile = (s, mcpServers) =>
	s.write(CLAUDE, JSON.stringify({ mcpServers }));
export const servers = (s) => s.json(CLAUDE).mcpServers;
export const argsOf = (s) => s.calls("claude").map((call) => call.args);
export const noToken = (value) =>
	assert.ok(!JSON.stringify(value).includes(TOKEN));
export const found = (value) => ({ present: true, value });

export function thrown(work) {
	let caught;
	assert.throws(work, (error) => {
		caught = error;
		return true;
	});
	return caught.message;
}
