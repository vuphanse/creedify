import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { withoutGitVars } from "./git-env.mjs";

const HOME_PATH = /\/(?:Users|home)\/[\p{L}\p{N}_][\p{L}\p{N}_.-]*/gu;
const ADDRESS = /[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})/g;
const PLACEHOLDER_DOMAINS = ["example.com", "example.invalid"];

// Each prefix needs a key-length body, so that prose naming a prefix is not a finding.
const CREDENTIALS = {
	"Anthropic key": /(?<![A-Za-z0-9])sk-ant-[A-Za-z0-9_-]{16,}/,
	"OpenAI key":
		/(?<![A-Za-z0-9])sk-(?:(?:proj|svcacct|admin)-[A-Za-z0-9_-]{16,}|[A-Za-z0-9]{20,})/,
	"GitHub token": /gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}/,
	"npm token": /npm_[A-Za-z0-9]{20,}/,
	"AWS key": /(?:AKIA|ASIA)[A-Z0-9]{16}/,
	"Slack token": /(?:xox[abeoprs]|xapp)-[A-Za-z0-9-]{10,}/,
	"private key": /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/,
};

export function scanText(text) {
	const found = [];
	for (const [path] of text.matchAll(HOME_PATH)) {
		found.push(`home path: ${path.replace(/\.+$/, "")}`);
	}
	for (const [address, domain] of text.matchAll(ADDRESS)) {
		if (!PLACEHOLDER_DOMAINS.includes(domain.toLowerCase())) {
			found.push(`email address: ${address}`);
		}
	}
	for (const [kind, pattern] of Object.entries(CREDENTIALS)) {
		if (pattern.test(text)) found.push(`credential: ${kind}`);
	}
	return found;
}

// Untracked files count too, so a leak is caught before it is committed.
export function trackedFiles(root = ".") {
	const listed = execFileSync(
		"git",
		["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
		{ cwd: root, encoding: "utf8", env: withoutGitVars() },
	);
	return listed
		.split("\0")
		.filter((file) => file && existsSync(join(root, file)));
}
