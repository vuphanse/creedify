// Runs a CLI's own command that writes skills, in an empty folder that stands in for home, and
// says where each skill it wrote is. What it wrote is then a source like the corpus.
import { lstatSync, mkdtempSync, readdirSync } from "node:fs";
import { join, sep } from "node:path";
import { realPath } from "./context.mjs";
import { reservedSkill } from "./definitions.mjs";
import { TARGETS } from "./targets.mjs";
import { commandFailure, nodeEntry } from "./tools.mjs";

export class BundleError extends Error {
	name = "BundleError";
}

// Each of these leads an agent, or a CLI, to a folder of its own whatever HOME says.
const FOLDER_VARIABLES = [
	"CLAUDE_CONFIG_DIR",
	"CODEX_HOME",
	"GEMINI_CLI_HOME",
	"XDG_CONFIG_HOME",
	"XDG_DATA_HOME",
	"XDG_STATE_HOME",
	"XDG_CACHE_HOME",
	"USERPROFILE",
	"PWD",
	"OLDPWD",
];
// These locate programs, often under home, and a version manager's shim cannot do without them.
const PROGRAM_VARIABLES = [
	"PATH",
	"VOLTA_HOME",
	"NVM_DIR",
	"NVM_BIN",
	"FNM_DIR",
	"FNM_MULTISHELL_PATH",
	"ASDF_DIR",
	"ASDF_DATA_DIR",
	"MISE_DATA_DIR",
	"N_PREFIX",
	"BUN_INSTALL",
];

// The environment of the command: nothing in it may lead back to the home being set up.
function emptyHomeEnv(ctx, home) {
	const homes = [ctx.home, realPath(ctx.home)];
	const leadsHome = (value) =>
		homes.some((folder) =>
			value
				.split(":")
				.some((part) => part === folder || part.startsWith(folder + sep)),
		);
	const env = Object.fromEntries(
		Object.entries(ctx.env)
			.filter(
				([name, value]) =>
					FOLDER_VARIABLES.includes(name) ||
					(!PROGRAM_VARIABLES.includes(name) && leadsHome(value)),
			)
			.map(([name]) => [name, undefined]),
	);
	return { ...env, HOME: home };
}

const statOf = (path) => lstatSync(path, { throwIfNoEntry: false });

// The skills the command wrote to one target's `place`, a path from home. A link counts, so that
// reading it refuses it.
function stagedSkills(home, place, shown) {
	const folder = join(home, place);
	const fail = () => {
		throw new BundleError(
			`\`${shown}\` wrote no skill to ${place}/<name>/SKILL.md under its HOME`,
		);
	};
	// A link on the way could lead out of the empty folder.
	if (!statOf(folder)?.isDirectory()) fail();
	if (!realPath(folder).startsWith(home + sep)) fail();
	const skills = new Map(
		readdirSync(folder, { withFileTypes: true })
			.filter(
				(entry) =>
					!entry.name.startsWith(".") &&
					(entry.isSymbolicLink() ||
						statOf(join(folder, entry.name, "SKILL.md"))),
			)
			.map((entry) => [entry.name, join(folder, entry.name)]),
	);
	if (!skills.size) fail();
	return skills;
}

// Gives, for each of `targets` that the part applies to, the folder of each skill by name.
export function stageBundle(ctx, part, targets) {
	const [command, ...args] = part.skillCommand.run;
	const pkg = part.cli?.command === command ? part.cli.package : null;
	const start = nodeEntry(ctx, command, pkg);
	const staged = new Map();
	for (const target of targets.filter((id) => part.targets.includes(id))) {
		const home = realPath(mkdtempSync(join(ctx.tmp(), "b-")));
		const env = emptyHomeEnv(ctx, home);
		const name = part.skillCommand.targetNames[target] ?? target;
		const rest = args.map((item) => item.replaceAll("{target}", name));
		const shown = [command, ...rest].join(" ");
		const result = ctx.run([...start, ...rest], { env, cwd: home });
		// Whatever it wrote, a command that failed cannot be trusted to have finished.
		if (result.code !== 0) {
			throw new BundleError(commandFailure([command, ...rest], result));
		}
		const { skillsDir } = TARGETS.find((t) => t.id === target);
		const skills = stagedSkills(home, skillsDir.slice(2), shown);
		for (const name of skills.keys()) {
			const reserved = reservedSkill(name, {
				bundled: part.source === "creedify",
			});
			if (!reserved) continue;
			throw new BundleError(
				`cannot install the skill "${name}", because ${reserved}; \`${shown}\` wrote it`,
			);
		}
		staged.set(target, skills);
	}
	return staged;
}
