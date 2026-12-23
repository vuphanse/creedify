import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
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
	if (realpathSync(home) === realpathSync(paths.home)) {
		const message = `whisper skill install ran with the HOME being set up: ${home}`;
		writeFileSync(paths.violation, message);
		return fail(message);
	}
	const version = versionOf(root, "whisper");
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
	if (readSettings(root).failAfterWrite) fail("stand-in whisper: failed");
}
