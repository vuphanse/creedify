# creedify — design

Status: approved 2026-12-23. Revised the same day after a spec review: criteria 8, 9, 10, 12, 13, 16, 17 and 18, `--yes`, and the second-machine check.

## Goal and why

`creedify` is a new public repo that sets up Claude Code, Codex and Antigravity on a machine with the author's skills, the tools those skills call and, optionally, the author's way of working. A person clones it, runs `install.sh`, ticks the parts they want and gets a setup that is merged into their own settings and can be updated or removed.

A private parts folder can add a personal layer through the same installer (`--extra-parts`). The author's own private repo is specified separately.

Why now:

- Skills are installed by hand today, one at a time, and the agents on one machine drift apart.
- Other people want the same setup as the author, and the author needs it on a second machine.
- `ai-pref-nsync`, which rendered the author's rules into `CLAUDE.md` and `AGENTS.md`, is archived on GitHub. Its job needs a live home.

## Non-goals

- No Windows support.
- No npm package, Homebrew formula or `curl | sh` start. The start is clone and run.
- The installer does not install desktop apps (Phingoo, the agents themselves) or runtimes (Node, Bun). It checks for them and says what is missing.
- It does not sign anyone in, and never reads, copies or writes credential files (`auth.json`, keychains, tokens).
- It installs nothing related to the superpowers plugin and does not remove the plugin.
- It does not skip Claude Code's dangerous-mode permission prompt in any part. The setting's name is `skipDangerousMode` followed by `PermissionPrompt`, written in two pieces here because the search in criterion 13 covers this file too.
- Moving documents out of an existing `~/.ai-pref-nsync/local-docs/` folder. The installer only warns about it.

## Design

### Words used here

- **Target:** an agent the installer sets up: Claude Code, Codex or Antigravity.
- **Part:** one selectable unit of setup, shown as one checkbox.
- **Record:** the installer's file listing everything it put on the machine.
- **Home folder of the tool:** `~/.creedify/`, a real folder outside the clone.

### What the user does

```
git clone <creedify url> <anywhere>
cd <anywhere>
./install.sh
```

`install.sh` is a small shell wrapper. It checks that Node is present (and says how to get it if not), then starts the Node installer. All logic is in Node.

The installer then:

1. Detects which targets exist on the machine (Claude Code by `~/.claude`, Codex by `~/.codex`, Antigravity by `~/.gemini/config`). A target that is not detected is not shown.
2. Shows two checkbox lists, everything ticked: targets, then parts.
3. For each ticked part that needs a CLI, checks whether the CLI is installed. If it is, it reports the version found and uses it. If not, it asks before installing it. The version check only reads and is never recorded.
4. Works out every change and shows a preview: skills to copy, files to modify with the keys to add or change, commands to run.
5. Asks for confirmation, then applies the changes and writes the record. If there is nothing to change, it says so and stops without writing anything.
6. Prints what it did, what it skipped and why.

Running `./install.sh` again is the update. It pulls nothing by itself: the user runs `git pull` in the clone first. The second run compares against the record and shows only what would change.

`./install.sh remove` undoes what the record lists (all of it, or the parts named).

`./install.sh --dry-run` stops after the preview.

For scripts: `--parts <ids>`, `--targets <ids>` and `--yes` run it without prompts. `--yes` never overwrites something the user changed: it skips it and reports it (the full list is under "Settled after the builder check"). `--extra-parts <dir>` adds part definitions from another folder (this is how a private parts folder plugs in).

### Parts in creedify

