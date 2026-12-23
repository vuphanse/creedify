import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { createContext } from "../src/context.mjs";
import { renderInstalled } from "../src/preferences/installed.mjs";
import {
	getHomeDir,
	localPreferencesPath,
	normalizePreferences,
	readJson,
} from "../src/preferences/layers.mjs";
import { openRecord, withLock } from "../src/record.mjs";
import { settleInterrupted } from "../src/settle.mjs";

const KIND_TO_KEY = {
	hard: "hard",
	conditional: "conditional",
	"repeatable-action": "repeatableActions",
	"conflict-resolution": "conflictResolutions",
};

const { values } = parseArgs({
	options: {
		file: { type: "string" },
		home: { type: "string" },
		kind: { type: "string" },
		id: { type: "string" },
		category: { type: "string" },
		scope: { type: "string", default: "global" },
		"applies-when": { type: "string", multiple: true },
		rule: { type: "string" },
		replace: { type: "boolean", default: false },
		"when-personal-rule": { type: "string" },
		"when-external-rule": { type: "string" },
		"chosen-side": { type: "string" },
		rationale: { type: "string" },
	},
});

const kind = values.kind;
const key = KIND_TO_KEY[kind];
if (!key) {
	console.error(
		`Invalid --kind: ${kind}. Must be one of: ${Object.keys(KIND_TO_KEY).join(", ")}`,
	);
	process.exit(1);
}

// One incomplete entry would break every later render, so nothing is written without these.
const required = ["id", "category"];
if (kind !== "conflict-resolution") required.push("rule");
const missing = required.filter((name) => !values[name]);
if (missing.length > 0) {
	console.error(`Missing ${missing.map((name) => `--${name}`).join(", ")}`);
	process.exit(1);
}

const nextEntry = {
	id: values.id,
	category: values.category,
	scope: values.scope,
	appliesWhen: values["applies-when"] || [],
	rule: values.rule,
	source: "user-confirmed",
	createdAt: new Date().toISOString(),
};

if (kind === "conflict-resolution") {
	if (
		!values["when-personal-rule"] ||
		!values["when-external-rule"] ||
		!values["chosen-side"]
	) {
		console.error(
			"conflict-resolution requires --when-personal-rule, --when-external-rule, and --chosen-side",
		);
		process.exit(1);
	}
	nextEntry.whenPersonalRule = values["when-personal-rule"];
	nextEntry.whenExternalRule = values["when-external-rule"];
	nextEntry.chosenSide = values["chosen-side"];
	if (values.rationale) nextEntry.rationale = values.rationale;
	delete nextEntry.rule;
}

const homeDir = getHomeDir(values.home);
const file = localPreferencesPath(homeDir, values.file);
const data = normalizePreferences(
	existsSync(file) ? readJson(file) : { selectedProfile: "personal" },
);
const entries = data.preferences[key];
const index = entries.findIndex((entry) => entry.id === nextEntry.id);

if (index !== -1 && !values.replace) {
	throw new Error(`Preference id already exists: ${nextEntry.id}`);
}
if (index === -1) entries.push(nextEntry);
else entries[index] = nextEntry;

mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
console.log(`Added ${kind}: ${nextEntry.id}`);

const ctx = createContext({
	home: homeDir,
	env: process.env,
	repoRoot: join(import.meta.dirname, ".."),
});

// Once creedify has a record, only the agents it installed the block for get it.
async function renderBlocks() {
	const record = openRecord(ctx);
	if (!record.exists) return false;
	if (!record.data.items.some((item) => item?.kind === "block")) {
		console.log(
			"No rules block is installed, so none was written; it comes with working-setup, through ./install.sh",
		);
		return true;
	}
	await withLock(ctx, async () => {
		const store = openRecord(ctx);
		settleInterrupted(ctx, store);
		for (const target of renderInstalled(ctx, store, { localFile: file })) {
			console.log(`Updated the rules block for ${target}`);
		}
	});
	return true;
}

try {
	if (!(await renderBlocks())) {
		const renderScript = join(import.meta.dirname, "render-preferences.mjs");
		const renderArgs = ["--home", homeDir, "--local-file", file];
		// The render script reports its own failures, so only its exit code is passed on.
		const render = spawnSync(process.execPath, [renderScript, ...renderArgs], {
			stdio: "inherit",
		});
		process.exitCode = render.status ?? 1;
	}
} catch (error) {
	console.error(`The preference is saved. ${error.message}`);
	process.exitCode = 1;
}
