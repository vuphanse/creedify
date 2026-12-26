# FAQ

## What do I need first?

- macOS or Linux, git, and Node 22 or newer from [nodejs.org](https://nodejs.org).
- At least one agent: Claude Code, Codex or Antigravity. Start it once, so that its folder exists (`~/.claude`,
  `~/.codex` or `~/.gemini/config`). **creedify** only shows the agents it finds.
- npm for ai-whisper and ai-cortex, and [Bun](https://bun.sh) for shakespii. Without them, only those parts are skipped.

## Which files does it change?

| Agent       | What **creedify** can change                                                                                         |
| ----------- | -------------------------------------------------------------------------------------------------------------------- |
| Claude Code | `~/.claude/skills/`, `~/.claude/CLAUDE.md`, `~/.claude/settings.json`, MCP entries in `~/.claude.json`               |
| Codex       | `~/.codex/skills/`, `~/.codex/AGENTS.md`, `~/.codex/config.toml`                                                     |
| Antigravity | `~/.gemini/config/skills/`, `~/.gemini/AGENTS.md`, `~/.gemini/config/hooks.json`, `~/.gemini/config/mcp_config.json` |

Before a file is changed, it is copied to `~/.creedify/backups/`. The exception is `~/.claude.json`. It holds account
data, so **creedify** never copies it and changes it only through the `claude mcp` command.

## Will it overwrite my settings or skills?

Not without asking. Where a setting or skill of yours differs from **creedify**'s, you choose which to keep. In a few
cases yours is kept without a question, and the report says so. [Details](details.md#how-your-files-are-changed) lists
them.

## What will I see before it changes anything?

A preview, then a question. Nothing changes until you answer `y`. This one is shortened. The user has an effort level of
their own and kept it:

```text
Changes:
...
General skills (general-skills)
  ~/.claude/skills/shaping-product-goals: copy the skill
  ~/.claude/skills/shaping-specs: copy the skill
  ...
Working setup (working-setup)
  ~/.claude/skills/personal-preferences: copy the skill
  ~/.claude/settings.json
    env.CLAUDE_CODE_SUBAGENT_MODEL: add "opus"
    ...
    permissions.ask: add "Bash(git tag:*)"
    ...
  ~/.claude/CLAUDE.md: add the rules block
Skipped:
  working-setup: ~/.claude/settings.json: effortLevel: kept yours; creedify asks again only when its own value changes
```

The preview cannot list the skills that come with a tool installed by that same run.

To see the preview and stop there, run `./install.sh --dry-run`.

## What is in the six parts?

| Id               | Checkbox label                      | What it puts on your machine                                             | Needs                                              |
| ---------------- | ----------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------- |
| `general-skills` | General skills                      | Seven skills for shaping work, debugging, planning, comments, docs, UI   | nothing                                            |
| `shakespii`      | shakespii (skill linting and evals) | The shakespii CLI and two skills for writing and checking skills         | Bun                                                |
| `ai-whisper`     | ai-whisper (agent workflows)        | The ai-whisper CLI (0.24.0 or newer) and the skills it ships             | npm                                                |
| `ai-cortex`      | ai-cortex (project memory)          | The ai-cortex CLI (0.20.0 or newer), its MCP server, hooks and one rule  | npm; the `claude` command if Claude Code is ticked |
| `phingoo`        | Phingoo (desktop app skills)        | Two skills for the Phingoo app                                           | nothing to install; to use them, the app           |
| `working-setup`  | Working setup                       | Vu's rules, a `personal-preferences` skill and the settings listed below | nothing                                            |

If something a part needs is missing, or you say no to installing or upgrading its tool, the whole part is skipped and
the report says why. **creedify** does not install Node, Bun, the agents or the Phingoo app.

ai-cortex also sets Claude Code's `autoMemoryEnabled` to `false`, because it does that job. Its five hooks run at
session start, before edits, before compaction and at session end.

## What does the working setup change?

It is Vu's own way of working, so read [the rules](../preferences/profiles/personal.json) before you install it. They go
into a marked block in each agent's instruction file. The text around the block is not touched. The settings are:

- **Claude Code:** effort `xhigh` (this raises usage), subagent model `opus`, per-model effort for two models, an empty
  commit attribution, and 11 "ask first" permission rules for tagging, publishing and release scripts.
- **Codex:** model `gpt-6.3-astra` (keep your own if your plan lacks it), reasoning effort `medium`, personality
  `pragmatic`, multi-agent on, JS REPL off, approvals reviewer `user`.

This is Vu's setup without the private parts. A few private skills and rules are left out. So is the option that skips
Claude Code's dangerous-mode permission prompt, which **creedify** never sets.

## How do I remove it?

```sh
./install.sh remove
./install.sh remove ai-cortex
```

The first takes out everything, the second only the part you name. Your earlier values and skills come back, and what
you changed since is left alone. Command line tools stay, and the run prints the commands to uninstall them. Your
backups stay too.

## A run failed or I stopped it. What now?

Run the same command again. It picks up what was not finished.

## Does it need the network?

To install or update, yes, also with `--dry-run`: it fetches the latest
[ai-skills](https://github.com/vuphanse/ai-skills). `remove` works offline.

## Can I delete the clone?

Keep it. You run it again to update or remove. If you move it, run `./install.sh` from the new place.

## Does it touch my credentials?

It never opens credential files such as `auth.json`. But if you keep a token in a settings file or an MCP entry,
`~/.creedify` can hold a copy of it, in the backups or in its record. Only your user can read them.

## What is missing on Antigravity?

It gets the skills, the rules, the ai-cortex server and one session-start hook. It gets no model or effort settings, no
hook before edits, and no history capture. [Details](details.md#antigravity) says why.

## Can I add my own rules or parts?

Yes. For a rule, see [Your own rules](details.md#your-own-rules). For skills, tools and settings, see
[Writing a part](writing-a-part.md).