| Id | Checkbox label | What it puts on the machine | Needs |
| --- | --- | --- | --- |
| `general-skills` | General skills | `shaping-product-goals`, `shaping-specs`, `diagnosing-bugs`, `writing-implementation-plans`, `anti-slop-comments`, `repo-docs-maker`, `mobile-design` | nothing |
| `shakespii` | shakespii (skill linting and evals) | The shakespii CLI; `authoring-skills`, `using-shakespii` | Bun |
| `ai-whisper` | ai-whisper (agent workflows) | The ai-whisper CLI; its bundled skills through `whisper skill install` | Node, npm |
| `ai-cortex` | ai-cortex (project memory) | The ai-cortex CLI; its MCP server entry for each ticked target; five Claude Code hooks; Claude Code auto memory switched off | Node, npm |
| `phingoo` | Phingoo (desktop app skills) | `phingoo-fix-review`, `phingoo-session-status`; the Phingoo MCP entry | The Phingoo app (phingoo.app). The installer says so and does not install the app. |
| `working-setup` | The author's working setup (recommended) | Rules rendered into `CLAUDE.md` and `AGENTS.md`; the `personal-preferences` skill; model, effort and behaviour settings | nothing |

Rules for parts:

- A tool's skills install only with that tool's part. Unticking `ai-whisper` installs none of its skills.
- The `ai-whisper-*` skills come from the installed package through `whisper skill install --target <target>`, never from the `ai-skills` mirror, so they always match the CLI version. The command writes to a temporary folder and the installer copies from there. (My call.)
- `writing-implementation-plans` is in `general-skills` and is also bundled by ai-whisper. When both parts are ticked, the ai-whisper part runs second and its copy is the one kept; the record notes ai-whisper as its source. (My call.)
- The `ai-14all-*` skills in `ai-skills` are never installed.
- CLI installs: ai-cortex and ai-whisper with `npm install -g`, shakespii with `bun add -g`. Always asked first. (My call.)

### The ai-cortex part in detail

- MCP entry: the installed package's `mcp` command, for every ticked target. It never points at a development checkout. (An existing entry that differs goes through the conflict question.)
- Claude Code hooks, as they are on the author's machine today:
  - session start: the rule that tells the agent to load ai-cortex tools and orient before exploring;
  - session start (startup, resume, clear, compact): `ai-cortex memory list-workflow-rules --format=hook`;
  - before Edit, Write and MultiEdit: `ai-cortex memory surface-hook`;
  - before compaction and at session end: `ai-cortex history capture`.
- Claude Code `autoMemoryEnabled: false`, because ai-cortex does that job. If the user has it set to `true`, the conflict question applies. Keeping `true` does not stop the rest of the part.

### The working-setup part in detail

The checkbox text says this is the author's own setup, recommended because the skills were written to work with it.

Rules (rendered into a marked block in `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md`, as `ai-pref-nsync` does today; text outside the block is never touched):

- the `personal` profile as it stands in the author's local checkout: 17 always-on rules and its conditional rules;
- the local-docs rule, with its path changed to `~/.creedify/local-docs/<project-name>/`;
- three rules moved from the author's machine-local file into the profile: never add Co-Authored-By trailers; the compact review handoff format; ai-cortex before grep for codebase search.

Settings:

| Target | Setting | Value |
| --- | --- | --- |
| Claude Code | default effort | `xhigh`, with a note in the preview that it raises usage |
| Claude Code | subagent model (`CLAUDE_CODE_SUBAGENT_MODEL`) | `opus` |
| Claude Code | per-model effort | the author's current entries, with the stale Fable 5.1 entry updated to the current Fable model first (my call) |
| Claude Code | commit attribution | empty |
| Claude Code | ask-first permission rules | the author's 11 rules: `git tag`, npm and pnpm publish, release scripts |
| Codex | model, reasoning effort | the author's current values, with a note that the model depends on the user's plan |
| Codex | personality, feature flags | `pragmatic`; multi-agent on, JS REPL off |
| Codex | approvals reviewer | `user` |

Antigravity gets no rules or settings from this part until the builder has verified where it reads global rules from (see "Left to the builder"). The preview says so when Antigravity is ticked.

creedify takes over from `ai-pref-nsync`: the renderer, the memorize script, the schema, the `personal` and `minimal` profiles, the `personal-preferences` skill and their tests move into creedify. A user's own additions go to `~/.creedify/preferences.local.json`, which the memorize script writes and the renderer merges on top of the profile. `~/.creedify/repo` is a symlink to the clone, so the skill can name a stable script path. (My call.)

