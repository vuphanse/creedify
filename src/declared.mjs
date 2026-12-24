// What a part's definition asks for, found without looking at the machine. Which of two parts
// supplies a skill is settled elsewhere.
import { basename } from "node:path";
import { homeRelative } from "./files.mjs";
import { matcherKey } from "./json-settings.mjs";
import { TARGETS } from "./targets.mjs";

const HOOKS_FILE = "~/.claude/settings.json";

// Each as `{ kind, target, location, value, at }`, in the order the part declares them.
export function declaredItems(ctx, part, targets) {
	const found = [];
	const fileItem = (kind, target, file, location, value, at) => {
		const path = ctx.expand(file);
		found.push({
			kind,
			target,
			location: JSON.stringify([homeRelative(ctx, path), ...location]),
			value,
			at: { file: path, ...at },
		});
	};
	const mine = (entries) =>
		entries.filter((entry) => targets.includes(entry.target));

	for (const { target, file, path, value } of mine(part.settings)) {
		fileItem("key", target, file, path, value, { path });
	}
	for (const { target, file, path, add } of mine(part.lists)) {
		for (const entry of add) {
			fileItem("list", target, file, [...path, entry], entry, { path, entry });
		}
	}
	for (const hook of targets.includes("claude") ? part.hooks : []) {
		const { event, matcher } = hook;
		found.push({
			kind: "hook",
			target: "claude",
			location: JSON.stringify([event, matcherKey(matcher), hook.hook.command]),
			value: hook.hook,
			at: { file: ctx.expand(HOOKS_FILE), hook },
		});
	}
	for (const { target, name, entry } of mine(part.mcp)) {
		const location = name;
		found.push({ kind: "mcp", target, location, value: entry, at: {} });
	}
	return found;
}

const declaredSkill = (part, { target, location }) =>
	part.skills.find(
		({ name, targets }) =>
			name === basename(location) && targets.includes(target),
	);

// `staged` is what the part's CLI wrote in this run, if it has been run.
function declaresSkill(part, item, staged) {
	if (declaredSkill(part, item)) return true;
	if (!part.skillCommand) return false;
	const listed = staged?.get(item.target);
	// What a CLI writes is not known until it has been run.
	return listed
		? listed.has(basename(item.location))
		: item.source === "bundle";
}

// Where a part that declares this skill gets it from, in the words of a record's `source`.
export const sourceOf = (part, item) =>
	declaredSkill(part, item)?.from ?? "bundle";

// Whether the definition of `part` asks for this item, the rules block included.
export function declares(ctx, part, item, staged) {
	const { kind, target, location } = item;
	if (!part.targets.includes(target)) return false;
	if (kind === "skill") return declaresSkill(part, item, staged);
	if (kind === "block") {
		// A damaged record can name an agent that there is not.
		const { instructions } = TARGETS.find((t) => t.id === target) ?? {};
		return part.rendersRules && instructions === `~/${location}`;
	}
	return declaredItems(ctx, part, [target]).some(
		(item) => item.kind === kind && item.location === location,
	);
}
