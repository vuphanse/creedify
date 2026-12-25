// The objects and tables that creedify made around its values, as the record has them for each file.
import { resolve } from "node:path";
import { fileOnRecord, readManaged, recordName } from "./files.mjs";
import { getAt, parseJson, pruneEmpty } from "./json-settings.mjs";
import { hasTable, pruneToml } from "./toml-settings.mjs";

const listOf = (entry) =>
	Array.isArray(entry?.containers) ? entry.containers : [];

export const containersOf = (ctx, store, path) =>
	listOf(fileOnRecord(ctx, store, path));

// A file on record can have any name where a link leads to it, so its text tells what it is.
const isJson = (text) => /^\uFEFF?\s*\{/.test(text);

function heldIn(text, containers) {
	const doc = isJson(text) && parseJson(text);
	return containers.filter((at) =>
		doc ? getAt(doc, at).present : hasTable(text, at),
	);
}

// Takes those off the record that the file does not hold any more: one that is there later is the
// user's. Saving the record is left to the caller.
export function forgetContainersIn(ctx, store, path) {
	const containers = containersOf(ctx, store, path);
	if (!containers.length) return;
	const text = readManaged(ctx, path) ?? "";
	fileOnRecord(ctx, store, path).containers = heldIn(text, containers);
}

// The same for the file that a change is about, if it is one that creedify writes itself.
export function forgetContainers(ctx, store, { item, at, where }) {
	const isMcp = item.kind === "mcp" && item.target !== "claude";
	const path = isMcp ? ctx.expand(where) : at.file;
	if (path) forgetContainersIn(ctx, store, path);
}

function withoutEmpty(text, containers) {
	if (!isJson(text)) {
		return containers.length ? pruneToml(text, containers) : text;
	}
	const doc = parseJson(text);
	pruneEmpty(doc, containers);
	return JSON.stringify(doc.data);
}

// For the start of a run that writes: takes every file and container off the record that is gone or
// holds nothing. creedify takes its own out in the same write as the last value in them, so an empty
// one is there by the user's hand. Saving the record is left to the caller.
export function forgetEmpty(ctx, { data: { files } }) {
	for (const [name, entry] of Object.entries(files)) {
		const path = resolve(ctx.home, name);
		try {
			// Where a link has taken its place, the file is gone as well.
			const isThere = recordName(ctx, path) === name;
			const text = isThere ? readManaged(ctx, path) : null;
			if (text === null) {
				delete files[name];
				continue;
			}
			const rest = withoutEmpty(text, listOf(entry));
			if (!rest.trim() || rest === "{}") entry.created = false;
			entry.containers = heldIn(rest, listOf(entry));
		} catch {
			// A change to a file that cannot be read says so itself.
		}
	}
}
