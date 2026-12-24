import { existsSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createContext } from "../src/context.mjs";
import {
	FileError,
	guardPath,
	isSameFile,
	ProtectedFileError,
	readManaged,
} from "../src/files.mjs";
import {
	BlockError,
	readBlock,
	removeBlock,
	writeBlock,
} from "../src/preferences/block.mjs";
import {
	getHomeDir,
	loadLayers,
	localPreferencesPath,
	renderBody,
} from "../src/preferences/layers.mjs";

const AGENTS = [
	{ name: "codex", marker: ".codex", file: ".codex/AGENTS.md" },
	{ name: "claude", marker: ".claude", file: ".claude/CLAUDE.md" },
	{ name: "antigravity", marker: ".gemini/config", file: ".gemini/AGENTS.md" },
];

const LEFT_ALONE = [BlockError, FileError, ProtectedFileError];

// `change` returns the new text, or null to delete the file. Gives false for a file that was left
// as it is because of what is in it or where it leads.
function editFile(ctx, file, change) {
	try {
		const real = guardPath(ctx, file);
		const text = readManaged(ctx, file);
		const next = change(text);
		if (next === null) rmSync(file);
		else if (next !== text) writeFileSync(real, next);
		return true;
	} catch (error) {
		if (!LEFT_ALONE.some((kind) => error instanceof kind)) throw error;
		console.error(`${file}: ${error.message}; left as it is`);
		return false;
	}
}

// Writes the block for every agent that is found, and says whether every file could be edited.
export function renderDetected(ctx, localFile) {
	const body = renderBody(loadLayers(ctx, { localFile }));
	const detected = AGENTS.filter(({ marker }) =>
		existsSync(join(ctx.home, marker)),
	);
	const rendered = detected.filter(({ file }) =>
		editFile(ctx, join(ctx.home, file), (text) => writeBlock(text, body).text),
	);
	let complete = rendered.length === detected.length;

	// Codex reads AGENTS.md; a block left in instructions.md would be a stale copy, unless that
	// name leads to a file that an agent does read.
	const legacyFile = join(ctx.home, ".codex", "instructions.md");
	if (
		detected.some(({ name }) => name === "codex") &&
		existsSync(legacyFile) &&
		!AGENTS.some(({ file }) => isSameFile(legacyFile, join(ctx.home, file)))
	) {
		const cleared = editFile(ctx, legacyFile, (text) => {
			const found = readBlock(text);
			if (!found) return text;
			const rest = removeBlock(text, found.before.endsWith("\n\n") ? "\n" : "");
			return rest.trim() ? rest : null;
		});
		complete &&= cleared;
	}

	if (detected.length === 0) {
		console.log("No supported assistant homes detected. Nothing rendered.");
	} else if (rendered.length > 0) {
		console.log(
			`Rendered preferences for: ${rendered.map(({ name }) => name).join(", ")}`,
		);
	}
	return complete;
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
	const { values } = parseArgs({
		options: {
			home: { type: "string" },
			"local-file": { type: "string" },
		},
	});
	const ctx = createContext({
		home: getHomeDir(values.home),
		env: process.env,
		repoRoot: join(import.meta.dirname, ".."),
	});
	const localFile = localPreferencesPath(ctx.home, values["local-file"]);
	try {
		if (!renderDetected(ctx, localFile)) process.exitCode = 1;
	} catch (error) {
		console.error(`Not every rules block could be written: ${error.message}`);
		process.exitCode = 1;
	}
}
