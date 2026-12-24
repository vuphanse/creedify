// What the older ai-pref-nsync setup left behind: a preferences file to take over, and documents
// that stay where they are.
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { homeRelative, ProtectedFileError, readManaged } from "./files.mjs";
import {
	loadLayers,
	localPreferencesPath,
	renderBody,
} from "./preferences/layers.mjs";
import { installedAgents } from "./record.mjs";

const FOLDER = "~/.ai-pref-nsync";

// The part that renders the block, when this run installs it or an earlier one did.
export const rendererOf = (store, parts, install) =>
	parts.find(
		(part) =>
			part.rendersRules &&
			(install.includes(part.id) ||
				installedAgents(store.data, part.id).length),
	);

const isObject = (value) =>
	value !== null && typeof value === "object" && !Array.isArray(value);

// Why the file could not be used, without quoting what it holds.
function problemWith(ctx, file) {
	try {
		if (!isObject(JSON.parse(readManaged(ctx, file)))) {
			return "it does not hold preferences";
		}
		renderBody(loadLayers(ctx, { localFile: file, profile: "personal" }));
		return null;
	} catch (error) {
		if (error instanceof ProtectedFileError) return error.message;
		return error.name === "SyntaxError"
			? "it is not valid JSON"
			: "it does not hold preferences in the form creedify reads";
	}
}

// Null when there is nothing to take over. Otherwise the two files, and why the old one cannot
// be taken when it cannot.
export function olderPreferences(ctx) {
	const file = ctx.expand(`${FOLDER}/preferences.local.json`);
	const to = localPreferencesPath(ctx.home);
	const there = (path) => lstatSync(path, { throwIfNoEntry: false });
	if (!there(file) || there(to)) return null;
	return {
		file,
		to,
		problem: problemWith(ctx, file),
		kept: {
			kind: "import",
			target: null,
			location: homeRelative(ctx, file),
			declined: true,
		},
	};
}

export function localDocsNote(ctx) {
	const folder = join(ctx.expand(FOLDER), "local-docs");
	if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) return [];
	return [
		`Documents live in ${ctx.tilde(folder)}, and the rules block now names ~/.creedify/local-docs; creedify moves nothing.`,
	];
}
