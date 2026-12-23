// The text of a run: questions, the preview and the report. Nothing here reads or writes.
import { claudeWouldDrop, differingFields } from "./mcp.mjs";

export const NOTHING = "Nothing to change.";

const SECRET = /token|key|secret|password/i;
const HIDDEN = "(hidden)";
const LONGEST = 60;

const isObject = (value) =>
	value !== null && typeof value === "object" && !Array.isArray(value);

const shorten = (text) =>
	text.length > LONGEST ? `${text.slice(0, LONGEST - 1)}…` : text;

// A value of the user's, without what its key names suggest is private.
function redacted(value) {
	if (Array.isArray(value)) return value.map(redacted);
	if (!isObject(value)) return value;
	return Object.fromEntries(
		Object.entries(value).map(([key, inner]) => [
			key,
			key === "env" || SECRET.test(key) ? HIDDEN : redacted(inner),
		]),
	);
}

const printed = (value) => shorten(JSON.stringify(value));

// The value the user has at a key. TOML is shown as it is written.
function theirs(path, value) {
	if (path[0] === "env" || path.some((key) => SECRET.test(key))) return HIDDEN;
	if (value?.tomlRaw === undefined) return printed(redacted(value));
	const raw = value.tomlRaw;
	const private_ =
		raw.includes("{") && (SECRET.test(raw) || /\benv\b/.test(raw));
	return private_ ? HIDDEN : shorten(raw.replace(/\s+/g, " "));
}

const dotted = (path) => path.join(".");

// Our own entry as the preview shows it: the values it sets in the environment stay out.
function shownEntry(entry) {
	const blanked = Object.fromEntries(
		["env", "headers"]
			.filter((field) => entry[field])
			.map((field) => [
				field,
				Object.fromEntries(Object.keys(entry[field]).map((key) => [key, "…"])),
			]),
	);
	return JSON.stringify({ ...entry, ...blanked });
}

// The fields by which two hooks differ, without their values.
export const differingKeys = (a, b) =>
	Object.keys({ ...a, ...b })
		.filter((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]))
		.sort();

export const mcpDifference = (change) => {
	const fields = differingFields(change.seen.value, change.item.value);
	return `differs in: ${fields.join(", ")}`;
};

// What a change is about, short for use under its file and whole for use anywhere.
function subject(change) {
	const { item, at } = change;
	switch (item?.kind) {
		case "key":
			return dotted(at.path);
		case "list":
			return `${dotted(at.path)} ${printed(at.entry)}`;
		case "hook":
			return `hooks.${at.hook.event} ${printed(at.hook.hook.command)}`;
		case "mcp":
			return `MCP server ${item.location}`;
		case "block":
			return "the rules block";
		default:
			return null;
	}
}

export function whatOf(change) {
	const name = subject(change);
	return name === null ? change.where : `${change.where}: ${name}`;
}

const hasOwnFile = (change) =>
	!change.item || ["skill", "block"].includes(change.item.kind);

function skillLine({ op, seen }) {
	if (op === "install") return "copy the skill";
	if (op === "adopt") return "already there, only recorded";
	if (seen.link !== undefined) return "replace the link with the skill";
	return op === "update" ? "update the skill" : "replace the skill";
}

function commandLine({ upgradeFrom, argv }) {
	const what = upgradeFrom ? `upgrade from ${upgradeFrom}` : "install";
	return `${what}, run: ${argv.join(" ")}`;
}

// The line of one change, under its file unless the file is the change.
function previewLine(change) {
	const { op, item, at, seen } = change;
	if (op === "command") return commandLine(change);
	if (!item) return `link to ${change.shownLink}`;
	if (item.kind === "skill") return skillLine(change);
	if (op === "adopt") {
		const name = item.kind === "block" ? "" : `${subject(change)}: `;
		return `${name}already there, only recorded`;
	}
	switch (item.kind) {
		case "key": {
			const value = printed(item.value);
			return seen.present
				? `${dotted(at.path)}: ${theirs(at.path, seen.value)} → ${value}`
				: `${dotted(at.path)}: add ${value}`;
		}
		case "list":
			return `${dotted(at.path)}: add ${printed(at.entry)}`;
		case "hook": {
			const command = printed(at.hook.hook.command);
			if (!seen.present) return `hooks.${at.hook.event}: add ${command}`;
			const fields = differingKeys(seen.value, at.hook.hook).join(", ");
			return `hooks.${at.hook.event}: change ${command} (${fields})`;
		}
		case "mcp":
			return seen.present
				? `replace MCP server ${item.location} (${mcpDifference(change)})`
				: `add MCP server ${item.location}`;
		default:
			return op === "install"
				? "add the rules block"
				: "update the rules block";
	}
}

function commandLines({ item, commands = [] }) {
	return commands.map((argv) => {
		const shown = argv[2] === "add-json" ? shownEntry(item.value) : null;
		return `run: ${[...argv.slice(0, shown ? -1 : undefined), shown].filter(Boolean).join(" ")}`;
	});
}

function groupLines(changes) {
	const files = new Map();
	for (const change of changes) {
		if (!files.has(change.where)) files.set(change.where, []);
		files.get(change.where).push(change);
	}
	return [...files].flatMap(([where, inFile]) => {
		const lines = inFile.flatMap((change) => [
			previewLine(change),
			...commandLines(change),
		]);
		return inFile.every(hasOwnFile)
			? lines.map((line) => `  ${where}: ${line}`)
			: [`  ${where}`, ...lines.map((line) => `    ${line}`)];
	});
}

