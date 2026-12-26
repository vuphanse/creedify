import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { USAGE } from "../src/cli.mjs";
import { loadParts, PUBLIC_FIELDS } from "../src/definitions.mjs";
import { TARGETS } from "../src/targets.mjs";
import { readJson, SETTINGS } from "./helpers/install.mjs";
import { realSandbox } from "./helpers/lived-in.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { repoFilePath, repoRoot } from "./helpers/test-paths.mjs";

const readRepo = (file) => readFileSync(repoFilePath(file), "utf8");
const faq = readRepo("docs/faq.md");
const partsGuide = readRepo("docs/writing-a-part.md");
const ctx = sandbox().context({ partsDir: repoFilePath("parts") });
const shipped = loadParts(ctx, []);

// The text from a heading to the next one of its level or above.
function section(text, heading) {
	const lines = `\n${text}`;
	const start = lines.indexOf(`\n${heading}\n`);
	assert.notEqual(start, -1, `no heading ${heading}`);
	const rest = lines.slice(start + heading.length + 2);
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

test("the example in the parts guide is a valid definition that uses every field", () => {
	const example = JSON.parse(
		fencedBlockAfter(partsGuide, "## A full example", "json"),
	);
	assert.deepEqual(example, readJson("docs/example-parts/example/part.json"));
	assert.deepEqual(Object.keys(example).sort(), [...PUBLIC_FIELDS].sort());
	assert.doesNotThrow(() =>
		loadParts(ctx, [join(repoRoot, "docs/example-parts")]),
	);
	for (const field of PUBLIC_FIELDS)
		assert.match(partsGuide, new RegExp(`\\| \`${field}\``));
});

test("the example part is loaded only when its folder is named", () => {
	const ids = (extra) => loadParts(ctx, extra).map(({ id }) => id);
	assert.ok(!ids([]).includes("example"));
	assert.ok(ids([join(repoRoot, "docs/example-parts")]).includes("example"));
});

test("the FAQ lists the parts that creedify ships", () => {
	const rows = tableRows(faq, "## What is in the six parts?");
	assert.deepEqual(
		rows.map(([id, label]) => [id, label]),
		shipped.map(({ id, label }) => [id, label]),
	);
});

test("the options page lists every flag of the command line", () => {
	const options = readRepo("docs/options.md");
	const flags = (text) => [...new Set(text.match(/--[a-z-]+/g))].sort();
	const listed = tableRows(options, "## Flags").map(([flag]) => flag);
	assert.deepEqual(flags(listed.join(" ")), flags(USAGE));
	const usage = USAGE.replace("Usage: ", "").replace(/^ +/gm, "");
	assert.equal(fencedBlockAfter(options, "# Options", "text"), `${usage}\n`);
});

test("the sample preview in the FAQ is what a run prints", async () => {
	const s = realSandbox({ targets: ["claude"] });
	s.write(SETTINGS, '{ "effortLevel": "medium" }\n');
	const { out } = await s.run([
		...["--parts", "general-skills,working-setup"],
		...["--yes", "--dry-run"],
	]);
	const sample = fencedBlockAfter(
		faq,
		"## What will I see before it changes anything?",
		"text",
	);
	let printed = out.split("\n");
	for (const line of sample.trimEnd().split("\n")) {
		if (line.trim() === "...") continue;
		const at = printed.indexOf(line);
		assert.notEqual(at, -1, `not printed, or not in this order: ${line}`);
		printed = printed.slice(at + 1);
	}
});

// The heading's anchor on GitHub.
const anchor = (heading) =>
	heading
		.replace(/^#+ /, "")
		.toLowerCase()
		.replace(/[^\p{L}\p{N} _-]/gu, "")
		.replaceAll(" ", "-");

test("every link between the docs leads to a file and a heading", () => {
	const pages = [
		"README.md",
		"CONTRIBUTING.md",
		...readdirSync(repoFilePath("docs"))
			.filter((name) => name.endsWith(".md"))
			.map((name) => `docs/${name}`),
	];
	const prose = (page) => readRepo(page).replace(/^```[\s\S]*?^```/gm, "");
	for (const page of pages) {
		for (const [, to] of prose(page).matchAll(/\]\(([^)\s]+)\)/g)) {
			if (/^https?:/.test(to)) continue;
			const [path, heading] = to.split("#");
			const file = path ? join(dirname(page), path) : page;
			assert.ok(existsSync(repoFilePath(file)), `${page}: ${to}`);
			if (heading === undefined) continue;
			const anchors = prose(file)
				.match(/^#+ .*$/gm)
				.map(anchor);
			assert.ok(anchors.includes(heading), `${page}: ${to}`);
		}
	}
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
