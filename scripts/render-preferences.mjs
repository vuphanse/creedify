import { existsSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createContext } from "../src/context.mjs";
import {
	FileError,
	guardPath,
	isSameFile,
	ownFolder,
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
	holdsBlock,
	updateBlocks,
	withBlocks,
} from "../src/preferences/installed.mjs";
import {
	getHomeDir,
	loadLayers,
	localPreferencesPath,
	renderBody,
} from "../src/preferences/layers.mjs";
import { LockError, openRecord } from "../src/record.mjs";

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

// Codex reads AGENTS.md; a block left in instructions.md would be a stale copy, unless that name
// leads to a file that an agent does read. Gives false when the file was left as it is.
function clearLegacyBlock(ctx) {
	const legacyFile = join(ctx.home, ".codex", "instructions.md");
	const live = AGENTS.some(({ file }) =>
		isSameFile(legacyFile, join(ctx.home, file)),
	);
	if (live || !existsSync(legacyFile)) return true;
	return editFile(ctx, legacyFile, (text) => {
		const found = readBlock(text);
		if (!found) return text;
		const rest = removeBlock(text, found.before.endsWith("\n\n") ? "\n" : "");
		return rest.trim() ? rest : null;
	});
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
	const cleared =
		!detected.some(({ name }) => name === "codex") || clearLegacyBlock(ctx);

	if (detected.length === 0) {
		console.log("No supported assistant homes detected. Nothing rendered.");
	} else if (rendered.length > 0) {
		console.log(
			`Rendered preferences for: ${rendered.map(({ name }) => name).join(", ")}`,
		);
	}
	return cleared && rendered.length === detected.length;
}

// Where creedify installed the block it says which agents have it and what is in it, so the block
// is written as the memorize command writes it.
async function render(ctx, localFile) {
	// The lock would make the folder in a home that creedify has not touched.
	if (!existsSync(ownFolder(ctx))) return renderDetected(ctx, localFile);
	const onRecord = () => holdsBlock(openRecord(ctx));
	return withBlocks(ctx, onRecord, (installed) => {
		if (!installed) return renderDetected(ctx, localFile);
		const problems = updateBlocks(ctx, localFile);
		for (const problem of problems) {
			console.error(`${problem}; left as it is`);
		}
		const onCodex = openRecord(ctx).data.items.some(
			(item) => item?.kind === "block" && item.target === "codex",
		);
		const cleared = !onCodex || clearLegacyBlock(ctx);
		return cleared && !problems.length;
	});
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
		if (!(await render(ctx, localFile))) process.exitCode = 1;
	} catch (error) {
		const what =
			error instanceof LockError
				? "No rules block was written"
				: "Not every rules block could be written";
		console.error(`${what}: ${error.message}`);
		process.exitCode = 1;
	}
}
