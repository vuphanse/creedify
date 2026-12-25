// creedify writes no comments into config.toml, so each one there is the user's, also in its own MCP
// entry. None goes without a word.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
	afterEachCut,
	cutBeforeWrite,
	repeatAfterEachCut,
} from "./helpers/cut-off.mjs";
import { CONFIG, keyId, questions, STATE } from "./helpers/install.mjs";
import { runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

const PART = ["--parts", "fx-mcp", "--targets", "codex"];
const SERVER = "mcp:codex:fx";
const NOTE = /Comments in a value or MCP server of yours/;

const declare = (s, change) =>
	s.editPart("fx-mcp", (part) => {
		for (const { entry } of part.mcp) Object.assign(entry, change);
	});
const update = (s, answers) => runOk(s, PART, answers);
const quietly = (s) => runOk(s, [...PART, "--yes"]);
const remove = (s) => runOk(s, ["remove", "--yes"]);
const skipped = (run) => run.out.slice(run.out.lastIndexOf("Skipped:"));

// What creedify makes of a file with one key of the user's.
const PLAIN = `model = "mine"

[mcp_servers.fx]
command = "fx"
args = ["mcp"]

[mcp_servers.fx.env]
MODE = "plain"
`;
const COMMENTED = `model = "mine"

# above
[mcp_servers.fx] # header
command = "fx" # command
  # own
args = ["mcp"]   # args

# between
[mcp_servers.fx.env] # env
MODE = "plain" # mode
# below

[mine]
a = 1
`;
const INSIDE = PLAIN.replace('["mcp"]', '[\n  "mcp", # inside\n]');

async function installed(text = PLAIN) {
	const s = sandbox();
	declare(s, { env: { MODE: "plain" } });
	s.write(CONFIG, 'model = "mine"\n');
	await quietly(s);
	assert.equal(s.read(CONFIG), PLAIN);
	s.write(CONFIG, text);
	return s;
}

test("comments in creedify's server outlive its removal", async () => {
	const s = await installed(COMMENTED);
	await remove(s);
	assert.equal(
		s.read(CONFIG),
		`model = "mine"

# above
# header
# command
  # own
# args

# between
# env
# mode
# below

[mine]
a = 1
`,
	);
	assert.ok(!s.exists(STATE));
});

test("one comment after a key stays where the server was, whatever the file ends with", async () => {
	for (const end of ["\n", "", "\r\n"]) {
		const s = await installed(
			PLAIN.trimEnd().replace('"fx"', '"fx" # my note') + end,
		);
		await remove(s);
		const left = `model = "mine"\n\n# my note`;
		assert.equal(s.read(CONFIG), left + (end && "\n"));
	}

	// Nothing but the comment is left of a file that creedify made.
	const made = sandbox();
	await quietly(made);
	made.write(CONFIG, made.read(CONFIG).replace('"fx"', '"fx" # my note'));
	await remove(made);
	assert.equal(made.read(CONFIG), "# my note\n");
});

test("comments in creedify's server stay at their lines when it is updated", async () => {
	const s = await installed(COMMENTED);
	declare(s, { args: ["mcp", "--new"], env: { MODE: "plain", MORE: "1" } });
	const run = await update(s);
	assert.deepEqual(questions(run), []);
	assert.doesNotMatch(run.out, NOTE);
	assert.equal(
		s.read(CONFIG),
		COMMENTED.replace('["mcp"]', '["mcp", "--new"]').replace(
			"# mode\n",
			'# mode\nMORE = "1"\n',
		),
	);
});

test("comments of lines that an update drops get lines of their own", async () => {
	const s = await installed(COMMENTED);
	declare(s, { args: undefined, env: undefined });
	await update(s);
	const after = `model = "mine"

# above
[mcp_servers.fx] # header
command = "fx" # command
  # own
# args
# between
# env
# mode
# below

[mine]
a = 1
`;
	assert.equal(s.read(CONFIG), after);
	await remove(s);
	assert.equal(
		s.read(CONFIG),
		after.replace('[mcp_servers.fx] # header\ncommand = "fx" ', "# header\n"),
	);
});

const OWN = `[mcp_servers.fx] # mine
command = "own" # pinned
args = [ # why
  "a",
]
`;

test("the user's server comes back as it was, with the comments that were added meanwhile", async () => {
	const s = sandbox();
	s.write(CONFIG, OWN);
	const run = await update(s, { [SERVER]: "ours" });
	assert.match(run.out, NOTE);
	assert.doesNotMatch(s.read(CONFIG), /#/);
	await remove(s);
	assert.equal(s.read(CONFIG), OWN);

	await update(s, { [SERVER]: "ours" });
	const added = s
		.read(CONFIG)
		.replace('"fx"', '"fx" # new')
		// Also in the user's text, which has it once.
		.replace("[mcp_servers.fx]", "[mcp_servers.fx] # pinned");
	s.write(CONFIG, added);
	declare(s, { args: ["mcp", "--new"] });
	assert.doesNotMatch((await update(s)).out, NOTE);
	assert.equal(s.read(CONFIG), added.replace('["mcp"]', '["mcp", "--new"]'));
	await remove(s);
	assert.equal(s.read(CONFIG), `# new\n${OWN}`);
});

test("a server of the user's that creedify only recorded has its comments again after an update", async () => {
	const s = sandbox();
	const own = `[mcp_servers.fx]\ncommand = "fx" # mine\nargs = ["mcp"]\n`;
	s.write(CONFIG, own);
	await update(s);
	declare(s, { args: ["mcp", "--new"] });
	assert.match((await update(s)).out, NOTE);
	await remove(s);
	assert.equal(s.read(CONFIG), own);
});

test("nothing is said of comments where there are none", async () => {
	const s = sandbox();
	s.write(CONFIG, '[mcp_servers.fx]\ncommand = "own"\n');
	const run = await update(s, { [SERVER]: "ours" });
	assert.match(run.out, /replace MCP server fx/);
	assert.doesNotMatch(run.out, NOTE);
});

test("a run that is cut off keeps or brings back the same comments when it is repeated", async () => {
	const s = await installed(COMMENTED);
	declare(s, { args: ["mcp", "--new"], env: undefined });
	assert.ok((await repeatAfterEachCut(s, [...PART, "--yes"])) > 3);

	const own = sandbox();
	own.write(CONFIG, OWN.replace('"own"', '"fx"').replace('"a"', '"mcp"'));
	await update(own);
	declare(own, { args: ["mcp", "--new"] });
	assert.ok((await repeatAfterEachCut(own, [...PART, "--yes"])) > 3);
	assert.doesNotMatch(own.read(CONFIG), /#/);
});

const RECORDED = OWN.replace('"own"', '"fx"').replace('"a"', '"mcp"');
const ofOwn = { command: "own", args: ["a"] };

// The user's own server once creedify has put another in its place, and what declares the same as
// theirs again: creedify replaced it at first, or only recorded it until an update.
const REPLACED = {
	"creedify replaced": async () => {
		const s = sandbox();
		s.write(CONFIG, OWN);
		await update(s, { [SERVER]: "ours" });
		return { s, own: OWN, back: () => declare(s, ofOwn) };
	},
	"creedify only recorded": async () => {
		const s = sandbox();
		s.write(CONFIG, RECORDED);
		await update(s);
		declare(s, { args: ["mcp", "--new"] });
		await update(s);
		return { s, own: RECORDED, back: () => declare(s, { args: ["mcp"] }) };
	},
};

for (const [which, replaced] of Object.entries(REPLACED)) {
	test(`a server that ${which} is the user's text again once creedify declares the same`, async () => {
		const { s, own, back } = await replaced();
		assert.doesNotMatch(s.read(CONFIG), /#/);
		back();
		const run = await update(s);
		assert.deepEqual(questions(run), []);
		assert.equal(s.read(CONFIG), own);
		assert.match((await update(s)).out, /^Nothing to change\.$/m);
		await remove(s);
		assert.equal(s.read(CONFIG), own);
	});

	test(`a server that ${which} comes back when the update to it is cut off`, async () => {
		const { s, own, back } = await replaced();
		back();
		assert.ok((await repeatAfterEachCut(s, [...PART, "--yes"])) > 3);
		assert.equal(s.read(CONFIG), own);

		const removed = await replaced();
		removed.back();
		await afterEachCut(
			removed.s,
			() => quietly(removed.s),
			async () => {
				await remove(removed.s);
				assert.equal(removed.s.read(CONFIG), own);
			},
		);
	});

	test(`a server that ${which} comes back in place of what the user made of creedify's`, async () => {
		const edits = {
			"a comment": [(text) => text.replace('"fx"', '"fx" # new'), "# new\n"],
			"a value": [(text) => text.replace('"fx"', '"mine"'), ""],
			"no server": [() => "", ""],
		};
		for (const [what, [edit, above]] of Object.entries(edits)) {
			const { s, own, back } = await replaced();
			s.write(CONFIG, edit(s.read(CONFIG)));
			back();
			await update(s, { [SERVER]: "ours" });
			assert.equal(s.read(CONFIG), above + own, what);

			// The next one takes it away again, until the removal.
			declare(s, { command: "third" });
			await update(s);
			assert.match(s.read(CONFIG), /"third"/);
			await remove(s);
			assert.equal(s.read(CONFIG), above + own, what);
		}
	});
}

const EDITED = /MCP server fx: you put a comment inside one of its values/;

test("a comment inside a value of creedify's is new, also when the user's server had the same", async () => {
	const own = '[mcp_servers.fx]\ncommand = "fx"\nargs = [ # keep\n"old"]\n';
	const box = async () => {
		const s = sandbox();
		s.write(CONFIG, own);
		await update(s, { [SERVER]: "ours" });
		const edited = s.read(CONFIG).replace('["mcp"]', '[ # keep\n"mcp"]');
		assert.match(edited, /# keep/);
		return { s, edited, edit: () => s.write(CONFIG, edited) };
	};

	const updated = await box();
	updated.edit();
	declare(updated.s, { args: ["new"] });
	const kept = await quietly(updated.s);
	assert.match(skipped(kept), /MCP server fx: kept yours/);
	assert.equal(updated.s.read(CONFIG), updated.edited);

	const removed = await box();
	removed.edit();
	assert.match(skipped(await remove(removed.s)), EDITED);
	assert.equal(removed.s.read(CONFIG), removed.edited);

	const cut = await box();
	const before = cut.s.read(CONFIG);
	declare(cut.s, { args: ["new"] });
	await cutBeforeWrite(
		cut.s,
		() => quietly(cut.s),
		() => cut.s.read(CONFIG) === before,
	);
	cut.edit();
	assert.match(skipped(await quietly(cut.s)), /MCP server fx: kept yours/);
	assert.equal(cut.s.read(CONFIG), cut.edited);
});

test("a comment that the user repeats inside a value of their own server is new", async () => {
	const own = '[mcp_servers.fx]\ncommand = "fx"\nargs = [ # keep\n"mcp"]\n';
	const s = sandbox();
	s.write(CONFIG, own);
	await update(s);
	const edited = own.replace('"mcp"]', '"mcp" # keep\n]');
	s.write(CONFIG, edited);
	declare(s, { args: ["new"] });
	assert.match(skipped(await quietly(s)), /MCP server fx: kept yours/);
	assert.equal(s.read(CONFIG), edited);
	await remove(s);
	assert.equal(s.read(CONFIG), edited);
});

test("a server with a comment inside a value is left by a removal and named", async () => {
	const s = await installed(INSIDE);
	const run = await remove(s);
	assert.equal(s.read(CONFIG), INSIDE);
	assert.match(skipped(run), EDITED);

	const own = sandbox();
	own.write(CONFIG, OWN);
	await update(own, { [SERVER]: "ours" });
	const text = own.read(CONFIG).replace('["mcp"]', '["mcp" # inside\n]');
	own.write(CONFIG, text);
	const left = await remove(own);
	assert.equal(own.read(CONFIG), text);
	assert.match(skipped(left), EDITED);
	assert.match(skipped(left), /your entry fx from before creedify is in/);
});

test("a comment inside a value makes an update a question, and nothing else of a run", async () => {
	const s = await installed(INSIDE);
	const same = await update(s);
	assert.match(same.out, /^Nothing to change\.$/m);
	assert.deepEqual(questions(same), []);

	declare(s, { env: { MODE: "new" } });
	const kept = await quietly(s);
	assert.match(skipped(kept), /MCP server fx: kept yours/);
	assert.equal(s.read(CONFIG), INSIDE);

	declare(s, { env: { MODE: "newer" } });
	const run = await update(s, { [SERVER]: "ours" });
	assert.equal(questions(run).length, 1);
	assert.doesNotMatch(run.out, NOTE);
	assert.equal(
		s.read(CONFIG),
		PLAIN.replace("args", "# inside\nargs").replace("plain", "newer"),
	);
});

test("a comment that is added while the preview waits is kept too", async () => {
	const s = await installed();
	const put = (text) => () => {
		s.write(CONFIG, text);
		return true;
	};
	const run = await s.run(["remove"], { confirm: put(INSIDE) });
	assert.equal(run.code, 1, run.out);
	assert.match(run.out, /MCP server fx: changed after the preview/);
	assert.equal(s.read(CONFIG), INSIDE);

	s.write(CONFIG, PLAIN);
	await runOk(s, ["remove"], {
		confirm: put(PLAIN.replace('"fx"', '"fx" # my note')),
	});
	assert.equal(s.read(CONFIG), 'model = "mine"\n\n# my note\n');
});

test("a comment put inside a value after an update was cut off is asked about", async () => {
	const s = await installed();
	declare(s, { env: { MODE: "new" } });
	await cutBeforeWrite(
		s,
		() => quietly(s),
		() => s.read(CONFIG) === PLAIN,
	);
	s.write(CONFIG, INSIDE);
	assert.match(skipped(await quietly(s)), /MCP server fx: kept yours/);
	assert.equal(s.read(CONFIG), INSIDE);
});

const NOTIFY = keyId("codex", "notify");
const setNotify = (s, value) =>
	s.editPart("fx-settings", (part) => {
		const file = "~/.codex/config.toml";
		part.settings = [{ target: "codex", file, path: ["notify"], value }];
	});
const SETTINGS_PART = ["--parts", "fx-settings", "--targets", "codex"];

test("a comment inside a list that creedify set makes the list the user's", async () => {
	const s = sandbox();
	setNotify(s, ["a"]);
	await runOk(s, SETTINGS_PART);
	assert.equal(s.read(CONFIG), 'notify = ["a"]\n');
	const edited = 'notify = [\n  "a", # inside\n]\n';
	s.write(CONFIG, edited);
	const same = await runOk(s, SETTINGS_PART);
	assert.match(same.out, /^Nothing to change\.$/m);

	setNotify(s, ["b"]);
	const kept = await runOk(s, [...SETTINGS_PART, "--yes"]);
	assert.match(skipped(kept), /notify: kept yours/);
	const removed = await runOk(s, ["remove", "--yes"]);
	assert.match(skipped(removed), /notify: you changed it since creedify set/);
	assert.equal(s.read(CONFIG), edited);
});

test("a comment inside a list of the user's comes back with it, and one that would not is announced", async () => {
	const s = sandbox();
	const own = 'notify = [\n  "mine", # why\n]\n';
	s.write(CONFIG, own);
	setNotify(s, ["a"]);
	const run = await runOk(s, SETTINGS_PART, { [NOTIFY]: "ours" });
	assert.match(run.out, NOTE);
	await runOk(s, ["remove", "--yes"]);
	assert.equal(s.read(CONFIG), own);

	await runOk(s, SETTINGS_PART, { [NOTIFY]: "ours" });
	s.write(CONFIG, 'notify = ["a" # later\n]\n');
	setNotify(s, ["b"]);
	const again = await runOk(s, SETTINGS_PART, { [NOTIFY]: "ours" });
	assert.doesNotMatch(again.out, NOTE);
	assert.match(
		again.out,
		/A comment that you put inside a value .* goes with it/,
	);
	assert.equal(s.read(CONFIG), 'notify = ["b"]\n');
});

test("a list of the user's is their text again once creedify declares the same", async () => {
	const own = 'notify = [\n  "mine", # why\n]\n';
	const start = async (first) => {
		const s = sandbox();
		s.write(CONFIG, own);
		setNotify(s, first);
		await runOk(s, SETTINGS_PART, { [NOTIFY]: "ours" });
		setNotify(s, ["b"]);
		await runOk(s, SETTINGS_PART);
		assert.equal(s.read(CONFIG), 'notify = ["b"]\n');
		return s;
	};
	// Replaced at first, and only recorded at first.
	for (const first of [["a"], ["mine"]]) {
		const s = await start(first);
		setNotify(s, ["mine"]);
		const run = await runOk(s, SETTINGS_PART);
		assert.deepEqual(questions(run), []);
		assert.equal(s.read(CONFIG), own);
		const same = await runOk(s, SETTINGS_PART);
		assert.match(same.out, /^Nothing to change\.$/m);
		await remove(s);
		assert.equal(s.read(CONFIG), own);

		const cut = await start(first);
		setNotify(cut, ["mine"]);
		assert.ok((await repeatAfterEachCut(cut, [...SETTINGS_PART, "--yes"])) > 3);
		assert.equal(cut.read(CONFIG), own);

		const gone = await start(first);
		gone.write(CONFIG, "# mine\n");
		setNotify(gone, ["mine"]);
		await runOk(gone, SETTINGS_PART, { [NOTIFY]: "ours" });
		assert.ok(gone.read(CONFIG).includes(own));
	}
});

test("a comment inside a list is new when it is not in the list that creedify put there", async () => {
	const own = 'notify = [ # keep\n"old"]\n';
	const edited = 'notify = [ # keep\n"a"]\n';
	for (const isRemoved of [false, true]) {
		const s = sandbox();
		s.write(CONFIG, own);
		setNotify(s, ["a"]);
		await runOk(s, SETTINGS_PART, { [NOTIFY]: "ours" });
		s.write(CONFIG, edited);
		if (!isRemoved) {
			setNotify(s, ["b"]);
			const kept = await runOk(s, [...SETTINGS_PART, "--yes"]);
			assert.match(skipped(kept), /notify: kept yours/);
		} else assert.match(skipped(await remove(s)), /notify: you changed it/);
		assert.equal(s.read(CONFIG), edited);
	}

	// The same comment once more, in a list that creedify only recorded.
	const twice = 'notify = [ # keep\n"old" # keep\n]\n';
	for (const isRemoved of [false, true]) {
		const s = sandbox();
		s.write(CONFIG, own);
		setNotify(s, ["old"]);
		await runOk(s, SETTINGS_PART);
		s.write(CONFIG, twice);
		setNotify(s, ["b"]);
		if (isRemoved) await remove(s);
		else await runOk(s, [...SETTINGS_PART, "--yes"]);
		assert.equal(s.read(CONFIG), twice);
	}
});
