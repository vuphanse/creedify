import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { repoFilePath } from "./test-paths.mjs";
import { sandbox } from "./sandbox.mjs";

export const SETTINGS = ".claude/settings.json";
export const CONFIG = ".codex/config.toml";
export const STATE = ".creedify/state.json";

export const readJson = (file) =>
	JSON.parse(readFileSync(repoFilePath(file), "utf8"));

// The id of the question about a setting.
export const keyId = (target, ...path) =>
	`key:${target}:${JSON.stringify([target === "codex" ? CONFIG : SETTINGS, ...path])}`;

export const skillId = (name, target = "claude") =>
	`skill:${target}:.${target}/skills/${name}`;

// The part of a snapshot that lies in `folder`, itself included.
export const under = (snapshot, folder) =>
	Object.fromEntries(
		Object.entries(snapshot).filter(
			([rel]) => rel === folder || rel.startsWith(`${folder}/`),
		),
	);

export const items = (s, kind) =>
	s.json(STATE).items.filter((item) => !kind || item.kind === kind);

export const questions = (run) =>
	run.asked.filter((entry) => !["checklist", "confirm"].includes(entry.type));

export const corpusSkill = (s, name, file = "SKILL.md") =>
	readFileSync(s.corpus.path("skills", name, file), "utf8");

export const ownSkill = (s, name, target = "claude") =>
	s.write(`.${target}/skills/${name}/SKILL.md`, "mine\n");

// A sandbox in which these parts are installed already, with the calls cleared.
export async function installed(
	parts,
	{ targets = "claude", ...options } = {},
) {
	const s = sandbox(options);
	const run = await s.run(["--parts", parts, "--targets", targets, "--yes"]);
	assert.equal(run.code, 0, run.out);
	s.clearCalls();
	return s;
}
