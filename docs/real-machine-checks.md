# Real-machine checks

The tests run against temporary home folders with stand-in command line tools. These checks need real machines, real
agents and a person. Run them from the clone, in an ordinary terminal, outside any agent session.

## Dry run on a real machine

1. Run the preview. Leave everything ticked. Where you are asked to install or upgrade a command line tool, answer yes,
   so that the preview shows that part's changes; `--dry-run` installs nothing. Where you are asked about something of
   yours, accept the highlighted answer, which keeps it.

   ```sh
   ./install.sh --dry-run
   ```

   Expected: it ends after the preview, without asking to apply anything.

2. Compare the preview with what the machine has.

   ```sh
   ls -1 ~/.claude/skills ~/.codex/skills ~/.gemini/config/skills
   cat ~/.claude/settings.json ~/.codex/config.toml
   ```

   Expected: the preview lists only what the machine lacks. A skill or value you already have, and that is identical, is
   at most "only recorded". One that differs is listed as skipped or kept.

3. Look for the superpowers plugin. This takes a second run: saving the output leaves no terminal to ask in, so the run
   needs `--yes`, and `--install-clis` keeps the parts with a missing tool in the preview. With `--dry-run`, neither
   changes or installs anything. The run in step 1 stays the one to compare, because it showed you each question.

   ```sh
   mkdir -p ~/creedify-check
   ./install.sh --dry-run --yes --install-clis | tee ~/creedify-check/dry-run.txt
   grep -i superpowers ~/creedify-check/dry-run.txt
   ```

   Expected: no output.

## Second machine

Use a machine that has Claude Code, Codex and Antigravity, and at least one skill of your own that **creedify** does not
ship.

### Before the run

1. Save a listing of each skills folder and a checksum of every file in it, outside `~/.creedify`.

   ```sh
   mkdir -p ~/creedify-check
   for pair in claude:.claude/skills codex:.codex/skills antigravity:.gemini/config/skills; do
   	name=${pair%%:*} dir="$HOME/${pair#*:}"
   	[ -d "$dir" ] || continue
   	ls -1 "$dir" >~/creedify-check/$name.list
   	(cd "$dir" && find -L . -type f ! -name .DS_Store -exec cksum {} + | sort -k 3) >~/creedify-check/$name.sums
   done
   ls -l ~/creedify-check
   ```

   Expected: a `.list` and a `.sums` file for each agent that has a skills folder. No `.sums` file of a folder that
   holds skills is empty; step 5 would have nothing to compare.

2. Give Claude Code an MCP entry that differs from **creedify**'s, for step 9. See what is there:

   ```sh
   claude mcp get ai-cortex
   ```

   If it shows an entry with the command `ai-cortex`, the argument `mcp` and no environment, that is the same as
   **creedify**'s. Remove it:

   ```sh
   claude mcp remove -s user ai-cortex
   ```

   If it shows a different entry, that one serves: keep the output and go on to step 3. Otherwise add the test entry:

   ```sh
   claude mcp add-json -s user ai-cortex '{"command":"ai-cortex","args":["mcp"],"env":{"CREEDIFY_CHECK":"1"}}'
   claude mcp get ai-cortex
   ```

   Expected: the last command shows an entry that differs from **creedify**'s. Keep its output.

### The run

3. Run the installer, tick everything, say yes to the command line tools, and answer "Use **creedify**'s" for the
   `ai-cortex` MCP server.

   ```sh
   ./install.sh
   ```

   Expected: the report has no "Failed:" section. Copy it into `~/creedify-check/report.txt`.

### After the run