### How skills are installed

- The installer fetches `ai-skills` at the latest commit of its default branch. A confirmed run keeps the copy in `~/.creedify/cache/ai-skills` and records the commit. (My call.)
- It copies each selected skill folder into each ticked target's skills folder: `~/.claude/skills`, `~/.codex/skills`, `~/.gemini/config/skills`.
- A skill folder already at the destination that the record does not list is never replaced without asking. The question names the skill and offers: replace, skip. With `--yes` it is skipped and reported.
- A skill the record lists but whose files were changed by hand since install is treated the same way: the installer says it was edited and asks. With `--yes` it is skipped and reported, and its files stay as they are.
- A skipped skill folder is not written to at any point of a run. The installer never overwrites one and then restores it.
- An update replaces a recorded, unedited skill without asking and shows it in the preview.
- These rules cover ai-whisper's bundled skills as well as the ones from the corpus.

### How settings files are changed

One rule for every file the installer modifies (`settings.json`, `config.toml`, MCP configuration, instruction files):

- merge, never replace: only the keys a part declares are added or changed;
- show the change in the preview before writing;
- back up the file to `~/.creedify/backups/<timestamp>/` before the first write of a run. The one exception is Claude Code's user-level file, which is never copied (see "MCP entries" under "Settled after the builder check");
- write what was added to the record, so `remove` takes out exactly that;
- when a key already holds a different value, ask: keep theirs, use creedify's. With `--yes`, keep theirs and report it;
- hooks and permission rules are lists: add entries that are missing, never reorder or drop existing ones, never add a duplicate.

Where an agent has its own command for a change (for example adding an MCP server), the installer uses that command in preference to editing the agent's file. (My call.)

### The home folder of the tool

```
~/.creedify/
  local-docs/              generated specs and plans, one folder per project
  preferences.local.json   the user's own rules
  state.json               the record
  backups/<timestamp>/     files as they were before a run changed them
  cache/ai-skills/         the fetched skill corpus
  repo -> <the clone>
```

Nothing in this folder is inside a git checkout. Removing or re-cloning creedify leaves it alone. `remove` never deletes `local-docs/` or `preferences.local.json`.

### Part definitions

A part is a folder with a definition file, read by the installer. creedify's own parts and any folder passed with `--extra-parts` use the same format. A definition can declare:

- id, label, description, whether it is marked recommended;
- which targets it applies to;
- a CLI to check for, with the command that reports its version and the command that installs it;
- skills to copy, from the fetched `ai-skills` corpus or from a folder beside the definition;
- a command that writes skills (used by `ai-whisper`). The installer runs it with `HOME` set to a temporary folder and copies the result, so the command must take its destination from `HOME`;
- settings to merge, per target, per file;
- MCP entries, per target;
- rules to add to the rendered block;
- other parts it requires.

Paths in a definition may use `~`, which the installer expands. A definition holds no secrets. The format is documented in creedify's README, because other people's part folders depend on it.

## Decision log

