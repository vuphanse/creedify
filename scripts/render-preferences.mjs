import { isUtf8 } from "node:buffer";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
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

const { values } = parseArgs({
	options: {
		home: { type: "string" },
		"local-file": { type: "string" },
	},
});

const homeDir = getHomeDir(values.home);
const body = renderBody(
	loadLayers({
		repoRoot: join(import.meta.dirname, ".."),
		localFile: localPreferencesPath(homeDir, values["local-file"]),
	}),
);

function readText(file) {
	if (!existsSync(file)) return null;
	const bytes = readFileSync(file);
	// Decoding would replace the bad bytes, and writing back would lose them for good.
	if (!isUtf8(bytes)) throw new BlockError("not UTF-8 text");
	return bytes.toString("utf8");
}

// `change` returns the new text, or null to delete the file.
function editFile(file, change) {
	try {
		const text = readText(file);
		const next = change(text);
		if (next === null) rmSync(file);
		else if (next !== text) writeFileSync(file, next);
		return true;
	} catch (error) {
		if (!(error instanceof BlockError)) throw error;
		console.error(`${file}: ${error.message}; left as it is`);
		process.exitCode = 1;
		return false;
	}
}

const detected = [
	{ name: "codex", marker: ".codex", file: ".codex/AGENTS.md" },
	{ name: "claude", marker: ".claude", file: ".claude/CLAUDE.md" },
	{ name: "antigravity", marker: ".gemini/config", file: ".gemini/AGENTS.md" },
].filter((target) => existsSync(join(homeDir, target.marker)));

const rendered = detected.filter((target) =>
	editFile(join(homeDir, target.file), (text) => writeBlock(text, body).text),
);

// Codex reads AGENTS.md; a block left in instructions.md would be a stale copy.
const legacyFile = join(homeDir, ".codex", "instructions.md");
if (
	detected.some((target) => target.name === "codex") &&
	existsSync(legacyFile)
) {
	editFile(legacyFile, (text) => {
		const found = readBlock(text);
		if (!found) return text;
		const rest = removeBlock(text, found.before.endsWith("\n\n") ? "\n" : "");
		return rest.trim() ? rest : null;
	});
}

if (detected.length === 0) {
	console.log("No supported assistant homes detected. Nothing rendered.");
} else if (rendered.length > 0) {
	console.log(
		`Rendered preferences for: ${rendered.map((target) => target.name).join(", ")}`,
	);
}