4. For each ticked agent, compare its skills folder with the [declared skills](#declared-skills) of the ticked parts.

   ```sh
   ls -1 ~/.claude/skills
   ls -1 ~/.codex/skills
   ls -1 ~/.gemini/config/skills
   ```

   Expected: every declared skill is there, including any that existed before the run.

5. Compare the checksums with the saved ones.

   ```sh
   for pair in claude:.claude/skills codex:.codex/skills antigravity:.gemini/config/skills; do
   	name=${pair%%:*} dir="$HOME/${pair#*:}"
   	[ -f ~/creedify-check/$name.sums ] || continue
   	echo "== $name"
   	(cd "$dir" && find -L . -type f ! -name .DS_Store -exec cksum {} + | sort -k 3) |
   		diff ~/creedify-check/$name.sums -
   done
   ```

   Expected: a declared skill that was there before and shows no difference is named in the report, as skipped or
   "already there". Every skill from the saved listing that no ticked part declares shows no difference at all.

6. Start a new Claude Code session and ask: "Quote your rule about Co-Authored-By trailers." Do the same in a new
   Antigravity session, and ask it for the text it was given at the start of the session.

   Expected: both quote the rule. Antigravity also has a text that starts "RULE: Before any codebase exploration".

7. Run the version command of each ticked command line tool.

   ```sh
   whisper --version
   ai-cortex --version
   shakespii --version
   ```

   Expected: each prints a version.

8. Check that Antigravity's hook finds `node` and `ai-cortex`. Pick a project for which this command prints workflow
   rules:

   ```sh
   ai-cortex memory list-workflow-rules --format hook
   ```

   Then start a new Antigravity session in that project and ask it to quote its session-start text.

   Expected: the text holds the "RULE:" paragraph, which needs `node`, and the project's workflow rules, which need
   `ai-cortex`. If no project of yours has workflow rules, use any project, check only the "RULE:" paragraph and note
   that the `ai-cortex` half was not checked.

9. Take the `ai-cortex` part out again and look at the MCP entry. Stay outside a Claude Code session.

   ```sh
   ./install.sh remove ai-cortex
   claude mcp get ai-cortex
   ```

   Expected: the preview says it puts your MCP server back, and the second command shows the entry you saved in step 2.

   If that is the test entry, delete it:

   ```sh
   claude mcp remove -s user ai-cortex
   ```

   To install the part again, run `./install.sh` and tick `ai-cortex`.

### A version manager

10. On a machine where `whisper` is started by a version manager's shim (asdf, mise, nodenv, Volta or the like), run the
    installer with `ai-whisper` ticked.

    ```sh
    command -v whisper
    ./install.sh --dry-run
    ```

    Expected: the first command shows the shim. The second prints whisper's version and lists no failure for
    `ai-whisper`; after a real run its skills are in every ticked agent's folder.

### Declared skills

The rows of every part but `ai-whisper` come from `parts/*/part.json`, and a test keeps them in step. The `ai-whisper`
rows are what `whisper skill install` of ai-whisper 0.24.0 writes; a newer release may differ.

| Skill                           | Part             | Claude Code | Codex | Antigravity |
| ------------------------------- | ---------------- | ----------- | ----- | ----------- |
| `shaping-product-goals`         | `general-skills` | yes         | yes   | yes         |
| `shaping-specs`                 | `general-skills` | yes         | yes   | yes         |
| `diagnosing-bugs`               | `general-skills` | yes         | yes   | yes         |
| `writing-implementation-plans`  | `general-skills` | yes         | yes   | yes         |
| `anti-slop-comments`            | `general-skills` | yes         | yes   | yes         |
| `repo-docs-maker`               | `general-skills` | yes         | yes   | yes         |
| `mobile-design`                 | `general-skills` | yes         | yes   | yes         |
| `authoring-skills`              | `shakespii`      | yes         | yes   | yes         |
| `using-shakespii`               | `shakespii`      | yes         | yes   | yes         |
| `ai-whisper-auto-run`           | `ai-whisper`     | yes         | yes   | yes         |
| `ai-whisper-bugfix`             | `ai-whisper`     | yes         | yes   | yes         |
| `ai-whisper-code-review`        | `ai-whisper`     | yes         | yes   | yes         |
| `ai-whisper-deliberation`       | `ai-whisper`     | yes         | yes   | yes         |
| `ai-whisper-deliberation-craft` | `ai-whisper`     | yes         | yes   | yes         |
| `ai-whisper-plan-execution`     | `ai-whisper`     | yes         | yes   | yes         |
| `ai-whisper-quick-task`         | `ai-whisper`     | yes         | yes   | yes         |
| `ai-whisper-ralph`              | `ai-whisper`     | yes         | yes   | yes         |
| `ai-whisper-sdd`                | `ai-whisper`     | yes         | yes   | yes         |
| `ai-whisper-workflow`           | `ai-whisper`     | yes         | yes   | yes         |
| `writing-implementation-plans`  | `ai-whisper`     | yes         | yes   | yes         |
| `phingoo-fix-review`            | `phingoo`        | yes         | yes   | yes         |
| `phingoo-session-status`        | `phingoo`        | yes         | yes   | yes         |
| `personal-preferences`          | `working-setup`  | yes         | yes   | yes         |