| # | Decision | Options considered | Choice | Reason |
| --- | --- | --- | --- | --- |
| 1 | What the installer covers | Skills only; skills, settings and CLIs | Skills, settings and CLIs, as parts a user selects from a checkbox list, all ticked by default | Author's choice. A skill-only install leaves out the hooks and tools several skills assume. |
| 2 | Who runs it | Only the author; other people too | Other people too, with any personal layer kept in a separate private parts folder | Author's choice. |
| 3 | Whether working rules, model and effort choices and behaviour switches are offered | Offer as an optional part; keep private | Offer as one optional part marked recommended, without the dangerous-mode switch | Author's choice: the same setup fits the installed skills. The dangerous-mode switch removes a safety prompt. |
| 4 | Which settings are offered | Decided item by item | The rules profile, the local-docs rule, the subagent rule, three further rules, Claude effort and subagent model, per-model effort, Codex model, effort, personality and flags, attribution, auto memory (with ai-cortex), ask-first permissions, Codex approvals reviewer. Machine-specific and taste settings are not offered | Decided item by item with the author. |
| 5 | Where the public installer lives | A new public repo; inside `ai-skills`; inside `ai-pref-nsync`; `ai-skills` renamed to hold both | A new public repo | Author's choice. The skills work without the setup and the corpus keeps one gate. `ai-pref-nsync` is archived and its checkout holds private documents. |
| 6 | Parts list and targets | — | The six parts above; Claude Code, Codex and Antigravity when detected; `ai-14all-*` skills dropped | Author confirmed the list, added Antigravity and said `ai-14all` is Phingoo's old name. |
| 7 | How skills reach the machine | Through `shakespii install`; the installer's own copy with a record; symlinks into a kept clone | The installer's own copy with a record | Author's choice. A skill changes only when the installer runs, and the general part needs no other tool. |
| 8 | How a person starts it | npm package with `npx`; clone and run; `curl` piped to a shell | Clone and run, through a wrapper shell script | Author's choice. The setup needs a permanent folder anyway, and rule changes should not wait for a release. |
| 9 | Name of the wrapper | `bootstrap.sh`, `init.sh`, `install.sh` | `install.sh` | Builder-side call. The author left the name open; this one says what it does. |
| 10 | How settings files are changed | Merge with preview, backup, record and a question on conflict; replace the file; print manual steps | Merge | My call. The only option that neither destroys a stranger's setup nor stops being an installer. |
| 11 | Where generated documents live | Keep `~/.ai-pref-nsync/local-docs`; a new path inside the clone; a folder outside the clone | Outside the clone, at `~/.creedify/local-docs/` | Author's choice. Private documents should not sit inside a public repo's checkout behind one gitignore line. |
| 14 | Names | — | `creedify`, `~/.creedify/local-docs/` | Author's choice. `creedify` was free on the author's GitHub account, GitHub search, npm and Homebrew on 2026-12-23. Domains and trademarks were not checked. |
| 16 | Phingoo part | In creedify; in a private parts folder | In creedify | The author confirmed the app is public at phingoo.app. Not installing the app is my call. |
| 17 | Source of ai-whisper's skills | The `ai-skills` mirror; `whisper skill install` | `whisper skill install`, run into a temporary folder | My call. One source, always matching the installed CLI. The command overwrites older copies without asking, so it never runs against the real home folder. |
| 18 | Which `ai-skills` version is fetched | A pinned commit in creedify; the latest default-branch commit, recorded | Latest, recorded | My call. `master` is gated by the corpus lint, and a pin would need a creedify change for every skill edit. |
| 19 | Update and removal | — | Re-running is the update; `remove` undoes what the record lists | My call. |
| 20 | Antigravity coverage | Everything; skills and MCP only | Skills and MCP entries only, until rules and hooks are verified | My call. Where Antigravity reads global rules, and whether it has hooks, has not been checked. |
| 21 | Platforms | — | macOS and Linux | My call. |
| 22 | Auto memory off | In `working-setup`; in `ai-cortex` | In the `ai-cortex` part | My call. It only makes sense when ai-cortex replaces it. |

## Acceptance criteria

All tests run against a temporary home folder and never read or write the real one.

