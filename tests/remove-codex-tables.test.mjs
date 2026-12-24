// Tables that the user put under creedify's Codex server, such as the approval of one tool.
import assert from "node:assert/strict";
import { test } from "node:test";
import { parse } from "smol-toml";
import { CONFIG, items, STATE } from "./helpers/install.mjs";
import { runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

const APPROVAL = '[mcp_servers.fx.tools.a]\napproval_mode = "approve"\n';
const BOTH = ["--parts", "fx-skills,fx-mcp", "--targets", "claude,codex"];

const addApproval = (s) => s.write(CONFIG, `${s.read(CONFIG)}\n${APPROVAL}`);
// smol-toml makes objects without a prototype, which a strict comparison tells apart.
const server = (s) => structuredClone(parse(s.read(CONFIG)).mcp_servers.fx);
const onCodex = (s) =>
	items(s, "mcp").filter((item) => item.target === "codex");

async function approved() {
	const s = sandbox();
	await runOk(s, [...BOTH, "--yes"]);
	addApproval(s);
	return s;
}

const REMOVALS = {
	"the remove command": (s) => runOk(s, ["remove", "--yes"]),
	"unticking the part": (s) => runOk(s, [], { parts: ["fx-skills"] }),
	"unticking the agent": (s) => runOk(s, [], { targets: ["claude"] }),
	"an entry that is no longer declared"(s) {
		s.editPart("fx-mcp", (part) => {
			part.mcp = part.mcp.filter((entry) => entry.target !== "codex");
		});
		return runOk(s, ["--yes"]);
	},
};

for (const [name, removal] of Object.entries(REMOVALS)) {
	test(`${name} leaves a server that the user added a table to, and says so`, async () => {
		const s = await approved();
		const config = s.read(CONFIG);
		const run = await removal(s);
		assert.equal(s.read(CONFIG), config);
		const [line, ...more] = run.out
			.slice(run.out.lastIndexOf("Skipped:"))
			.split("\n")
			.filter((text) => text.includes("MCP server fx"));
		assert.deepEqual(more, []);
		assert.match(line, /you added tools\.a under it/);
		assert.match(line, /so the server and what you added stay/);
		assert.match(line, /delete \[mcp_servers\.fx\] and .* by hand/);
		if (s.exists(STATE)) assert.deepEqual(onCodex(s), []);
	});
}

test("a table added after the preview stops the removal of its server", async () => {
	const s = sandbox();
	await runOk(s, [...BOTH, "--yes"]);
	let config;
	const run = await s.run(["remove"], {
		confirm() {
			addApproval(s);
			config = s.read(CONFIG);
			return true;
		},
	});
	assert.equal(run.code, 1, run.out);
	assert.match(run.out, /MCP server fx: changed after the preview/);
	assert.equal(s.read(CONFIG), config);
	assert.equal(onCodex(s).length, 1);

	const again = await runOk(s, ["remove", "--yes"]);
	assert.match(again.out, /you added tools\.a under it/);
	assert.equal(s.read(CONFIG), config);
	assert.ok(!s.exists(STATE));
});

test("an update changes the server without a question and leaves the user's table", async () => {
	const s = await approved();
	s.editPart("fx-mcp", (part) => {
		for (const { entry } of part.mcp) entry.args = ["mcp", "--new"];
	});
	const run = await runOk(s, []);
	assert.deepEqual(
		run.asked.filter((entry) => entry.type === "mcp"),
		[],
	);
	assert.deepEqual(server(s), {
		command: "fx",
		args: ["mcp", "--new"],
		tools: { a: { approval_mode: "approve" } },
	});
	assert.equal(onCodex(s).length, 1);
});

test("the user's own earlier server comes back with the table beside it", async () => {
	const s = sandbox();
	s.write(CONFIG, '[mcp_servers.fx]\ncommand = "own-fx"\n');
	await runOk(s, BOTH, { "mcp:codex:fx": "ours" });
	addApproval(s);
	await runOk(s, ["remove", "--yes"]);
	assert.deepEqual(server(s), {
		command: "own-fx",
		tools: { a: { approval_mode: "approve" } },
	});
	assert.ok(!s.exists(STATE));
});

test("a table that is part of creedify's entry is not the user's", async () => {
	const withEnv = async () => {
		const s = sandbox();
		s.editPart("fx-mcp", (part) => {
			for (const { entry } of part.mcp) entry.env = { MODE: "plain" };
		});
		await runOk(s, [...BOTH, "--yes"]);
		assert.match(s.read(CONFIG), /^\[mcp_servers\.fx\.env\]$/m);
		return s;
	};
	const s = await withEnv();
	await runOk(s, ["remove", "--yes"]);
	assert.ok(!s.exists(CONFIG));

	const edited = await withEnv();
	edited.write(CONFIG, `${edited.read(CONFIG)}MINE = "1"\n`);
	const config = edited.read(CONFIG);
	const run = await runOk(edited, ["remove", "--yes"]);
	assert.match(run.out, /MCP server fx: it differs in: env/);
	assert.equal(edited.read(CONFIG), config);
});
