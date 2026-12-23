import assert from "node:assert/strict";
import { test } from "node:test";
import { main, parseCommand, UsageError } from "../src/cli.mjs";

const defaults = {
	action: "install",
	parts: null,
	targets: null,
	extraParts: [],
	yes: false,
	dryRun: false,
	installClis: false,
};

const parses = (argv, changed) =>
	assert.deepEqual(parseCommand(argv), { ...defaults, ...changed }, `${argv}`);

test("options", () => {
	parses([], {});
	parses(["--yes"], { yes: true });
	parses(["--dry-run"], { dryRun: true });
	parses(["--install-clis"], { installClis: true });
	parses(["--parts", "a"], { parts: ["a"] });
	parses(["--parts=a,b"], { parts: ["a", "b"] });
	parses(["--parts", "a, b,,a", "--parts", "c"], { parts: ["a", "b", "c"] });
	parses(["--targets", "claude,codex"], { targets: ["claude", "codex"] });
	parses(["--extra-parts", "/x,y", "--extra-parts", "/z"], {
		extraParts: ["/x,y", "/z"],
	});
	parses(["remove"], { action: "remove" });
	parses(["remove", "a", "b"], { action: "remove", parts: ["a", "b"] });
	parses(["--yes", "remove", "--dry-run", "a,b"], {
		action: "remove",
		parts: ["a", "b"],
		yes: true,
		dryRun: true,
	});

	for (const argv of [
		["--nope"],
		["-y"],
		["a"],
		["install"],
		["--parts"],
		["--parts", ""],
		["--parts", " , "],
		["--parts", "--yes"],
		["--targets", ""],
		["--extra-parts", ""],
		["--yes=no"],
		["remove", "--targets", "claude"],
		["remove", "--parts", "a"],
		["remove", "--extra-parts", "/x"],
		["remove", "--install-clis"],
		["remove", ""],
	]) {
		assert.throws(() => parseCommand(argv), UsageError, `${argv}`);
	}
});

async function runMain(argv) {
	const lines = [];
	const code = await main(argv, { out: (line) => lines.push(line) });
	return { code, lines };
}

test("main answers a wrong command line with the reason and 2", async () => {
	const r = await runMain(["--nope"]);
	assert.equal(r.code, 2);
	assert.match(r.lines.join("\n"), /--nope/);
	assert.match(r.lines.join("\n"), /Usage: \.\/install\.sh/);
});

test("main says an action it cannot do yet is not available", async () => {
	for (const [argv, action] of [
		[["--yes"], "install"],
		[["remove"], "remove"],
	]) {
		const r = await runMain(argv);
		assert.equal(r.code, 2);
		assert.equal(r.lines.length, 1);
		assert.match(r.lines[0], new RegExp(`${action}.*not available yet`, "i"));
	}
});
