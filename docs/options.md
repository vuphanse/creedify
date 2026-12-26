# Options

```text
./install.sh [--parts <ids>] [--targets <ids>] [--extra-parts <dir>] [--yes] [--install-clis] [--dry-run]
./install.sh remove [<part ids>] [--yes] [--dry-run]
```

Without flags, `./install.sh` asks which agents and which parts, shows a preview and applies it once you say yes.

## Flags

| Flag                  | What it does                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------ |
| `--parts <ids>`       | Install or update these [parts](faq.md#what-is-in-the-six-parts) and leave the others alone      |
| `--targets <ids>`     | Set up these agents: `claude`, `codex`, `antigravity`                                            |
| `--extra-parts <dir>` | Also load the [parts of your own](writing-a-part.md) in this folder                              |
| `--yes`               | Ask nothing. Accepts the preview and leaves your things alone wherever there would be a choice   |
| `--install-clis`      | Answer yes to installing or upgrading the command line tools                                     |
| `--dry-run`           | Stop after the preview. Nothing is installed or changed, but the skills are fetched all the same |

- `--parts`, `--targets` and `--extra-parts` can be given more than once. The first two also take ids separated by
  commas. `--extra-parts` takes one folder each time.
- A part that another one requires is ticked with it, and the run says so.
- `remove` takes part ids, separated by spaces or commas, and no flags but `--yes` and `--dry-run`. Without ids it
  removes everything.

## Runs without questions

`--yes` is for scripts. Without a terminal it is required, also with `--dry-run`.

```sh
./install.sh --parts general-skills --targets claude --yes
```

Name the parts you want. Without `--parts`, `--yes` accepts the ticks that the list would start with. On a first run, or
the first one after `./install.sh remove` took out everything, that is all six parts for every agent found, Vu's rules
and settings included.

With `--yes`:

- a skill folder or value of yours that differs is kept;
- a part whose tool is missing or too old is skipped, unless you add `--install-clis`;
- nothing is unticked;
- the report names each thing that was left.

If you unticked everything in an earlier run, **creedify** remembers that, and `--yes` without `--parts` ends with "no
part is ticked" and exit code 1.

## Exit codes

| Exit code | Meaning                                                                                        |
| --------- | ---------------------------------------------------------------------------------------------- |
| 0         | Done. Skipped items count as done, and so does a "no" to the preview.                          |
| 1         | Something failed, nothing was ticked, or no agent was found                                    |
| 2         | Wrong usage: an unknown flag or id, an agent that is not set up, or no terminal and no `--yes` |
| 130       | Stopped with Ctrl+C                                                                            |

When one part fails, the others are still applied. When the skills cannot be fetched, a part definition is wrong or
another **creedify** run is making its changes, nothing is applied.

## Environment variables

- `CREEDIFY_SKILLS_REPO` names another git repository to fetch the skills from, in place of
  [ai-skills](https://github.com/vuphanse/ai-skills). It needs a `skills/` folder.
- `CLAUDE_CONFIG_DIR` and `CODEX_HOME` are ignored, with a warning. **creedify** works on `~/.claude` and `~/.codex`.
