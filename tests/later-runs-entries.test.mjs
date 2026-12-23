// MCP entries that only one place holds are saved before that place is written over, and a copy
// that a report names exists.
import assert from "node:assert/strict";
import { readFileSync, rmSync } from "node:fs";
import { test } from "node:test";
import { CONFIG } from "./helpers/install.mjs";
import { editState, runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

const CLAUDE = ".claude.json";
const ID = "mcp:claude:fx";
const MINE = { command: "fx", args: ["mine"] };

async function installed(targets = "claude", prepare = () => {}, answers) {
	const s = sandbox();
	prepare(s);
	await runOk(
		s,
		["--parts", "fx-mcp", "--targets", targets],
		answers ?? { confirm: true },
	);
	return s;
}

const entryOf = (s) => s.json(CLAUDE).mcpServers.fx;

function setEntry(s, entry) {
	const data = s.exists(CLAUDE) ? s.json(CLAUDE) : {};
	data.mcpServers ??= {};
	if (entry) data.mcpServers.fx = entry;
	else delete data.mcpServers.fx;
	s.write(CLAUDE, JSON.stringify(data));
}

// The saved copies that hold `text`.
const copies = (s, folder, text) =>
	s
		.backupCopiesOf(folder)
		.filter((path) => /\.(json|toml)$/.test(path))
		.filter((path) => readFileSync(path, "utf8").includes(text));

test("an entry the user edited is saved before creedify's replaces it", async () => {
	const s = await installed();
	setEntry(s, MINE);
	const run = await runOk(s, [], { [ID]: "ours", confirm: true });
	assert.deepEqual(entryOf(s).args, ["mcp"]);
	assert.equal(copies(s, "claude-mcp", '"mine"').length, 1);
	assert.match(run.out, /saved in ~\/\.creedify\/backups\/.*claude-mcp/);

	// Creedify's own earlier value needs no copy.
	s.editPart("fx-mcp", (part) => (part.mcp[0].entry.args = ["mcp", "--new"]));
	const update = await runOk(s, ["--yes"]);
	assert.doesNotMatch(update.out, /claude-mcp/);
});

// As a run leaves it that was cut off between removing the user's entry and adding its own.
function cutOff(s) {
	setEntry(s, null);
	editState(s, (record) => {
		const item = record.items.find(
			(other) => other.kind === "mcp" && other.target === "claude",
		);
		item.status = "pending";
		item.before = { present: true, value: MINE };
	});
}

test("an edited entry held only by a cut off change is saved", async () => {
	const s = await installed();
	cutOff(s);
	const run = await runOk(s, [], { confirm: true });
	assert.deepEqual(entryOf(s).args, ["mcp"]);
	assert.equal(copies(s, "claude-mcp", '"mine"').length, 1);
	assert.match(run.out, /saved in .*claude-mcp/);

	const removed = await installed();
	cutOff(removed);
	const out = await runOk(removed, ["remove", "fx-mcp", "--yes"]);
	assert.equal(copies(removed, "claude-mcp", '"mine"').length, 1);
	assert.match(out.out, /saved in .*claude-mcp/);
	// Nothing else was installed, so the record is gone with the part.
	assert.ok(!removed.exists(".creedify/state.json"));

	// The change had been made, and only the record did not say so.
	const made = await installed();
	cutOff(made);
	setEntry(made, { command: "fx", args: ["mcp"] });
	made.editPart("fx-skills", (part) => (part.label = "Skills"));
	await runOk(made, ["--parts", "fx-mcp,fx-skills", "--yes"]);
	await runOk(made, ["remove", "fx-mcp", "--yes"]);
	assert.equal(copies(made, "claude-mcp", '"mine"').length, 1);
});

const OWN = `[mcp_servers.fx]\ncommand = "own-fx"\n`;

const overOwn = () =>
	installed("codex", (s) => s.write(CONFIG, OWN), {
		"mcp:codex:fx": "ours",
		confirm: true,
	});

test("a copy of an earlier entry that the report names exists", async () => {
	const s = await overOwn();
	s.write(CONFIG, s.read(CONFIG).replace('"mcp"', '"changed"'));
	const kept = await runOk(s, ["remove", "fx-mcp", "--yes"]);
	assert.match(kept.out, /in the copy of ~\/\.codex\/config\.toml/);
	assert.ok(copies(s, ".codex", "own-fx").length);
	assert.deepEqual(s.backupCopiesOf("codex-mcp"), []);

	const gone = await overOwn();
	rmSync(gone.path(".creedify/backups"), { recursive: true });
	gone.write(CONFIG, gone.read(CONFIG).replace('"mcp"', '"changed"'));
	const saved = await runOk(gone, ["remove", "fx-mcp", "--yes"]);
	assert.equal(copies(gone, "codex-mcp", "own-fx").length, 1);
	assert.match(saved.out, /now in ~\/\.creedify\/backups\/.*codex-mcp/);
	assert.doesNotMatch(saved.out, /in the copy of/);
});
