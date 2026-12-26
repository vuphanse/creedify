# creedify

creedify sets up Claude Code, Codex and Antigravity on macOS or Linux with a set of agent skills, the tools they call
and, if you want it, the author's working rules and model settings. You clone it, run `./install.sh` and tick what you
want.

It works on your agents' own files:

| Agent       | What creedify can change                                                                                             |
| ----------- | -------------------------------------------------------------------------------------------------------------------- |
| Claude Code | `~/.claude/skills/`, `~/.claude/CLAUDE.md`, `~/.claude/settings.json`, MCP entries in `~/.claude.json`               |
| Codex       | `~/.codex/skills/`, `~/.codex/AGENTS.md`, `~/.codex/config.toml`                                                     |
| Antigravity | `~/.gemini/config/skills/`, `~/.gemini/AGENTS.md`, `~/.gemini/config/hooks.json`, `~/.gemini/config/mcp_config.json` |

- You see every change before it is made, and nothing is changed until you say yes.
- Settings are merged, not replaced. Where you already have a different value, you are asked, or yours is left as it is.
- A skill folder you already have is not replaced without a question.
- Files are copied to `~/.creedify/backups/` before they are changed. `~/.claude.json` is the exception.
- `./install.sh remove` takes out what creedify put in.

## Run it

You need Node 22 or newer, git, and at least one of the three agents, started once so that its folder exists
(`~/.claude`, `~/.codex` or `~/.gemini/config`).

```sh
git clone https://github.com/vuphanse/creedify.git
cd creedify
./install.sh
```

No `npm install` is needed. Keep the clone: it is what you run again to update or remove.

