// A home folder in which all three agents have been used for a while, for the real parts to be
// installed into.
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isInside } from "./bundle-cases.mjs";
import { CONFIG, SETTINGS } from "./install.mjs";
import { sandbox } from "./sandbox.mjs";

export const AGENTS = ["claude", "codex", "antigravity"];

export const SEVEN = [
	"shaping-product-goals",
	"shaping-specs",
	"diagnosing-bugs",
	"writing-implementation-plans",
	"anti-slop-comments",
	"repo-docs-maker",
	"mobile-design",
];

export const SKILL_FOLDERS = {
	claude: ".claude/skills",
	codex: ".codex/skills",
	antigravity: ".gemini/config/skills",
};

export const INSTRUCTIONS = {
	claude: ".claude/CLAUDE.md",
	codex: ".codex/AGENTS.md",
	antigravity: ".gemini/AGENTS.md",
};

export const HOOKS = ".gemini/config/hooks.json";
export const MCP_CONFIG = ".gemini/config/mcp_config.json";
export const CREDENTIALS = [".codex/auth.json", ".claude/.credentials.json"];
export const SUPERPOWERS = [
	".claude/plugins",
	".codex/superpowers",
	".agents/skills",
];
// In ~/.claude.json, in its account data and in an MCP entry that no part declares.
export const ACCOUNT_MARKERS = [
	"mark-account-address",
	"mark-account-id",
	"mark-other-entry-token",
];

export const realSandbox = (options) =>
	sandbox({ parts: "real", targets: AGENTS, ...options });

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const skill = (name, text) => `---\nname: ${name}\n---\n\n${text}\n`;
const ownHook = (command, matcher) => ({
	...(matcher !== undefined && { matcher }),
	hooks: [{ type: "command", command }],
});

const FILES = {
	[SETTINGS]: json({
		model: "sonnet",
		env: { OWN_FLAG: "1" },
		permissions: {
			allow: ["Bash(ls:*)"],
			ask: ["Bash(rm:*)"],
			deny: ["Read(./.env)"],
		},
		hooks: {
			SessionStart: [ownHook("echo own session start")],
			PreToolUse: [ownHook("own-lint", "Edit|Write|MultiEdit")],
			Stop: [ownHook("own-bell")],
		},
		enabledPlugins: { "superpowers@claude-plugins-official": true },
		extraKnownMarketplaces: {
			"claude-plugins-official": {
				source: { source: "github", repo: "example/marketplace" },
			},
		},
	}),
	[CONFIG]: `# my own settings
sandbox_mode = "workspace-write" # keep this

[features]
web_search_request = true

[mcp_servers.own]
command = "own-server"
args = ["serve"]

[plugins."superpowers@openai-curated"]
enabled = true
`,
	[INSTRUCTIONS.claude]: "# Mine\n\nAlways answer in English.\n",
	[INSTRUCTIONS.codex]: "Use pnpm here.\n\n\n",
	[INSTRUCTIONS.antigravity]: "Ask before deleting.",
	[HOOKS]: json({
		"own-hook": { SessionStart: [ownHook("echo own antigravity")] },
	}),
	[MCP_CONFIG]: json({ mcpServers: { own: { command: "own-server" } } }),
	".claude.json": json({
		oauthAccount: {
			emailAddress: `${ACCOUNT_MARKERS[0]}@example.com`,
			accountUuid: ACCOUNT_MARKERS[1],
		},
		mcpServers: {
			own: { command: "own-server", env: { TOKEN: ACCOUNT_MARKERS[2] } },
		},
	}),
	...Object.fromEntries(
		AGENTS.map((agent) => [
			`${SKILL_FOLDERS[agent]}/my-notes/SKILL.md`,
			skill("my-notes", `notes for ${agent}`),
		]),
	),
	[`${SKILL_FOLDERS.codex}/shaping-specs/SKILL.md`]: skill(
		"shaping-specs",
		"my own way",
	),
	".claude/plugins/installed_plugins.json": json({
		plugins: { "superpowers@claude-plugins-official": [{ version: "5.0.0" }] },
	}),
	".claude/plugins/cache/superpowers/skills/brainstorming/SKILL.md": skill(
		"brainstorming",
		"from the plugin",
	),
	".codex/superpowers/skills/brainstorming/SKILL.md": skill(
		"brainstorming",
		"from the plugin",
	),
	".creedify/local-docs/demo/plans/plan.md": "# A plan of mine\n",
	".creedify/preferences.local.json": json({
		selectedProfile: "personal",
		preferences: {
			hard: [
				{
					id: "own-rule",
					category: "workflow",
					scope: "global",
					rule: "Mark-own-rule: ship on weekdays.",
				},
			],
		},
	}),
};

function writeIn(folder, rel, text, mode) {
	const file = join(folder, rel);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text, { mode });
}

// Accepts a call that fetches the corpus: its clone into a folder outside home, and what git then
// does in that folder.
export function corpusFetch(s) {
	const cloned = new Set();
	return ({ cmd, args }) => {
		if (cmd !== "git") return false;
		let rest = args;
		while (rest[0] === "-c") rest = rest.slice(2);
		if (rest.join(" ") === "rev-parse --local-env-vars") return true;
		if (rest[0] === "clone") {
			const [address, folder] = rest.slice(-2);
			if (address !== s.corpus.url || isInside(folder, s.home)) return false;
			cloned.add(folder);
			return true;
		}
		if (rest[0] !== "-C" || !cloned.has(rest[1])) return false;
		return ["reset --quiet --hard", "rev-parse HEAD"].includes(
			rest.slice(2).join(" "),
		);
	};
}

let template;

// Built once for the test process and copied into each sandbox.
function makeTemplate() {
	const dir = mkdtempSync(join(tmpdir(), "l-"));
	for (const [rel, text] of Object.entries(FILES)) writeIn(dir, rel, text);
	mkdirSync(join(dir, ".agents", "skills"), { recursive: true });
	symlinkSync(
		"../../.codex/superpowers/skills",
		join(dir, ".agents", "skills", "superpowers"),
	);
	return dir;
}

export function livedInHome(s) {
	template ??= makeTemplate();
	cpSync(template, s.home, { recursive: true, verbatimSymlinks: true });
	// Written here, because a file that nobody may read cannot be copied.
	for (const rel of CREDENTIALS)
		writeIn(s.home, rel, '{"token":"mark-x"}', 0o000);
	return s;
}