1. `./install.sh` on a machine without Node prints how to get Node and exits non-zero without changing anything.
2. With a home folder holding only `~/.claude`, the target list shows Claude Code alone. With all three folders present, it shows three.
3. With no flags, every detected target and every part is ticked.
4. `--dry-run` prints the preview and changes no file under the home folder.
5. After installing `general-skills` for Claude Code and Codex, each of the seven named skills exists in both skills folders and is byte-identical to the fetched corpus copy, and no `ai-14all-*` skill exists in either.
6. With `ai-whisper` unticked, no `ai-whisper-*` skill is installed by the run.
7. With `shakespii` ticked and the CLI absent, the installer asks before installing it; answering no skips the part, reports it, and installs neither of its two skills.
8. A skill folder already present and not in the record is not changed unless the user answers "replace"; with `--yes` it is skipped and reported.
9. A recorded skill edited by hand since install, whether it came from the corpus or from ai-whisper's bundle, is not overwritten without a question. With `--yes` there is no prompt, every file in the edited folder stays byte-identical, and the report names the skill. For ai-whisper, criteria 8 and 9 are tested with `--yes` on a CLI upgrade, once with a stand-in `whisper` that succeeds and once with one that writes its whole bundle and then fails. Before the run there is an older edited skill and an older unrecorded one. In both cases neither is written to at any point: each file keeps its bytes, inode and modification time, and the run's backup folder holds no copy of them. The stand-in fails the test if its `HOME` is the home folder under test. After the failure, no file from the new bundle is in any skills folder, the report names the part, and the run exits non-zero.
10. Installing `ai-cortex` for Claude Code adds its hooks to `settings.json`. Every hook, permission rule and key that was there before and that the part does not declare keeps an equal value. Running it a second time adds nothing. Tested separately, starting from `autoMemoryEnabled: true`: "use creedify's" sets it to `false` and records `true` as the earlier value; "keep theirs", and `--yes`, leave it `true` and the report says so.
11. Installing `working-setup` when `settings.json` already has `effortLevel` set to another value asks which to keep; with `--yes` the existing value stays and the report says so.
12. Before an existing file is modified, a copy of it exists under `~/.creedify/backups/<timestamp>/`, except Claude Code's user-level file (`~/.claude.json`), which is never copied. For that file, `state.json` holds the earlier MCP entry of the same name, or the fact that there was none, before the entry is added, changed or removed. Nothing else from the file is stored: the test puts a marker in its account data and in an unrelated MCP entry and finds neither anywhere under `~/.creedify/`.
13. The setting that skips the dangerous-mode permission prompt (named in the non-goals) appears in no tracked file of the creedify repo, this spec and the tests included, and the installer never writes it.
14. After installing `working-setup`, `CLAUDE.md` and `AGENTS.md` contain one marked block with the profile's rules, text outside the block is unchanged, and the local-docs rule names `~/.creedify/local-docs/`.
15. The memorize script adds a rule to `~/.creedify/preferences.local.json` and the re-rendered block contains it.
16. `state.json` lists every skill copied, every key and MCP entry added or changed, and every command that changed the machine, with the `ai-skills` commit. It lists no read-only check.
17. A second run with nothing changed upstream shows an empty preview and writes nothing: every file under the home folder, `state.json` included, is byte-identical, and there is no new backup folder. This is tested with `ai-cortex` and `ai-whisper` installed through stand-in CLIs: the second run calls their version commands, runs `whisper skill install` only against its temporary folder, and calls no command that changes anything on the machine.
18. `remove` after a full install restores each modified settings file to a state equal to its pre-install content, removes the recorded skills, and leaves `local-docs/` and `preferences.local.json` in place. An instruction file behind a changed link is the exception: where an agent's instruction path leads to another file than the one creedify last wrote the block to, install, update and `remove`, `--yes` included, leave both files byte for byte as they are, and the report names both with the steps to take by hand.
19. `--parts general-skills --targets claude --yes` completes with no prompt.
20. With Antigravity ticked, skills and MCP entries are installed for it, no rules or settings are written for it, and the preview says so.
21. The Phingoo part's preview names phingoo.app and the installer downloads no app.
22. The README documents the part definition format with one full example.
23. No file in the repo contains a path under the author's home folder, the author's email, or a credential.

## Verification

- creedify's test suite, run as its CI runs it, passes. It carries over the `ai-pref-nsync` tests for the renderer and memorize script and adds installer tests for criteria 1 to 23.
- A manual `--dry-run` on a real machine: the preview lists only what the machine lacks and proposes no change to anything the superpowers plugin owns.
- A real run on a second machine: each ticked agent has the skills the ticked parts declare for it. For Claude Code and Codex that is the same set. For Antigravity it is that set without `personal-preferences`, unless `working-setup` was extended to it (see "Left to the builder"). Skills that were there before and that no ticked part declares are left out of the comparison and are still there; a declared skill that was skipped is named in the run's report. A new Claude Code session shows the rendered rules, and the ticked CLIs report versions.

