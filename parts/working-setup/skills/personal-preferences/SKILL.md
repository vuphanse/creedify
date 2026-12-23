---
name: personal-preferences
description: Use when applying user-specific workflow preferences, handling contradictions with project or plugin rules, or memorizing repeatable feedback
---

# Personal Preferences

## Priority

- Apply personal preferences first when relevant.
- If there is no contradiction, apply both the personal preference and the project or skill rule.
- Define contradiction at the category level, not globally.
- If there is a contradiction with project, plugin, or skill instructions in the same category, ask the user before acting.
- If an applicable preference or conflict resolution is already memorized, apply it without asking again.
- Never override system or platform safety rules.

## Memorization Workflow

1. Detect whether the user's feedback is durable and reusable.
2. Rewrite it as a generalized rule with category and scope.
3. Persist it in the canonical preference store without asking, and rerender generated files.
4. Tell the user what was saved.

## Saving a Preference

Run this command. It saves to `~/.creedify/preferences.local.json` and rerenders the instruction files:

```bash
node ~/.creedify/repo/scripts/memorize-preference.mjs \
  --kind hard --id keep-commits-small --category git \
  --rule "Keep each commit to one change."
```

| Flag | Value |
| --- | --- |
| `--kind` | `hard`, `conditional`, `repeatable-action` or `conflict-resolution` (required) |
| `--id` | a short kebab-case name, unique within its kind (required) |
| `--category` | the category a contradiction is judged in, such as `code_review` (required) |
| `--rule` | the generalized rule (required, except for `conflict-resolution`) |
| `--scope` | `global` (default) or `repo:<name>` |
| `--applies-when` | a condition; repeat the flag for more than one |
| `--replace` | overwrite the entry that has the same `--id` |
| `--when-personal-rule`, `--when-external-rule`, `--chosen-side` | required for `conflict-resolution` |
| `--rationale` | why that side won (optional, `conflict-resolution` only) |
| `--file` | a different preferences file |
| `--home` | a different home folder |

## Conflict Resolution

1. Detect contradictions only within the active category.
2. Before asking, check whether a memorized conflict resolution already matches the current category and `appliesWhen` conditions.
3. If one matches, apply its `chosenSide` without asking again.
4. If none matches, ask the user which side should win.
5. If the answer appears reusable, memorize it automatically with an optional rationale and tell the user.

## Examples

### Non-contradiction (apply both)
- Personal preference: extract repeated code in review comments
- Project rule: use tabs in TypeScript
- These are in different categories — no contradiction. Apply both.

### Contradiction (ask before acting)
- Personal preference: break repetition into helpers (category: `code_review`)
- Project rule: keep logic inline in this subsystem (category: `code_review`)
- Same category, conflicting direction. Ask the user which rule should govern.

### Memorized contradiction resolution (apply without asking)
- Category: `code_review`
- The same kind of conflict has already been memorized with matching `appliesWhen` conditions
- Apply the memorized `chosenSide` without asking again.

## Important

- Do not repeatedly ask for the same already-memorized preference.
- Check for an existing memorized category-level conflict resolution before asking the user.
