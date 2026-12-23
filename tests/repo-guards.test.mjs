import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { getFileInfo } from "prettier";
import { scratchRepo, withoutGitVars, withVars } from "./helpers/git-env.mjs";
import { scanText, trackedFiles } from "./helpers/scan.mjs";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

test("no tracked file names the forbidden setting", () => {
	const name = ["skipDangerousMode", "PermissionPrompt"].join("");
	assert.ok(trackedFiles().includes("package.json"));
	for (const f of trackedFiles())
		assert.ok(!readFileSync(f).includes(name) && !f.includes(name), f);
});

test("no tracked file holds a home path, an address or a credential", () => {
	for (const f of trackedFiles())
		assert.deepEqual(scanText(readFileSync(f, "utf8")), [], f);
});

test("scanText finds each kind of leak", () => {
	const body = "A1b2C3d4".repeat(5);
	const paths = [
		["", "Users", "someone"].join("/"),
		["", "home", "some.one_2"].join("/"),
	];
	for (const path of paths) {
		assert.deepEqual(scanText(`cd ${path}/work`), [`home path: ${path}`]);
	}

	const address = ["someone", "mail.test"].join("@");
	assert.deepEqual(scanText(`write to ${address}.`), [
		`email address: ${address}`,
	]);
	const lookalike = ["someone", "example.com.mail.test"].join("@");
	assert.deepEqual(scanText(lookalike), [`email address: ${lookalike}`]);

	const credentials = {
		"Anthropic key": [["sk", "ant", "api03", body]],
		"OpenAI key": [
			["sk", body],
			["sk", "proj", body],
			["sk", "svcacct", body],
		],
		"GitHub token": [
			["ghp_", body],
			["gho_", body],
			["github", "_pat_", body],
		],
		"npm token": [["npm_", body]],
		"AWS key": [
			["AKIA", "ABCDEFGH12345678"],
			["ASIA", "ABCDEFGH12345678"],
		],
		"Slack token": [
			["xoxb", "1234567890", body],
			["xapp", "1", body],
		],
		"private key": [
			["-----BEGIN ", "PRIVATE KEY-----"],
			["-----BEGIN RSA ", "PRIVATE KEY-----"],
			["-----BEGIN OPENSSH ", "PRIVATE KEY-----"],
		],
	};
	for (const [kind, samples] of Object.entries(credentials)) {
		for (const parts of samples) {
			const dashed = ["sk", "xoxb", "xapp"].includes(parts[0]);
			const sample = parts.join(dashed ? "-" : "");
			// The finding carries no value, so a failing run never prints a credential.
			assert.deepEqual(scanText(`key="${sample}"`), [`credential: ${kind}`]);
		}
	}
});

test("scanText leaves placeholders and ordinary words alone", () => {
	const clean = [
		"test@example.com and test@example.invalid",
		"/Users/<name> or /home/$USER or ~/.creedify",
		"task-1-report-for-the-installer-wrapper",
		"npm_config_cache, ghp_ and the sk-ant- prefix",
		"eslint@10.0.0 and @eslint/js",
	];
	for (const text of clean) assert.deepEqual(scanText(text), [], text);
});

test("a worktree under .worktrees/ is not listed for the guards", () => {
	const root = mkdtempSync(join(tmpdir(), "g-"));
	const nested = join(root, ".worktrees", "w");
	mkdirSync(nested, { recursive: true });
	for (const folder of [root, nested])
		execFileSync("git", ["init", "--quiet"], {
			cwd: folder,
			env: withoutGitVars(),
		});
	copyFileSync(join(repoRoot, ".gitignore"), join(root, ".gitignore"));
	writeFileSync(join(nested, "inside.txt"), "");
	writeFileSync(join(root, "z.txt"), "");
	assert.deepEqual(trackedFiles(root), [".gitignore", "z.txt"]);
});

test("the guards list this repo's files when a hook's git variables are set", () => {
	const repo = scratchRepo();
	// Read as this repo's, the other one would hide every file it has not committed itself.
	mkdirSync(join(repo.dir, ".git", "info"));
	writeFileSync(join(repo.dir, ".git", "info", "exclude"), "*\n");
	const before = repo.contents();
	const listed = withVars(repo.hookVars, () => trackedFiles(repoRoot));
	assert.ok(listed.includes("package.json"), `${listed}`);
	assert.deepEqual(repo.contents(), before);
});

test("lint and format leave .worktrees/ alone", async () => {
	const inside = join(repoRoot, ".worktrees", "w", "file.js");
	assert.ok(
		await new ESLint({ cwd: repoRoot }).isPathIgnored(inside),
		"eslint",
	);
	const info = await getFileInfo(inside, {
		ignorePath: [".gitignore", ".prettierignore"].map((name) =>
			join(repoRoot, name),
		),
	});
	assert.ok(info.ignored, "prettier");
});
