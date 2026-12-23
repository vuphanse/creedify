import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { USAGE } from "../src/cli.mjs";
import { loadParts, PUBLIC_FIELDS } from "../src/definitions.mjs";
import { TARGETS } from "../src/targets.mjs";
import { readJson } from "./helpers/install.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { repoFilePath, repoRoot } from "./helpers/test-paths.mjs";

const readRepo = (file) => readFileSync(repoFilePath(file), "utf8");
const readme = readRepo("README.md");
const ctx = sandbox().context({ partsDir: repoFilePath("parts") });
const shipped = loadParts(ctx, []);

// The text from a heading to the next one of its level or above.
function section(text, heading) {
	const start = text.indexOf(`\n${heading}\n`);
	assert.notEqual(start, -1, `no heading ${heading}`);
	const rest = text.slice(start + heading.length + 2);
	const level = heading.indexOf(" ");
	const end = rest.search(new RegExp(`^#{1,${level}} `, "m"));
	return end === -1 ? rest : rest.slice(0, end);
}

function fencedBlockAfter(text, heading, language) {
	const fence = new RegExp(`^\`\`\`${language}\\n([\\s\\S]*?)^\`\`\``, "m");
	const found = fence.exec(section(text, heading));
	assert.ok(found, `no ${language} block under ${heading}`);
	return found[1];
}

// The cells of each body row of the first table under a heading.
function tableRows(text, heading) {
	const lines = section(text, heading).split("\n");
	const start = lines.findIndex((line) => line.startsWith("|"));
	assert.notEqual(start, -1, `no table under ${heading}`);
	const table = lines.slice(start);
	const end = table.findIndex((line) => !line.startsWith("|"));
	return table.slice(2, end === -1 ? undefined : end).map((line) =>
		line
			.split("|")
			.slice(1, -1)
			.map((cell) => cell.trim().replaceAll("`", "")),
	);
}

test("the README example is a valid definition that uses every field", () => {
	const example = JSON.parse(
		fencedBlockAfter(readme, "## Part definitions", "json"),
	);
	assert.deepEqual(example, readJson("docs/example-parts/example/part.json"));
	assert.deepEqual(Object.keys(example).sort(), [...PUBLIC_FIELDS].sort());
	assert.doesNotThrow(() =>
		loadParts(ctx, [join(repoRoot, "docs/example-parts")]),
	);
	for (const field of PUBLIC_FIELDS)
		assert.match(readme, new RegExp(`\\| \`${field}\``));
});

test("the example part is loaded only when its folder is named", () => {
	const ids = (extra) => loadParts(ctx, extra).map(({ id }) => id);
	assert.ok(!ids([]).includes("example"));
	assert.ok(ids([join(repoRoot, "docs/example-parts")]).includes("example"));
});

test("the README lists the parts that creedify ships", () => {
	const rows = tableRows(readme, "## The six parts");
	assert.deepEqual(
		rows.map(([id, label]) => [id, label]),
		shipped.map(({ id, label }) => [id, label]),
	);
});

test("the README lists every flag of the command line", () => {
	const flags = (text) => [...new Set(text.match(/--[a-z-]+/g))].sort();
	const listed = tableRows(readme, "## Options").map(([flag]) => flag);
	assert.deepEqual(flags(listed.join(" ")), flags(USAGE));
});

test("the owner checks list the skills that the part definitions declare", () => {
	const fromCli = shipped.filter((part) => part.skillCommand);
	const expected = shipped.flatMap((part) =>
		part.skills.map(({ name, targets }) => [
			name,
			part.id,
			...TARGETS.map(({ id }) => (targets.includes(id) ? "yes" : "no")),
		]),
	);
	const listed = tableRows(
		readRepo("docs/real-machine-checks.md"),
		"### Declared skills",
	).filter(([, part]) => !fromCli.some(({ id }) => id === part));
	assert.deepEqual(listed, expected);
});
