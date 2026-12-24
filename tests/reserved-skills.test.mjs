// The skills that only the ai-whisper command may supply, and those that are never installed: no
// source of a part gets them onto the machine.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

const PLAIN = ".claude/skills/shaping-specs/SKILL.md";
const NAMES = {
	"ai-whisper-sdd": /come only from the ai-whisper command/,
	"ai-14all-review": /are never installed/,
};

const extra = (fields) => ({
	id: "my-extra",
	label: "My extra part",
	description: "A part of my own",
	...fields,
});

const skillPath = (name) => `.claude/skills/${name}`;

// A command that writes the skill `name` and says nothing about it.
const writes = (name) => [
	"node",
	"-e",
	`const { mkdirSync, writeFileSync } = require("node:fs");
	const folder = process.env.HOME + "/.claude/skills/${name}";
	mkdirSync(folder, { recursive: true });
	writeFileSync(folder + "/SKILL.md", "x");`,
	"{target}",
];

// The plain part is asked for too, so that it shows how far a refusal reaches.
function runWith(s, folder, ids = "fx-plain,my-extra") {
	const more = folder ? ["--extra-parts", folder] : [];
	const flags = ["--parts", ids, "--targets", "claude", "--yes"];
	return s.run([...more, ...flags]);
}

const fixture = () => sandbox({ parts: "fixture-cli", targets: ["claude"] });

for (const [name, why] of Object.entries(NAMES)) {
	test(`a definition that asks for ${name} stops the run`, async () => {
		// On macOS the second spelling is the same folder.
		for (const spelled of [name, name.toUpperCase()]) {
			for (const from of ["corpus", "part"]) {
				const s = fixture();
				const folder = join(s.root, "extra");
				s.addPart(extra({ skills: [{ from, name: spelled }] }), folder);
				const skill = join(folder, "my-extra", "skills", spelled);
				mkdirSync(skill, { recursive: true });
				writeFileSync(join(skill, "SKILL.md"), "x");
				const before = s.snapshot();
				const run = await runWith(s, folder);
				assert.equal(run.code, 1, run.out);
				assert.match(run.out, /my-extra\/part\.json: skills\[0\]\.name: /);
				assert.ok(run.out.includes(`part "my-extra"`), run.out);
				assert.ok(run.out.includes(`"${spelled}"`), run.out);
				assert.match(run.out, why);
				assert.deepEqual(s.snapshot(), before);
			}
		}
	});

	test(`a command of an extra part that writes ${name} fails the part`, async () => {
		const s = fixture();
		const folder = join(s.root, "extra");
		s.addPart(extra({ skillCommand: { run: writes(name) } }), folder);
		const run = await runWith(s, folder);
		assert.equal(run.code, 1, run.out);
		assert.ok(
			run.out.includes(`my-extra: cannot install the skill "${name}"`),
			run.out,
		);
		assert.match(run.out, why);
		assert.ok(!s.exists(skillPath(name)));
		assert.ok(s.exists(PLAIN));
	});
}

test("creedify's own parts are held to the same names", async () => {
	const s = fixture();
	s.editPart("fx-plain", (part) =>
		part.skills.push({ from: "corpus", name: "ai-whisper-sdd" }),
	);
	const declared = await runWith(s, null, "fx-plain");
	assert.equal(declared.code, 1, declared.out);
	assert.match(declared.out, NAMES["ai-whisper-sdd"]);
	assert.ok(!s.exists(".claude/skills"));

	const command = fixture();
	command.editPart("fx-bundle", (part) => {
		delete part.cli;
		part.skillCommand.run = writes("ai-14all-review");
	});
	const written = await runWith(command, null, "fx-bundle");
	assert.equal(written.code, 1, written.out);
	assert.match(written.out, NAMES["ai-14all-review"]);
	assert.ok(!command.exists(skillPath("ai-14all-review")));

	// Its own command is where the ai-whisper skills do come from.
	const whisper = fixture();
	await runOk(whisper, ["--parts", "fx-bundle", "--yes"]);
	assert.ok(whisper.exists(skillPath("ai-whisper-sdd")));
});
