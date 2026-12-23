// A part whose removal half fails does not go on to its install half.
import assert from "node:assert/strict";
import { test } from "node:test";
import { items, SETTINGS } from "./helpers/install.mjs";
import { runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

test("a failed removal stops its part and what requires it", async () => {
	const s = sandbox({ targets: ["claude"] });
	s.editPart("fx-requires", (part) => (part.requires = ["fx-mcp"]));
	await runOk(s, ["--parts", "fx-mcp,fx-requires", "--yes"]);
	const setting = (name) => ({
		target: "claude",
		file: "~/.claude/settings.json",
		path: [name],
		value: "new",
	});
	s.editPart("fx-mcp", (part) => {
		part.mcp = [];
		part.settings = [setting("fromMcp")];
	});
	s.editPart("fx-requires", (part) => {
		part.settings.push(setting("fromDependant"));
	});
	s.clearCalls();
	s.claude.fail(1, "claude is broken");

	const run = await s.run(["--yes"]);
	assert.equal(run.code, 1, run.out);
	assert.match(run.out, /claude is broken/);
	assert.match(run.out, /fx-mcp: not attempted/);
	assert.match(run.out, /fx-requires: requires fx-mcp, which failed/);
	const settings = s.json(SETTINGS);
	assert.equal(settings.fromMcp, undefined);
	assert.equal(settings.fromDependant, undefined);
	assert.ok(items(s, "mcp").length, "the entry stays on record");
});
