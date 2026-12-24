import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { createContext } from "../src/context.mjs";
import { attempt, guardPath, replaceFile } from "../src/files.mjs";
import { renderInstalled } from "../src/preferences/installed.mjs";
import {
	getHomeDir,
	localPreferencesPath,
	normalizePreferences,
	readJson,
} from "../src/preferences/layers.mjs";
import { LockError, openRecord, withLock } from "../src/record.mjs";
import { settleInterrupted } from "../src/settle.mjs";
import { renderDetected } from "./render-preferences.mjs";

const LOCK_WAIT = 5_000;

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
const ctx = createContext({
	home: homeDir,
	env: process.env,
	repoRoot: join(import.meta.dirname, ".."),
});

function readPreferences(path) {
	if (!existsSync(path)) return { selectedProfile: "personal" };
	try {
		return readJson(path);
	} catch (error) {
		if (error.name !== "SyntaxError") throw error;
		// The parser's own message can quote what the file holds.
		throw new Error(`${ctx.tilde(file)} is not valid JSON`, { cause: error });
	}
}

function save() {
	// The file may be a link, which replacing it by its own name would undo.
	const real = guardPath(ctx, file);
	const data = normalizePreferences(readPreferences(real));
	const entries = data.preferences[key];
	const index = entries.findIndex((entry) => entry.id === nextEntry.id);
	if (index !== -1 && !values.replace) {
		throw new Error(`Preference id already exists: ${nextEntry.id}`);
	}
	if (index === -1) entries.push(nextEntry);
	else entries[index] = nextEntry;

	attempt(ctx, "write", file, () => {
		mkdirSync(dirname(real), { recursive: true, mode: 0o700 });
		const stat = statSync(real, { throwIfNoEntry: false });
		const text = `${JSON.stringify(data, null, 2)}\n`;
		replaceFile(real, text, stat && stat.mode & 0o7777);
	});
}

function render() {
	const store = openRecord(ctx);
	if (!store.exists) {
		if (renderDetected(homeDir, file)) return;
		throw new Error("Not every rules block could be written.");
	}
	// Once creedify has a record, only the agents it installed the block for get it.
	if (!store.data.items.some((item) => item?.kind === "block")) {
		console.log(
			"No rules block is installed, so none was written; it comes with working-setup, through ./install.sh",
		);
		return;
	}
	settleInterrupted(ctx, store);
	for (const target of renderInstalled(ctx, store, { localFile: file })) {
		console.log(`Updated the rules block for ${target}`);
	}
}

function failure(error) {
	if (saved) return `The preference is saved. ${error.message}`;
	return error instanceof LockError
		? `Nothing was saved, so run this again: ${error.message}`
		: `Nothing was saved. ${error.message}`;
}

let saved = false;
try {
	// Two runs at once would each write the file without the other's rule, so the lock covers all
	// of it, wherever the file is.
	const work = () => {
		save();
		saved = true;
		console.log(`Added ${kind}: ${nextEntry.id}`);
		render();
	};
	await withLock(ctx, work, { wait: LOCK_WAIT });
} catch (error) {
	console.error(failure(error));
	process.exitCode = 1;
}