## Left to the builder

- **Antigravity, first task:** find where it reads global rules from and whether it has hooks. If both are clear, extend `working-setup` and `ai-cortex` to it and drop the limit in criterion 20. If not, leave the limit and say so in the README.
- The definition file's syntax (JSON or another format) and field names.
- The prompt library for the checkbox lists, or none.
- How `config.toml` is edited so that existing comments and unrelated tables survive.
- For Codex and Antigravity, whether the agent's own command for adding an MCP server is reliable enough to use, or the file is merged directly. For Claude Code the command is settled (see "MCP entries").
- How `whisper skill install` is run with a temporary `HOME` when `whisper` is a version manager's shim that needs the real one (for example by running the package's entry file with Node directly).
- How the corpus is fetched (git clone or archive download) and how a failed fetch is reported.
- How a hand-edited skill is detected (for example a content hash in the record).
- The repo layout, CI workflow, lint and format setup. The author's baseline applies: ESLint, Prettier, `.editorconfig`, tabs, double quotes, semicolons, trailing commas.

## Settled after the builder check

A reader who had not seen the conversation listed 25 things they would have to guess. None needed the author. Each is settled here; all are my calls unless marked "from the conversation".

**Where the author's values come from (from the conversation).** The spec names values without listing them, because they are personal and this file should not be the second copy. The builder reads them on the author's main machine and strips every path under the home folder:

- the code being carried over (renderer, memorize script, schema, `personal-preferences` skill, tests): the local checkout at `~/Dev/ai-pref-nsync`, which is newer than the archived public copy. Its `local-docs/` folder and `preferences.local.json` are private: never copy them into the repo, apart from the three rules named below;
- rules: `~/Dev/ai-pref-nsync/profiles/personal.json` (the `personal` profile, which already holds the subagent rule and the local-docs rule) and `~/Dev/ai-pref-nsync/preferences.local.json` (the machine-local rules: three go public: never add Co-Authored-By trailers, the compact review handoff format, ai-cortex before grep. The others in that file are private and are not copied);
- Claude Code settings, hooks and permission rules: `~/.claude/settings.json`;
- Codex settings: the top of `~/.codex/config.toml`;
- MCP entries: `claude mcp list` and the `mcp_servers` tables in `~/.codex/config.toml`;

**Selection on a later run.** The lists pre-tick what the record says is installed, plus any part that is new since the last run. Unticking an installed part removes it; the preview shows the removal like any other change.

**`--yes`.** It accepts the preview without asking. Every other question gets the answer that leaves the user's things alone, and the report names each one:

- a skill folder that is not in the record and differs, or a recorded skill edited by hand: skipped, and not written to at any point;
- a key or MCP entry that already holds a different value: theirs is kept;
- a missing CLI, or one below a part's minimum version: the part is skipped. `--install-clis` together with `--yes` allows the install or the upgrade;
- an `ai-pref-nsync` preferences file that could be imported: not imported.

`--yes` without a terminal is fine; no `--yes` without a terminal is an error.

**Order inside a run.** Questions (targets, parts, CLI installs, conflicts) are all asked before the preview. Nothing is installed or written until the preview is confirmed. Every run, `--dry-run` included, fetches the corpus into a temporary folder outside the home folder; only a confirmed run moves it to the cache. A run with nothing to change and no new answer to remember asks for no confirmation and leaves the record, the backups and the cache as they are.

