# Writing a part

A part is a folder with a `part.json`, plus a `skills/` folder if it ships its own skills. `--extra-parts <dir>` loads
every such folder directly inside `<dir>`. **creedify**'s own are in `parts/`.

A part can run commands on your machine, some of them even in a dry run (the version command and `skillCommand`). Load
only folders you trust.

## Fields

| Field          | Required | What it is                                                                                                                                                                                                              |
| -------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`           | yes      | `a-z`, `0-9` and hyphens, unique                                                                                                                                                                                        |
| `label`        | yes      | The checkbox label                                                                                                                                                                                                      |
| `description`  | yes      | Shown after the label                                                                                                                                                                                                   |
| `recommended`  | no       | `true` marks the checkbox "(recommended)"                                                                                                                                                                               |
| `targets`      | no       | Agents it applies to; all three by default                                                                                                                                                                              |
| `requires`     | no       | Ids of parts that are ticked with it                                                                                                                                                                                    |
| `needs`        | no       | Commands that must exist: `command`, `hint`, and `target` to need it for one agent only                                                                                                                                 |
| `cli`          | no       | `command`, `package`, and `version`, `install`, `uninstall` as argument lists; optionally `minVersion` like 1.2.3                                                                                                       |
| `skills`       | no       | `from` (`corpus` for ai-skills, `part` for `skills/<name>/`), `name`, and optionally `targets`                                                                                                                          |
| `skillCommand` | no       | `run`, a command that holds `{target}` and writes to that agent's folder under `HOME`: `.claude/skills/<name>/SKILL.md`, `.codex/skills/…` or `.gemini/config/skills/…`; optionally `targetNames`, which renames agents |
| `settings`     | no       | `target`, `file` (`.json` or `.toml`), `path` (list of keys), `value`                                                                                                                                                   |
| `lists`        | no       | `target`, `file` (`.json`), `path`, `add` (entries)                                                                                                                                                                     |
| `hooks`        | no       | Claude Code hooks: `event`, `hook` (`type`, always `command`, and `command`; optionally `timeout`, `async`, `statusMessage`), and optionally `matcher`                                                                  |
| `mcp`          | no       | `target`, `name`, `entry`: `command` and optionally `args` and `env`, or `type` `"http"` and `url`                                                                                                                      |
| `rules`        | no       | `id`, `category`, `rule`, and optionally `scope`, `appliesWhen`, `source`, `createdAt`, `updatedAt`                                                                                                                     |
| `notes`        | no       | `text`, and optionally `target`; shown in the preview when the part changes something                                                                                                                                   |

## Rules for a definition

- A field that is not listed above stops the run. The message names the file and the place, such as `settings[0]` or a
  line and column, and does not quote what the file holds.
- `part.json` may be a link, unless it leads to a credential file or to a name that the list below rules out. The folder
  you pass to `--extra-parts` may stand anywhere, also in one called `secrets`, but a part folder in it that is itself
  called `secrets` stops the run.
- A value for a `.toml` file is a string, a boolean, a whole number or a list of strings.
- An MCP `name` holds only letters, digits, `_` and hyphens.
- Paths to files are written `~/…` and stay inside the home folder.
- It may not name `~/.claude.json` or a credential file: `auth.json`, `.credentials.json`, SSH keys, `.env`, `.npmrc`,
  `.netrc`, key files, anything in a `secrets` folder or with `credential`, `oauth`, `secret` or `token` in its name.
- It may not name the setting that skips the dangerous-mode permission prompt.
- Two parts may not declare the same key, hook, list entry or MCP name. An MCP server takes all that is under its name
  in the agent's file: no `settings` entry, of the same part or another, may name a key there, such as
  `["mcp_servers", "example-tool", "tools", "search", "approval_mode"]`.
- Two parts may declare the same skill; the later part supplies the copy.
- No part may supply a skill whose name begins with `ai-14all-` or `ai-whisper-`. The first kind is never installed; the
  second comes only from the ai-whisper command, through **creedify**'s own part. In `skills` such a name stops the run.
  When a `skillCommand` writes one, that part fails.
- It holds no secrets.

## A full example

This is also in [`docs/example-parts/`](example-parts/example/part.json):

```json
{
	"id": "example",
	"label": "Example part",
	"description": "A template that uses every field; example-tool does not exist",
	"recommended": false,
	"targets": ["claude", "codex", "antigravity"],
	"requires": ["general-skills"],
	"needs": [{ "command": "example-tool-runtime", "hint": "get it from example.com" }],
	"cli": {
		"command": "example-tool",
		"package": "example-tool",
		"version": ["example-tool", "--version"],
		"install": ["npm", "install", "-g", "example-tool"],
		"uninstall": ["npm", "uninstall", "-g", "example-tool"],
		"minVersion": "1.0.0"
	},
	"skills": [{ "from": "part", "name": "example-skill", "targets": ["claude", "codex"] }],
	"skillCommand": {
		"run": ["example-tool", "skills", "install", "--target", "{target}"],
		"targetNames": { "antigravity": "agy" }
	},
	"settings": [
		{
			"target": "claude",
			"file": "~/.claude/settings.json",
			"path": ["env", "EXAMPLE_TOOL_LOG"],
			"value": "quiet"
		},
		{
			"target": "codex",
			"file": "~/.codex/config.toml",
			"path": ["shell_environment_policy", "inherit"],
			"value": "core"
		}
	],
	"lists": [
		{
			"target": "claude",
			"file": "~/.claude/settings.json",
			"path": ["permissions", "ask"],
			"add": ["Bash(example-tool publish:*)"]
		}
	],
	"hooks": [
		{
			"event": "PostToolUse",
			"matcher": "Edit|Write",
			"hook": { "type": "command", "command": "example-tool check", "timeout": 10 }
		}
	],
	"mcp": [
		{
			"target": "claude",
			"name": "example-tool",
			"entry": { "command": "example-tool", "args": ["mcp"], "env": { "EXAMPLE_TOOL_LOG": "quiet" } }
		},
		{
			"target": "codex",
			"name": "example-tool",
			"entry": { "type": "http", "url": "https://example.com/mcp" }
		}
	],
	"rules": [
		{
			"id": "example-run-checks",
			"category": "testing",
			"rule": "Run example-tool check before you say a change is done."
		}
	],
	"notes": [{ "target": "claude", "text": "The example's hook runs after every edit." }]
}
```

Its names are made up, so a run skips it and says which command is missing. Copy the folder and change the names to make
your own. This shows how it loads:

```sh
./install.sh --extra-parts docs/example-parts --dry-run
```