// A reason that quotes a command's output stays under its entry.
const entryLine = ({ part, what, why, reason }) =>
	`  ${[part, what, why ?? reason].filter(Boolean).join(": ")}`.replaceAll(
		"\n",
		"\n    ",
	);

const section = (title, lines) => (lines.length ? [title, ...lines] : []);

export function previewText(plan) {
	if (!plan.changes.length) return NOTHING;
	const parts = [{ id: "creedify", label: "creedify itself" }, ...plan.parts];
	const groups = parts.flatMap(({ id, label }) => {
		const changes = plan.changes.filter((change) => change.part === id);
		return section(`${label} (${id})`, groupLines(changes));
	});
	const comments = plan.changes.some((change) => change.comments);
	const notes = [
		...plan.notes,
		...(comments
			? [
					"Comments inside a value that is replaced in ~/.codex/config.toml are not kept while creedify's value is there; remove brings them back.",
				]
			: []),
	];
	return [
		"Changes:",
		...groups,
		...section("Skipped:", plan.skipped.map(entryLine)),
		...section("Cannot be done:", plan.failed.map(entryLine)),
		...section(
			"Notes:",
			notes.map((note) => `  ${note}`),
		),
	].join("\n");
}

const DONE = { install: "added", update: "updated", adopt: "already there" };

export function doneText(change) {
	const { op, item } = change;
	if (op === "command") {
		const verb = change.upgradeFrom ? "upgraded" : "installed";
		return `${verb} ${change.where}: ran ${change.argv.join(" ")}`;
	}
	if (!item) return `linked ${change.where} to ${change.shownLink}`;
	if (item.kind !== "skill") return `${DONE[op]}: ${whatOf(change)}`;
	if (op === "adopt") return `already there: the skill ${change.where}`;
	const verb = op === "install" ? "copied" : "updated";
	return `${verb} the skill ${change.where}`;
}

export function reportText({ done, skipped, failed }) {
	const lines = [
		...section(
			"Done:",
			done.map(({ part, text }) => `  ${part}: ${text}`),
		),
		...section("Skipped:", skipped.map(entryLine)),
		...section("Failed:", failed.map(entryLine)),
	];
	return lines.join("\n");
}

const option = (id, label) => ({ id, label });

// One line each, because a line break would upset how the prompt is redrawn.
export function questionFor(change, { recorded, deleted }) {
	const { item, at, seen } = change;
	const what = whatOf(change);
	if (deleted) {
		const [no, yes] =
			item.kind === "skill" ? ["skip", "replace"] : ["theirs", "ours"];
		return {
			text: `${what} was installed by creedify and you deleted it. Install it again?`,
			options: [
				option(no, "Leave it deleted"),
				option(yes, "Install it again"),
			],
		};
	}
	if (item.kind === "skill") {
		const problem = recorded
			? "was edited since creedify installed it"
			: "is there already and differs from creedify's copy";
		return {
			text: `The skill ${what} ${problem}. Replace it?`,
			options: [
				option("skip", "Skip: keep your folder as it is"),
				option("replace", "Replace it with creedify's copy"),
			],
		};
	}
	let text = `${what} differs from creedify's.`;
	let keep = "Keep yours";
	let use = "Use creedify's";
	if (item.kind === "key") {
		const have = theirs(at.path, seen.value);
		const ours = printed(item.value);
		text = `${change.where}: ${dotted(at.path)} is ${have}; creedify's value is ${ours}. Which should it be?`;
		keep = `Keep yours: ${have}`;
		use = `Use creedify's: ${ours}`;
	} else if (item.kind === "hook") {
		const fields = differingKeys(seen.value, at.hook.hook).join(", ");
		text = `${what}: your hook differs from creedify's in: ${fields}. Which should it be?`;
	} else if (item.kind === "mcp") {
		text = `${what} ${mcpDifference(change)}. Which should it be?`;
	} else if (item.kind === "block") {
		text = `${what} was edited by hand. Which should it be?`;
	}
	return { text, options: [option("theirs", keep), option("ours", use)] };
}

export function declinedReason({ recorded, deleted, known, change }) {
	const skill = change.item.kind === "skill";
	const again = `to change that, run ./install.sh again and answer ${skill ? "replace" : "with creedify's"}`;
	if (known) return `kept earlier, as you answered then`;
	if (deleted) return `you deleted it, so it stays deleted; ${again}`;
	if (!skill) return `kept yours; ${again}`;
	const problem = recorded
		? "you edited it since creedify installed it"
		: "it differs from creedify's copy";
	return `${problem}, so it was skipped and not touched; ${again}`;
}

export const laterReason =
	"it was left as it is, because a question about it could not be asked after the install; run ./install.sh again to answer";

export const ownHookReason = (change) =>
	`you have your own hook with this command, which differs in: ${differingKeys(change.seen.value, change.at.hook.hook).join(", ")}; it is left alone`;

export const cutDownReason = (change) =>
	`your entry is kept, because claude mcp add-json could not put it back: it does not keep ${claudeWouldDrop(change.seen.value).join(", ")}; change it by hand to get creedify's`;
