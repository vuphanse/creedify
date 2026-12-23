import {
	appendFileSync,
	mkdirSync,
	readdirSync,
	realpathSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";
import {
	boxPaths,
	fail,
	readSettings,
	versionOf,
	versionOnly,
} from "./box.mjs";

const SKILL_FOLDERS = {
	claude: ".claude/skills",
	codex: ".codex/skills",
	agy: ".gemini/config/skills",
};

export const BUNDLE = {
	"ai-whisper-workflow": ["SKILL.md", "references/phases.md"],
	"ai-whisper-sdd": ["SKILL.md"],
	"ai-whisper-ralph": ["SKILL.md"],
	"writing-implementation-plans": ["SKILL.md"],
};

export default function whisper(args, root) {
	if (args[0] !== "skill") return versionOnly("whisper", args, root);
	const [, action, flag, target] = args;
	const folder = SKILL_FOLDERS[target];
	if (action !== "install" || flag !== "--target" || !folder) {
		return fail(`stand-in whisper: unsupported arguments: ${args.join(" ")}`);
	}
	const home = process.env.HOME;
	const paths = boxPaths(root);
	const tested = realpathSync(paths.home);
	const own = realpathSync(home);
	if (own === tested || own.startsWith(`${tested}${sep}`)) {
		const message = `whisper skill install ran with the HOME being set up: ${home}`;
		writeFileSync(paths.violation, message);
		return fail(message);
	}
	// What the command was given, for a test to look at.
	appendFileSync(
		join(root, "skill-runs.jsonl"),
		`${JSON.stringify({ home, cwd: process.cwd(), held: readdirSync(home), env: process.env })}\n`,
	);
	const version = versionOf(root, "whisper");
	const { failAfterWrite, emptyBundle, linkedSkill } = readSettings(root);
	if (emptyBundle) return;
	for (const [name, files] of Object.entries(BUNDLE)) {
		for (const file of files) {
			const path = join(home, folder, name, file);
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(
				path,
				`---\nname: ${name}\n---\n\n${file}, bundled with ai-whisper ${version}\n`,
			);
		}
	}
	if (linkedSkill) {
		symlinkSync(
			join(home, folder, "ai-whisper-sdd"),
			join(home, folder, "linked"),
		);
	}
	if (failAfterWrite) fail("stand-in whisper: failed");
}
