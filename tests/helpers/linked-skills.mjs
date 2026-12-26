// Agents whose skills folders are one by a link.
import {
	mkdirSync,
	mkdtempSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { items } from "./install.mjs";
import { runOk } from "./remove.mjs";

export const FOLDERS = {
	claude: ".claude/skills",
	codex: ".codex/skills",
	antigravity: ".gemini/config/skills",
};

export const LINKS = {
	"Codex's skills lead to Claude Code's"(s) {
		mkdirSync(s.path(".claude/skills"), { recursive: true });
		symlinkSync("../.claude/skills", s.path(".codex/skills"));
	},
	"Claude Code's skills lead to Codex's"(s) {
		mkdirSync(s.path(".codex/skills"), { recursive: true });
		symlinkSync("../.codex/skills", s.path(".claude/skills"));
	},
	"Codex's whole folder leads to Claude Code's"(s) {
		rmSync(s.path(".codex"), { recursive: true });
		symlinkSync(".claude", s.path(".codex"));
	},
};
export const linkCodex = Object.values(LINKS)[0];

export const both = ["claude", "codex"];
export const otherOf = (agent) => both.find((id) => id !== agent);

function moveBehindLink(s, from, to) {
	mkdirSync(s.path("dotfiles"), { recursive: true });
	mkdirSync(s.path(from), { recursive: true });
	renameSync(s.path(from), s.path(to));
	symlinkSync(s.path(to), s.path(from));
}

// How an agent's skills folder can be behind a link from before creedify.
export const BEHIND = {
	"its whole folder is a link": (s, id) =>
		moveBehindLink(s, `.${id}`, `dotfiles/${id}`),
	"its skills folder is a link": (s, id) =>
		moveBehindLink(s, `.${id}/skills`, `dotfiles/${id}-skills`),
};

// Makes the two folders one after what was installed in each, so that only the one of `kept` stays.
export function linkLater(s, kept) {
	const gone = s.path(FOLDERS[otherOf(kept)]);
	rmSync(gone, { recursive: true, force: true });
	symlinkSync(s.path(FOLDERS[kept]), gone);
}

// The agents of an earlier part in the list and of a later one, wherever these are not the same.
export const UNEVEN = [
	[["claude"], ["codex"]],
	[["codex"], ["claude"]],
	[["claude"], both],
	[["codex"], both],
	[both, ["claude"]],
	[both, ["codex"]],
];

export const skillFile = (agent, name) => `${FOLDERS[agent]}/${name}/SKILL.md`;

export const itemsOf = (s, name) =>
	items(s, "skill")
		.filter(({ location }) => basename(location) === name)
		.sort((a, b) => a.target.localeCompare(b.target));

const replaceAll = (name) =>
	Object.fromEntries(
		Object.entries(FOLDERS).map(([id, folder]) => [
			`skill:${id}:${folder}/${name}`,
			"replace",
		]),
	);

// Installs a part on these agents and has it replace the skill of this name where that is asked.
export const installOn = (s, part, agents, name) =>
	runOk(s, ["--parts", part, "--targets", agents.join()], replaceAll(name));

export const removePart = (s, part) => runOk(s, ["remove", part, "--yes"]);

// Gives the sandbox a part with this skill: from the corpus, or with a text of its own. An extra one is not
// among creedify's own parts, and what names its folder is returned.
export function addSkillPart(s, { id, name, text, isExtra = false }) {
	const folder = isExtra ? mkdtempSync(join(tmpdir(), "x-")) : undefined;
	const from = text === undefined ? "corpus" : "part";
	const definition = { id, label: id, description: "Test part" };
	s.addPart({ ...definition, skills: [{ from, name }] }, folder);
	if (text !== undefined) {
		const own = join(folder ?? s.partsDir, id, "skills", name);
		mkdirSync(own, { recursive: true });
		writeFileSync(join(own, "SKILL.md"), text);
	}
	return folder ? ["--extra-parts", folder] : [];
}
