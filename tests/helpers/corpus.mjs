import { execFileSync } from "node:child_process";
import {
	chmodSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const SKILLS = [
	"shaping-product-goals",
	"shaping-specs",
	"diagnosing-bugs",
	"writing-implementation-plans",
	"anti-slop-comments",
	"repo-docs-maker",
	"mobile-design",
	"authoring-skills",
	"using-shakespii",
	"ai-14all-review",
	"ai-14all-status",
	"ai-whisper-workflow",
	"ai-whisper-sdd",
];
const NESTED = {
	"diagnosing-bugs/scripts/repro.sh": "#!/bin/sh\nexit 0\n",
	"repo-docs-maker/references/audit.md": "# Audit ledger\n",
	"shaping-specs/references/template.md": "# Spec template\n",
};
const EXECUTABLE = ["diagnosing-bugs/scripts/repro.sh"];

// The real git, with no configuration but the repo's own. Its environment is built from nothing,
// because an inherited GIT_DIR would outrank `-C` and put these commits in another repo.
function git(dir, ...args) {
	return execFileSync("git", ["-C", dir, ...args], {
		encoding: "utf8",
		env: {
			PATH: process.env.PATH,
			HOME: dir,
			GIT_CONFIG_GLOBAL: "/dev/null",
			GIT_CONFIG_NOSYSTEM: "1",
		},
	}).trim();
}

function writeIn(folder, file, text) {
	const path = join(folder, file);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
}

function commitAll(dir, message) {
	git(dir, "add", "--all");
	git(dir, "commit", "--quiet", "--message", message);
}

let template;

function makeTemplate() {
	const dir = mkdtempSync(join(tmpdir(), "k-"));
	const skills = join(dir, "skills");
	for (const name of SKILLS) {
		// The ai-whisper folders are mirrors, which an install must be able to tell from the bundle.
		const from = name.startsWith("ai-whisper-") ? "the corpus mirror" : "it";
		writeIn(
			skills,
			`${name}/SKILL.md`,
			`---\nname: ${name}\n---\n\n${name}, as ${from} has it\n`,
		);
	}
	for (const [file, text] of Object.entries(NESTED))
		writeIn(skills, file, text);
	for (const file of EXECUTABLE) chmodSync(join(skills, file), 0o755);
	git(dir, "init", "--quiet", "--template=", "--initial-branch=main");
	git(dir, "config", "user.name", "Test");
	git(dir, "config", "user.email", "test@example.com");
	git(dir, "config", "commit.gpgsign", "false");
	commitAll(dir, "corpus");
	return dir;
}

// Built once for the test process; each caller gets its own copy to commit to.
export function copyCorpus(dir) {
	template ??= makeTemplate();
	cpSync(template, dir, { recursive: true });
	const path = (...parts) => join(dir, ...parts);
	const head = () => git(dir, "rev-parse", "HEAD");
	return {
		dir,
		// A plain path would make git ignore a shallow clone's depth.
		url: pathToFileURL(dir).href,
		path,
		head,
		// `files` maps a path inside the skill to its new text, or to null to delete it.
		commit(name, files) {
			for (const [file, text] of Object.entries(files)) {
				if (text === null) rmSync(path("skills", name, file));
				else writeIn(path("skills", name), file, text);
			}
			commitAll(dir, `change ${name}`);
			return head();
		},
	};
}
