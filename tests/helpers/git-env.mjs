import { execFileSync } from "node:child_process";
import {
	lstatSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Git exports these to its hooks, and they outrank both the working folder and `-C`.
export function withoutGitVars(env = process.env) {
	return Object.fromEntries(
		Object.entries(env).filter(([name]) => !name.startsWith("GIT_")),
	);
}

// A repo with one commit, the variables a hook in it would see, and everything it holds.
export function scratchRepo() {
	const dir = mkdtempSync(join(tmpdir(), "v-"));
	const git = (...args) =>
		execFileSync("git", ["-C", dir, ...args], { env: withoutGitVars() });
	git("init", "--quiet", "--template=");
	writeFileSync(join(dir, "own.txt"), "own\n");
	git("add", "own.txt");
	const author = ["user.name=Own", "user.email=own@example.com"];
	git(
		...[...author, "commit.gpgsign=false"].flatMap((pair) => ["-c", pair]),
		"commit",
		"--quiet",
		"--message",
		"own",
	);
	return {
		dir,
		hookVars: {
			GIT_DIR: join(dir, ".git"),
			GIT_INDEX_FILE: join(dir, ".git", "index"),
		},
		contents: () =>
			Object.fromEntries(
				readdirSync(dir, { recursive: true })
					.sort()
					.filter((name) => lstatSync(join(dir, name)).isFile())
					.map((name) => [name, readFileSync(join(dir, name), "base64")]),
			),
	};
}

// Sets variables in this process for one call, for code that reads `process.env` itself.
export function withVars(vars, run) {
	const before = { ...process.env };
	Object.assign(process.env, vars);
	try {
		return run();
	} finally {
		for (const name of Object.keys(vars)) {
			if (name in before) process.env[name] = before[name];
			else delete process.env[name];
		}
	}
}
