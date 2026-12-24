import {
	existsSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { isSameFile, utf8Text } from "../src/files.mjs";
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

function readText(file) {
	if (!existsSync(file)) return null;
	const text = utf8Text(readFileSync(file));
	if (text === null) throw new BlockError("not UTF-8 text");
	return text;
}

// `change` returns the new text, or null to delete the file. Gives false for a file that was left
// as it is because of what is in it.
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
		return false;
	}
}

// Writes the block for every agent that is found, and says whether every file could be edited.
export function renderDetected(homeDir, localFile) {
	const body = renderBody(
		loadLayers({ repoRoot: join(import.meta.dirname, ".."), localFile }),
	);
	const detected = AGENTS.filter(({ marker }) =>
		existsSync(join(homeDir, marker)),
	);
	const rendered = detected.filter(({ file }) =>
		editFile(join(homeDir, file), (text) => writeBlock(text, body).text),
	);
	let complete = rendered.length === detected.length;

	// Codex reads AGENTS.md; a block left in instructions.md would be a stale copy, unless that
	// name leads to a file that an agent does read.
	const legacyFile = join(homeDir, ".codex", "instructions.md");
	if (
		detected.some(({ name }) => name === "codex") &&
		existsSync(legacyFile) &&
		!AGENTS.some(({ file }) => isSameFile(legacyFile, join(homeDir, file)))
	) {
		const cleared = editFile(legacyFile, (text) => {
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
	const homeDir = getHomeDir(values.home);
	const localFile = localPreferencesPath(homeDir, values["local-file"]);
	if (!renderDetected(homeDir, localFile)) process.exitCode = 1;
}