1. Two lists appear: agents, then parts. Everything is ticked the first time. Arrows move, space ticks, enter accepts.
2. If a ticked part needs a command line tool that is missing or too old, you are asked before it is installed.
3. Where something of yours differs from creedify's, you are asked which to keep. Some things are left as they are
   without a question; see [How your files are changed](#how-your-files-are-changed).
4. A preview lists each file, key, skill and command. Answer `y` to apply it. Ctrl+C stops without applying. One thing
   it cannot list: the skills that come with a tool installed by this same run.
5. A report says what was done, what was skipped and why.

To see the preview and change nothing:

```sh
./install.sh --dry-run
```

Every install run, `--dry-run` included, needs the network: it fetches the latest
[ai-skills](https://github.com/vuphanse/ai-skills) with git into a temporary folder. `CREEDIFY_SKILLS_REPO` names
another repository to fetch instead.

## Undo

To remove everything creedify installed:

```sh
./install.sh remove
```

To remove only the parts you name:

```sh
./install.sh remove ai-cortex
```

To see what a removal would do and change nothing:

```sh
./install.sh remove --dry-run
```

`remove` works without the network. It puts back the values creedify replaced, deletes the skills it installed, restores
from the backups the skill folders you let it replace, and leaves whatever you changed since, saying so. What was already
there and identical stays. It does not uninstall command line tools; it prints the commands that would.

Leave your agents' folders where they are while a prompt is open: do not move, replace or link them until the run is
done. creedify applies the preview as shown and does not work out again which folder is whose, so a skill you had before
can end up in another agent's folder. A skill that no longer matches the preview is left as it is, and the run says to
repeat the command. The skill folders you let creedify replace are in `~/.creedify/backups/` in any case.

A file, object or table that creedify made goes with the last thing in it. These stay, because they can be yours:

- one that you emptied yourself, also by deleting creedify's value from it, or that you made again empty;
- a file with anything else in it, be it only a byte order mark (blank lines do not count in settings files);
- the one or two line breaks that creedify put above the rules block, once you have changed the text above it.

Where a part goes and the rules block stays, the block is written again without the part's rules, and brought up to date
if it was behind. A block you edited is left alone, and the rules to take out of it by hand are named.

A rules block that you edited also stays in its file when its own part goes, or when you untick its agent, and creedify
remembers that it is there. If the part comes back, the block is still yours: you are asked about it, and `--yes` keeps
it. If you undo the edit, `remove` takes the block out. Once `remove` has taken out everything, nothing is remembered:
the next install then replaces a block that stayed in a file, and the backup holds your version.

It keeps `~/.creedify/backups/`, `~/.creedify/local-docs/` and `~/.creedify/preferences.local.json`. If you want a file
exactly as it was before a run, copy it back from `~/.creedify/backups/<timestamp>/`, where it has the same path as
under your home folder.

If you had your own Claude Code MCP entry under a name creedify used, run `remove` in an ordinary terminal, outside a
Claude Code session. Claude Code refuses to take the entry back from inside one.

A table under one of creedify's servers in `~/.codex/config.toml`, such as `[mcp_servers.ai-cortex.tools.recall_memory]`
with the approval of one tool, is yours. An update leaves it alone. `remove`, or unticking the part or Codex, then leaves
the server too, because Codex cannot read the one without the other, and names the table. To be rid of both, delete
`[mcp_servers.ai-cortex]` and every table under it by hand. If the server was yours before creedify, your version comes
back and the table stays with it.

If Claude Code is no longer on the machine, `remove` cannot take its MCP entry out, because creedify never edits
`~/.claude.json` itself. The report names the entry. Delete it from `mcpServers` in that file by hand, or put your own
earlier entry back where the report says so, and run `remove` again.

If another installed part requires the one you name, `remove` stops and tells you which to name with it.

## The six parts

| Id               | Checkbox label                      | What it puts on your machine                                              | Needs                                              |
| ---------------- | ----------------------------------- | ------------------------------------------------------------------------- | -------------------------------------------------- |
| `general-skills` | General skills                      | Seven skills for shaping work, debugging, planning, comments, docs, UI    | nothing                                            |
| `shakespii`      | shakespii (skill linting and evals) | The shakespii CLI and two skills for writing and checking skills          | Bun                                                |
| `ai-whisper`     | ai-whisper (agent workflows)        | The ai-whisper CLI (0.24.0 or newer) and the skills it ships              | npm                                                |
| `ai-cortex`      | ai-cortex (project memory)          | The ai-cortex CLI (0.20.0 or newer), its MCP server, hooks and one rule   | npm; the `claude` command if Claude Code is ticked |
| `phingoo`        | Phingoo (desktop app skills)        | Two skills for the Phingoo app                                            | nothing to install; to use them, the app           |
| `working-setup`  | The author's working setup          | The author's rules, a `personal-preferences` skill and the settings below | nothing                                            |

A part is skipped whole when a command it needs is missing, or when its command line tool is missing or too old and you
do not let creedify install it. The report says what is missing. The Phingoo app, from phingoo.app, is not checked: the
two skills are installed without it, so untick the part if you do not use the app. creedify does not install Node, Bun or
desktop apps, does not sign you in, and does not touch the superpowers plugin.

**ai-cortex** adds five hooks to `~/.claude/settings.json`: two at session start, one before edits, and one each before
compaction and at session end, which capture the session's history for ai-cortex. It also sets `autoMemoryEnabled` to
`false`, because ai-cortex does that job.

**working-setup** is one person's way of working. Read `preferences/profiles/personal.json` first: it is what your agents
will be told. The rules go into a marked block in each agent's instruction file; text outside the block is not touched.
The settings are:

- Claude Code: effort `xhigh` (this raises usage), subagent model `opus`, per-model effort for two models, an empty
  commit attribution, and 11 "ask first" permission rules for tagging, publishing and release scripts.
- Codex: model `gpt-6.3-astra` (keep your own if your plan lacks it), reasoning effort `medium`, personality
  `pragmatic`, multi-agent on, JS REPL off, approvals reviewer `user`.

creedify never sets the option that skips Claude Code's dangerous-mode permission prompt.

## Running it again

To update, run `git pull` in the clone and then `./install.sh`. When there is nothing to do it says
`Nothing to change.`

- The lists tick what is installed, what you chose earlier and is not finished, and parts that are new.
- Every ticked part goes on every ticked agent. A plain run, `--yes` included, therefore also spreads a part that you gave
  to one agent with `--parts` and `--targets`. To keep it on that agent alone, name both again.
- Unticking a part or an agent removes it. The preview shows the removal.
- What creedify installed and you left alone is updated without a question, and what a part no longer contains is
  removed, `--yes` included.
- "Keep yours" is remembered until creedify's value changes or the part leaves that agent, and listed as "kept earlier".
  For a rules block it is remembered also after the part has left, until `remove` has taken out everything. A skipped
  skill is asked about every time.
- A rules block that creedify has no record of may hold an edit of yours, so you are asked about it, and `--yes` keeps
  it. A `remove` of everything leaves it in its file and names it, unless its text is from before creedify. Without a
  question creedify replaces only a block that was there before it wrote its first one, and that only while you have not
  answered "keep yours" about that file.
- A value you deleted is asked about again, and stays deleted under `--yes`.
- What failed, was skipped for a missing need or was cut off is finished by running again. A run that was killed half way
  is settled by the next run. If creedify's value has changed by then, or you have said no since, you are asked again
  before it replaces something of yours.
- A part whose tool you declined, or that you unticked or removed, is no longer ticked. With `--targets`, unticking
  counts only for the agents you name.
- Once `remove` has taken out everything, creedify's record is gone and the next run starts over, with every part ticked,
  the ones you removed or declined included.
- Unticking an agent also takes it off parts that are not finished yet, including parts of an extra folder that you did
  not name this time.
- A part from an extra folder stays installed when you run without the folder. Name the folder again to update or finish
  it; `remove <id>` works without it.
- A skill that several parts supply stays when one of them goes, and the copy of the last one in the list that is left
  takes its place. `remove` has only the last fetched skills at hand. Where that copy would have to come from elsewhere,
  it puts back the skill you had there before creedify, and the next run asks before it replaces that one. If you had
  none, it deletes the skill and names what brings the copy back. Until then no earlier part puts its own there.
- If one agent's skills folder is a link to another's, both use one copy of a skill. Where two parts supply it, a run of
  the later part in the list puts its copy there, and a run of the earlier part leaves that copy alone. The skill stays
  until the last part that supplies it is gone from both.
- If an agent's path leads to another skills folder later, a skill you had goes back into the folder that it came from.
  creedify knows that folder by its path or, after you moved it, by the folder itself. Where it cannot tell whose folder
  it is, as with a copy of one, it compares what you had in every folder on record. If that differs, `remove` deletes
  creedify's copy, puts nothing back and names the backup, also where each agent reads a copy of its own folder. If the
  skill is on record for one folder only, or you had the same in all, it is put back, so a copy of the folder can get it.
- A folder that no agent reads any more, or only one without the part, stays as it is and is named where it can still be
  found. In a folder where creedify never installed, a skill of the same name is yours, so you are asked before it is
  replaced. Only an exact copy of what creedify installed counts as creedify's there, once the folder it was installed in
  is gone from its place: `remove` treats it like one in a copied folder.
- A part's rules appear only where the working-setup block is installed; the run names the agents that lack it.
  creedify keeps the rules on record and writes them once the block is there, those of a part with nothing else too.
- With `--targets`, a part's rules change only for the agents you name. Another agent keeps the ones it has, in their
  order, whatever writes its block meanwhile, until a run covers it. Agents that share one block get the new ones
  together.
- The rules stand in the order of the parts in the list. Where two parts have a rule with the same id, the block shows
  that of the later part. A part from a folder that you did not name this time keeps its place.
- If one agent's instruction file is a link to another's, both share one block with the rules of both. It stays until the
  last of them goes.
- If an instruction file becomes a link, stops being one, or its link leads elsewhere after creedify wrote the block,
  creedify touches neither the file it wrote to nor the one your agent reads now, also with `--yes` and in `remove`, and
  names both. Another agent that reads one of the two waits as well. Put the path back as it was, or delete the block by
  hand in each of the two files that has one, then run `./install.sh remove working-setup` and
  `./install.sh --parts working-setup`. Everything else in a run goes on.
- A setting or skill that moves to another part stays where it is; the preview says only the record changes.
- When a part is new, changed or in another place of the list in a way that changes none of your files, such as a rule
  while no block is installed, the preview says that only the record changes and names the part. A new place counts only
  for an agent that has both of the parts that changed places.
- If you move the clone, run `./install.sh` from its new place.

## Options

```text
./install.sh [--parts <ids>] [--targets <ids>] [--extra-parts <dir>] [--yes] [--install-clis] [--dry-run]
./install.sh remove [<part ids>] [--yes] [--dry-run]
```

| Flag                  | What it does                                                                                   |
| --------------------- | ---------------------------------------------------------------------------------------------- |
| `--parts <ids>`       | Install or update these parts, separated by commas, and leave the others alone                 |
| `--targets <ids>`     | Set up these agents: `claude`, `codex`, `antigravity`                                          |
| `--extra-parts <dir>` | Also load the parts in this folder                                                             |
| `--yes`               | Ask nothing. Accepts the preview and leaves your things alone wherever there would be a choice |
| `--install-clis`      | Answer yes to installing or upgrading the command line tools                                   |
| `--dry-run`           | Stop after the preview                                                                         |

With `--yes`, a skill folder or value of yours that differs is kept, a part whose tool is missing or too old is skipped
(add `--install-clis` to allow the install), nothing is unticked, and the report names each thing it left. Without a
terminal, `--yes` is required.

`--yes` also accepts the ticks the lists would start with. Without `--parts`, a first run, or the first run after
`./install.sh remove` took out everything, therefore installs all six parts for every agent found, the author's rules and
settings included (a part whose tool is missing is still skipped). If you unticked everything instead, creedify remembers
that, and `--yes` ends with "no part is ticked" and exit code 1. Name the parts you want:

```sh
./install.sh --parts general-skills --targets claude --yes
```

| Exit code | Meaning                                                                                        |
| --------- | ---------------------------------------------------------------------------------------------- |
| 0         | Done. Skipped items count as done.                                                             |
| 1         | Something failed, nothing was ticked, or no agent was found                                    |
| 2         | Wrong usage: an unknown flag or id, an agent that is not set up, or no terminal and no `--yes` |
| 130       | Stopped with Ctrl+C                                                                            |

When one part fails, the others are still applied. When the skills cannot be fetched, a part definition is wrong or
another creedify run is making its changes, nothing is applied.

`CLAUDE_CONFIG_DIR` and `CODEX_HOME` are ignored, with a warning: creedify works on `~/.claude` and `~/.codex`.

## How your files are changed

- Only the keys, list entries, hooks and MCP entries that a ticked part declares are added or changed.
- A different value of yours brings a question: keep yours or take creedify's. A differing MCP entry, or a hook that
  creedify installed and you changed, is asked about in the same way.
- These are left as they are without a question, and the run names them:
  - a hook of your own with the same command as one of creedify's, in the same place, and a Claude Code MCP entry with
    fields that `claude mcp add-json` cannot store; change them by hand if you want creedify's;
  - a skill folder in which you keep a credential file; move the file or the folder away to get creedify's copy;
  - a folder with the name of a skill that comes with a tool installed by this same run; the next run asks about it.
- Hooks and permission rules are added to your lists. Nothing is reordered, dropped or added twice.
- Comments and unrelated tables in `config.toml` are kept, also a comment that you add to a value or MCP server of
  creedify's. When its line goes, the comment gets a line of its own.
- A comment inside a list or an inline table in `config.toml` cannot stay without it, so it counts as a change of yours:
  you are asked before an update replaces the value, and `remove` leaves it and says so.
- The comments in a value or MCP server of your own that you let creedify replace are gone from `config.toml` until
  `remove` brings them back, or an update whose value is the same as yours was: that one writes yours as you had it.
- Before a file is changed, or a skill folder replaced or removed, it is copied to `~/.creedify/backups/<timestamp>/`.
- `~/.claude.json` holds account data, so it is never copied. creedify reads only the MCP entry it is about to write,
  records what was there and changes it with `claude mcp`.

creedify stops a part, and says why, rather than change:

- a settings file that is not valid JSON or TOML, is not UTF-8, or holds the same JSON key twice or a number that cannot
  be written back exactly;
- a TOML key that sits inside an inline table, an array of tables or a table set by dotted keys
  (`features.web_search = true`);
- a credential file, under its own name or another, be it a link or a hard link.

If a `part.json`, or creedify's own record or lock, turns out to be such a file, the whole run stops. It is not read.

## What `~/.creedify` holds

```text
~/.creedify/
  state.json               the record of what creedify put on the machine
  backups/<timestamp>/     files and skill folders as they were before a run
  cache/ai-skills/         the last fetched skills
  repo -> your clone       a link, used by the memorize command and the Antigravity hook
  preferences.local.json   your own rules, once you save one
  local-docs/              where the author's rules tell agents to write specs and plans
```

`state.json` can hold tokens from MCP entries you had. `backups/` holds whole files, so also any token you keep in
`config.toml` or under `env` in `settings.json`. Only your user can read them. When `./install.sh remove` has taken out
everything, it also deletes `state.json`, `cache/` and the link; unticking everything keeps them.

creedify never deletes the backups. `remove` needs them: a skill folder of yours that creedify replaced is put back from
there, and if its backup is gone, `remove` deletes creedify's copy and yours is lost. If you edited creedify's copy,
`remove` leaves it, and your original is only in the backups, at the path the report names. Delete backups only once your
folders are back, or when you no longer want the old ones.

If something that is not a link is already at `~/.creedify/repo`, it is left alone, and the memorize command and the
Antigravity hook do not work. A link there is replaced.

## Antigravity

Antigravity gets the skills of every ticked part, the rules block in `~/.gemini/AGENTS.md`, the ai-cortex MCP entry and
one session-start hook. It gets no model or effort settings.

It lacks two kinds of ai-cortex hook. Its hook before a tool call cannot add context, so there is no edit-time memory
hook. It has no event before compaction or at session end, so history is not captured. The session-start hook runs `node`
and `ai-cortex` from the PATH that Antigravity gives its hooks.

The Phingoo app does not register its MCP entry with Antigravity, so the two Phingoo skills have no server to talk to
there unless you add it. The app registers it for Claude Code and Codex.

## Your own rules

With working-setup installed, this adds a rule of yours to `~/.creedify/preferences.local.json` and writes the blocks
again. The `personal-preferences` skill tells your agents to use it.

```sh
node ~/.creedify/repo/scripts/memorize-preference.mjs \
  --kind hard --id keep-commits-small --category git \
  --rule "Keep each commit to one change."
```

It updates only blocks that are installed. It does not overwrite a block you edited or put back one you deleted; run
`./install.sh` to settle that. While another creedify run is making its changes it waits up to five seconds, and then
says that nothing was saved. If that run removes creedify, the rule is saved and no block is written.

If you edit `preferences.local.json` by hand, `node ~/.creedify/repo/scripts/render-preferences.mjs` writes the blocks
again without adding a rule. Where creedify installed them it works like the memorize command: it updates the installed
blocks alone, with the rules that each installed part has there, and leaves one you edited or deleted. Once creedify has
written a block, both commands write none where none of its own is installed any more; if one of yours stayed, they say
which file it is in and how to get creedify's again. Where creedify has never written a block, run it from the clone to
write one for every agent it finds; `./install.sh remove` does not take those out. It waits for another creedify run in
the same way, and writes nothing if the wait ends or if that run takes out the blocks.

When one agent's file cannot be updated, such as one with a broken BEGIN or END line, or one whose path leads to another
file since creedify wrote the block, both commands still update the others, name that file and end with exit code 1.

There are two profiles in `preferences/profiles/`. Every block that creedify installs, or that a script updates for it,
uses `personal`. `minimal` holds a single rule. `"selectedProfile": "minimal"` in `preferences.local.json` picks it only
for a block that `scripts/render-preferences.mjs` writes where creedify installed none.

## Coming from ai-pref-nsync

The rules block it wrote is replaced in place; about one that it writes anew after creedify's first block you are asked.
creedify offers to import `~/.ai-pref-nsync/preferences.local.json` and does not touch the old file; `--yes` does not
import, and a "no" is remembered. Documents in `~/.ai-pref-nsync/local-docs` are not moved.

## Part definitions

A part is a folder with a `part.json`, plus a `skills/` folder if it ships its own skills. `--extra-parts <dir>` loads
every such folder directly inside `<dir>`. creedify's own are in `parts/`.

A part can run commands on your machine, some of them even in a dry run (the version command and `skillCommand`). Load
only folders you trust.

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

Rules for a definition:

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
- Two parts may not declare the same key, hook, list entry or MCP name. An MCP server takes all that is under its name in
  the agent's file: no `settings` entry, of the same part or another, may name a key there, such as
  `["mcp_servers", "example-tool", "tools", "search", "approval_mode"]`.
- Two parts may declare the same skill; the later part supplies the copy.
- No part may supply a skill whose name begins with `ai-14all-` or `ai-whisper-`. The first kind is never installed; the
  second comes only from the ai-whisper command, through creedify's own part. In `skills` such a name stops the run. When
  a `skillCommand` writes one, that part fails.
- It holds no secrets.

A full example, also in `docs/example-parts/`:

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

## Development

```sh
npm ci
npm run lint
npm run format:check
npm test
npm test -- tests/readme.test.mjs
```

The tests use temporary home folders and never read or write yours. Before a release, the checks that need a real machine
are in [docs/real-machine-checks.md](docs/real-machine-checks.md).