**The record.** It is written as the run goes, not at the end: what was there before is stored before each change, and the item is marked done after it. If a run is cut off between the two, the next run or `remove` compares the machine with both values before touching that item. It repeats a change without a question only for the value that was approved, and only if the user has not refused it since. creedify's own unedited value is updated as on any later run. The record stores, per item: the part, the target, what was added, the value or skill folder that was there before (a replaced skill folder is copied into the run's backup folder), and for skills a content hash and the skills folder it was written to: its real path, and its inode with the time it was made. A part's record names the skills it has, those from its CLI or its own folder too. An older record without these is read as it is and gets them with the next change. It also lists the commands that changed the machine: CLI installs and upgrades, and an agent's own command for adding or removing an MCP entry. Checks that only read (detected targets, CLI versions, existing MCP entries) are never listed, and neither is `whisper skill install`, which writes only to a temporary folder. The skills copied from its output are listed like any others. A failed action stops that part, the run goes on with the other parts and exits non-zero. There is no rollback: the record already lists what was done, so `remove` can undo it.

**Items already there and identical.** A skill identical to the corpus copy, or a key that already holds creedify's value, raises no question. It is recorded as "was already there": updates apply to it, `remove` leaves it.

**Settings on a later run.** A "keep theirs" answer is remembered until creedify's value for that key changes. A key whose current value equals the recorded one is updated without a question and shown in the preview. A recorded hook, permission rule or skill that creedify no longer declares is removed on update, if unedited, and shown in the preview.

