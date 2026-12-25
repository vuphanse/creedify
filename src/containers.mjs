// The objects and tables that creedify made around its values, as the record has them for each file.
import { fileOnRecord, readManaged } from "./files.mjs";
import { getAt, parseJson } from "./json-settings.mjs";
import { hasTable } from "./toml-settings.mjs";

export function containersOf(ctx, store, path) {
	const containers = fileOnRecord(ctx, store, path)?.containers;
	return Array.isArray(containers) ? containers : [];
}

// Takes those off the record that the file does not hold any more: one that is there later is the
// user's. Saving the record is left to the caller.
export function forgetContainersIn(ctx, store, path) {
	const containers = containersOf(ctx, store, path);
	if (!containers.length) return;
	const text = readManaged(ctx, path) ?? "";
	const doc = path.endsWith(".toml") ? null : parseJson(text);
	fileOnRecord(ctx, store, path).containers = containers.filter((at) =>
		doc ? getAt(doc, at).present : hasTable(text, at),
	);
}

// The same for the file that a change is about, if it is one that creedify writes itself.
export function forgetContainers(ctx, store, { item, at, where }) {
	const isMcp = item.kind === "mcp" && item.target !== "claude";
	const path = isMcp ? ctx.expand(where) : at.file;
	if (path) forgetContainersIn(ctx, store, path);
}
