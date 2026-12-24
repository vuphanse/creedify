import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { FileError, readManaged } from "../files.mjs";

const PREFERENCE_KEYS = [
	"hard",
	"conditional",
	"repeatableActions",
	"conflictResolutions",
];

// Rules from these sources restate the priority paragraph, so they are not listed again.
const UNLISTED_SOURCES = [
	"shared-base",
	"user-approved-policy",
	"user-approved-design",
];

export function getHomeDir(explicitHome) {
	return explicitHome || process.env.HOME || homedir();
}

export function localPreferencesPath(homeDir, explicitFile) {
	return explicitFile || join(homeDir, ".creedify", "preferences.local.json");
}

// Undefined when there is no such file.
export function readLocal(ctx, file) {
	const text = readManaged(ctx, file);
	if (text === null) return undefined;
	try {
		return JSON.parse(text);
	} catch {
		// The parser's own message can quote what the file holds.
		throw new FileError(`${ctx.tilde(file)}: is not valid JSON`);
	}
}

const readOwn = (file) => JSON.parse(readFileSync(file, "utf8"));

export function normalizePreferences(data = {}) {
	const preferences = {};
	for (const key of PREFERENCE_KEYS) {
		preferences[key] = data.preferences?.[key] ?? [];
	}
	return { ...data, preferences };
}

function mergeLayers(layers) {
	const [first, ...rest] = layers.map(normalizePreferences);
	for (const layer of rest) {
		for (const key of PREFERENCE_KEYS) {
			const merged = new Map();
			for (const entry of [
				...first.preferences[key],
				...layer.preferences[key],
			]) {
				merged.set(entry.id, entry);
			}
			first.preferences[key] = [...merged.values()];
		}
	}
	return first;
}

// A part declares a flat list; as in the profiles, a rule with conditions is a conditional one.
function partLayer(rules) {
	const conditional = (rule) => rule.appliesWhen?.length > 0;
	return {
		preferences: {
			hard: rules.filter((rule) => !conditional(rule)),
			conditional: rules.filter(conditional),
		},
	};
}

export function loadLayers(ctx, { localFile, profile, partRules = [] } = {}) {
	const folder = join(ctx.repoRoot, "preferences");
	const local = localFile && readLocal(ctx, localFile);
	const name = profile ?? local?.selectedProfile ?? "personal";
	const profileFile = join(folder, "profiles", `${name}.json`);
	// The user writes the name, and a path would lead out of the folder.
	if (basename(`${name}`) !== name || !existsSync(profileFile)) {
		throw new Error(`Unknown selectedProfile: ${name}`);
	}
	return mergeLayers([
		readOwn(join(folder, "base.json")),
		readOwn(profileFile),
		partLayer(partRules),
		local ?? {},
	]);
}

function categoryTitle(category) {
	const text = category.replace(/_/g, " ");
	return text.charAt(0).toUpperCase() + text.slice(1);
}

export function renderBody(data) {
	const { hard, conditional, repeatableActions } = data.preferences;
	const lines = [
		"These are my working preferences. They apply to all work in every project, not only to writing code.",
		"",
		"Priority: my preferences come first. If a plugin, skill or project rule covers a different category, follow both. If they conflict within the same category (the headings below), ask me which applies unless a saved resolution exists, and after I choose one that could recur, save it automatically and tell me.",
	];

	const groups = new Map();
	for (const pref of hard) {
		if (!groups.has(pref.category)) groups.set(pref.category, []);
		groups.get(pref.category).push(pref);
	}
	for (const [category, prefs] of groups) {
		lines.push("", `### ${categoryTitle(category)}`);
		for (const pref of prefs) lines.push(`- ${pref.rule}`);
	}

	const listed = conditional.filter(
		(pref) => !UNLISTED_SOURCES.includes(pref.source),
	);
	if (listed.length > 0) {
		lines.push("", "### Conditional");
		for (const pref of listed) {
			lines.push(`- **${pref.id}** (${pref.category}): ${pref.rule}`);
		}
	}

	if (repeatableActions.length > 0) {
		lines.push("", "### Repeatable Actions");
		for (const pref of repeatableActions) {
			const scope = pref.scope !== "global" ? ` [${pref.scope}]` : "";
			lines.push(`- **${pref.id}**${scope}: ${pref.rule}`);
		}
	}

	return lines.join("\n");
}