**An instruction file behind a changed link (the author's decision).** The record says which file each block was written to. An agent's path can lead to another file later: a regular file became a link, a link became a regular file, or a link, its own or that of a folder above, leads elsewhere. creedify then writes to neither file and deletes neither, for any agent that reads one of them, and carries no separator or creation flag over. It does not ask either. The preview, the dry run and the report name both files and the steps: put the path back as it was, or delete the block by hand in each of the two files that has one, then run `./install.sh remove <part>` and `./install.sh --parts <part>`. The rest of the run goes on. Memorize and render name the files too and exit with code 1. A path that creedify does not follow, such as one to a credential file, counts as changed. A path that was changed and put back between two runs does not.

A `remove` or an untick takes the block off the list of what is installed and leaves it in its file. While it is there, its agent gets no new block. Other agents whose own path is unchanged are not held back by it. Once a full `remove` has deleted the record, nothing is known of either file.

**`remove`.** `./install.sh remove [part ids]` previews and asks. It restores the prior value where creedify overwrote one, and leaves in place (with a report) anything the user changed after install, and an instruction file behind a changed link. It removes ai-whisper's skills like any other recorded skill. It never uninstalls a CLI; it prints the command that would. A file creedify created and nobody else touched is deleted. An object, table or file of creedify's that is gone or empty when a run that writes begins counts as the user's from then on and stays, because creedify takes its own out together with the last value in it.

**A skills folder behind a changed link.** An agent's path can lead to another skills folder later too. A skill that the user had goes back into the folder that it came from. The record tells that folder by its real path or by its inode with the time it was made, so a moved folder and one restored from a backup are both known. The path does not count once an agent reads the recorded folder at another path, so two folders that changed places are told apart. Where path and inode point to different agents' folders, or neither matches, as with a copy of a folder, `remove` compares what the user had in these folders, or with no match in every folder on record. If that differs, it deletes creedify's copy, puts nothing back and names the backups, also where each agent reads a copy of its own folder. If the skill is on record for one folder only, or what the user had is byte-identical in all, it is put back, so a copy of the folder can get it. A folder that no agent reads any more, or only an agent without the part, is left as it is. The report names it where it can still be found, and its backup. A folder in which creedify never installed counts as on no record: what is there is the user's and is asked about like any other skill that creedify does not know. The exception is an exact copy of what creedify installed, once the folder on record is gone from its place: nothing tells that folder from a copy of the recorded one, so `remove` treats it as such.

**Agents' folders while a prompt is open.** They are to be left in place: not moved, replaced or linked until the run is done. creedify applies the preview as shown and does not work out again which folder is whose, so a skill that the user had can end up in another agent's folder. A skill that no longer matches the preview is left as it is, and the run says to repeat the command. The backups hold the skill folders that creedify replaced in any case. The README warns of this.

**"Equal" in criteria 10 and 18.** JSON files: equal when parsed. Claude Code's user-level file: only its MCP entries are compared, because Claude Code rewrites the rest itself. `config.toml`: comments and unrelated tables survive. Instruction files: exact bytes outside the marked block; the one or two line breaks that creedify put above it stay too where the user has changed the text above the block since; behind a changed link, exact bytes with the block.

**Rules that need a tool.** The "ai-cortex before grep" rule is declared by the `ai-cortex` part, not by `working-setup`, and is rendered only when `working-setup` is also installed. A part can add rules to the block only when `working-setup` is installed; otherwise its rules are skipped with a message. Rules from `--extra-parts` are stored under `~/.creedify/` so a later render, memorize or plain creedify run keeps them; only `remove` drops them.

**Unmet needs.** A part whose need is missing (Bun, npm, a declined CLI) is skipped whole, hooks and MCP entries included. Ticking a part ticks the parts it requires.

**CLI versions.** A part may declare a minimum version. Below it, the installer warns and asks before upgrading. It never upgrades otherwise.

**`whisper skill install`.** The command overwrites an older copy of a skill without asking, so it never runs against the real home folder. The installer runs it with `HOME` set to an empty temporary folder outside the home folder, once per ticked target, and treats what it wrote like the fetched corpus: the same comparison with the record, the same questions, and a copy of the approved skills only. (Checked on 2026-12-23 with the released CLI: it wrote only to the temporary folder, and all three targets got the same skills.)

- When the CLI is already installed, this happens before the questions, on every run, `--dry-run` included.
- When the CLI is installed or upgraded by the run itself, it happens right after that, when questions are no longer asked. The preview says that the skill list is known only then. A skill that would have needed a question is skipped and reported, and the next run asks.
- If the command fails, nothing it wrote is used, even if the bundle looks complete. The part stops as for any failed action.

**`writing-implementation-plans`.** While the `ai-whisper` part is recorded with this skill, `general-skills` does not touch it. That holds as well when the skill is missing, because an extra part that supplied it was removed offline, or when `ai-whisper`'s command fails; the report names what brings the skill back. If `ai-whisper` is removed and `general-skills` stays, the corpus copy is installed. The same goes for any skill that several parts have: the last of them in the list is due to supply it, and no earlier one takes its place while it is installed.

**Antigravity.** It gets every skill a ticked part installs except `personal-preferences`, which is pointless there until rules render. `whisper skill install --target agy` covers the ai-whisper skills.

**MCP entries.** User scope, for every target. Claude Code's user-level file (`~/.claude.json`) also holds account data, so it is exempt from the backup rule and never copied. The installer reads only the entry with the name it is about to write, records that entry or its absence, and then makes the change with Claude Code's own command. `remove` puts the earlier entry back, or removes the entry if there was none.

**Phingoo.** The part installs the two skills and prints the phingoo.app notice whether or not the app is present. The builder checks whether the app registers its own MCP entry; if it does, the part adds none.

**A machine that already has `ai-pref-nsync`.** The renderer and its block markers are the same code, so the existing block is replaced in place, never duplicated. If `~/.ai-pref-nsync/preferences.local.json` exists and `~/.creedify/preferences.local.json` does not, the installer offers to import it. If `~/.ai-pref-nsync/local-docs` is a real folder, it warns that documents live there and that the rendered rule now names `~/.creedify/local-docs/`.

**The `minimal` profile.** Kept for the renderer's tests and documented in the README. The installer always uses `personal`.

**Command line.** Target ids are `claude`, `codex`, `antigravity`. An unknown id, a named target that is not detected, or no target at all is an error that changes nothing.

**Checks the builder cannot do.** The real-machine runs under Verification are the author's sign-off. Criterion 13 is tested by a search over every tracked file, with no file excluded. The test builds the key name from two strings, so it does not find itself.

## Outside this spec

- The author's private parts folder (its own spec).
- Publishing creedify to npm later. The clone-and-run script can be published as it is.
