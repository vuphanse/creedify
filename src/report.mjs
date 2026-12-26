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

const withNote = (line, { note }) => (note ? `${line}; ${note}` : line);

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

const ERASE = "delete the record, and the cached skills in ~/.creedify/cache";

function putBackLine(change) {
	const { item, at, seen, restore } = change;
	const { prior } = item;
	switch (item.kind) {
		case "skill": {
			let line = restore.present ? "put back your folder" : "delete the skill";
			if (restore.link !== undefined) line = "put back your link";
			return withNote(line, change);
		}
		case "key":
			return prior.present
				? `${dotted(at.path)}: ${printed(item.value)} → ${theirs(at.path, prior.value)}`
				: `${dotted(at.path)}: remove ${printed(item.value)}`;
		case "list":
			return `${dotted(at.path)}: remove ${printed(at.entry)}`;
		case "hook": {
			const command = printed(item.value.command);
			if (!prior.present) return `hooks.${at.hook.event}: remove ${command}`;
			const fields = differingKeys(prior.value, item.value).join(", ");
			return `hooks.${at.hook.event}: put back your ${command} (${fields})`;
		}
		case "mcp": {
			if (!prior.present) return `remove MCP server ${item.location}`;
			const differs = seen.present
				? ` (differs in: ${differingFields(seen.value, prior.value).join(", ")})`
				: "";
			return `put back your MCP server ${item.location}${differs}`;
		}
		default:
			return "remove the rules block";
	}
}

function removalLine(change) {
	const { op, item, note } = change;
	if (op === "erase") return ERASE;
	if (!item) return "delete the link";
	if (op === "render") return "update the rules block";
	if (op === "hand") {
		const isSame = change.seen.value === item.value;
		if (!change.holding.length) {
			return `copy the skill of ${item.part}, which now supplies it`;
		}
		if (change.isMove) {
			return isSame
				? "it stays for this agent; nothing is copied"
				: "update the skill, which stays for this agent";
		}
		return isSame
			? `${item.part} now supplies it; nothing is copied`
			: `update to the copy of ${item.part}, which now supplies it`;
	}
	if (op === "remove") return putBackLine(change);
	const name = subject(change);
	return name === null ? note : `${name}: ${note}`;
}

// The line of one change, under its file unless the file is the change.
function previewLine(change) {
	const { op, item, at, seen } = change;
	if (change.removal) return removalLine(change);
	if (op === "command") return commandLine(change);
	if (op === "import") return `copy from ${change.shownFrom}`;
	if (!item) return `link to ${change.shownLink}`;
	if (item.kind === "skill") return withNote(skillLine(change), change);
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

function commandLines({ item, commands = [], removal }) {
	return commands.map((argv) => {
		// A removal hands the earlier entry over as input, so no argument stands for it.
		const shown =
			argv[2] === "add-json" && !removal ? shownEntry(item.value) : null;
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

// Whether the record has something to learn from a run that changes nothing else.
export const changesRecord = ({ unfinished, outdated, moves, takes }) =>
	Boolean(unfinished || outdated?.length || moves?.length || takes?.length);

const COMMENTS_LOST = {
	back: "Comments in a value or MCP server of yours that is replaced in ~/.codex/config.toml are not kept while creedify's is there; remove brings them back.",
	gone: "A comment that you put inside a value that is replaced in ~/.codex/config.toml goes with it; the copy of the file that this run puts into ~/.creedify/backups/ has it.",
};

export function previewText(plan) {
	// Parts that are removed may have nothing left but their record.
	if (
		!plan.changes.length &&
		!plan.removal?.parts.length &&
		!changesRecord(plan)
	) {
		return NOTHING;
	}
	const parts = new Map([["creedify", "creedify itself"]]);
	// A removal knows a part only by its record, which a part of this run may not have yet.
	for (const { id, label } of [
		...plan.parts,
		...(plan.removal?.groups ?? []),
	]) {
		if (!parts.has(id)) parts.set(id, label);
	}
	const groups = [...parts].flatMap(([id, label]) => {
		const changes = plan.changes.filter(
			(change) => change.part === id && !change.quiet,
		);
		return section(`${label} (${id})`, groupLines(changes));
	});
	const lost = new Set(plan.changes.map((change) => change.comments));
	const notes = [
		...plan.notes,
		...Object.entries(COMMENTS_LOST).flatMap(([what, note]) =>
			lost.has(what) ? [note] : [],
		),
	];
	const of = plan.outdated?.length ? `, for ${plan.outdated.join(", ")}` : "";
	return [
		"Changes:",
		...(groups.length ? groups : [`  only creedify's record changes${of}`]),
		...section("Skipped:", plan.skipped.map(entryLine)),
		...section("Cannot be done:", plan.failed.map(entryLine)),
		...section(
			"Notes:",
			notes.map((note) => `  ${note}`),
		),
	].join("\n");
}

const DONE = { install: "added", update: "updated", adopt: "already there" };

function removedText(change) {
	const { op, item, where, note } = change;
	if (op === "erase") return `deleted ${where} and the cached skills`;
	if (!item) return `deleted the link ${where}`;
	if (op === "render") return `updated: ${whatOf(change)}`;
	if (op === "forget") return `left as it is: ${whatOf(change)}: ${note}`;
	if (op === "hand") {
		let verb = change.seen.value === item.value ? "kept" : "updated";
		if (!change.holding.length) verb = "copied";
		const why = change.isMove
			? "which stays for this agent"
			: `which now belongs to ${item.part}`;
		return `${verb} the skill ${where}, ${why}`;
	}
	if (item.kind !== "skill") {
		const verb = item.prior.present ? "put back" : "removed";
		return `${verb}: ${whatOf(change)}`;
	}
	const line = change.restore.present
		? `put back your skill ${where}`
		: `deleted the skill ${where}`;
	return withNote(line, change);
}

export function doneText(change) {
	const { op, item } = change;
	if (change.removal) return removedText(change);
	if (op === "command") {
		const verb = change.upgradeFrom ? "upgraded" : "installed";
		return `${verb} ${change.where}: ran ${change.argv.join(" ")}`;
	}
	if (op === "import") {
		return `copied ${change.shownFrom} to ${change.where}`;
	}
	if (!item) return `linked ${change.where} to ${change.shownLink}`;
	if (item.kind !== "skill") return `${DONE[op]}: ${whatOf(change)}`;
	let line = `${op === "install" ? "copied" : "updated"} the skill ${change.where}`;
	if (op === "adopt") line = `already there: the skill ${change.where}`;
	return withNote(line, change);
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

// The report of a removal. Its last line says where the files it changed are as they were.
export function removalReport({ notes, uninstall, backup, ...result }) {
	const commands = uninstall.map((argv) => `  ${argv.join(" ")}`);
	return [
		reportText(result),
		...section(
			"Notes:",
			notes.map((note) => `  ${note}`),
		),
		...section(
			"To uninstall the CLIs, run these yourself; creedify does not run them:",
			commands,
		),
		...(backup
			? [`What this run changed or deleted is as it was in ${backup}`]
			: []),
	]
		.filter(Boolean)
		.join("\n");
}

// --- What a removal leaves, and why ---

export function staysNote({ prior, origin }) {
	if (!prior.present) return "already gone";
	return origin === "already-there"
		? "it was there before creedify, so it stays"
		: "it is already as it was before creedify";
}

export const alreadyBack = ({ missing }) =>
	`your entry is back, without ${missing.join(", ")}; the kept copy of it is dropped`;

export const blockEdited = (file) =>
	`${file}: the rules block was edited by hand, so it was left as it is; run ./install.sh to settle it`;

export const blockMissing = (file) =>
	`${file}: the rules block is no longer there, so nothing was written; run ./install.sh to settle it`;

export const unknownStays =
	"creedify has no record of it, so it may be yours and stays; delete it by hand if you do not want it";

export const removedMeanwhile =
	"creedify was removed meanwhile, so no rules block was written.";

// `left` are the blocks that stayed in their files when their part went, and `unknown` the files with a
// block that may be the user's.
export function noBlockInstalled(left, unknown) {
	const listed = (files) =>
		[...new Set(files)].map((file) => `~/${file}`).join(" and in ");
	const none = "No rules block is installed, so none was written";
	const said = [`${none}; it comes with working-setup, through ./install.sh`];
	if (left.length) {
		const files = left.map(({ location, file }) => file ?? location);
		const parts = [...new Set(left.map(({ part }) => part))].join(", ");
		said[0] = `${none}. One stayed in ${listed(files)} when ${parts} went. To have creedify look after it again, or to get a new one if you deleted it, run ./install.sh and choose ${parts}`;
	}
	if (unknown.length) {
		said.push(
			`creedify has no record of the block in ${listed(unknown)}, and left it as it is; delete it by hand first if you want creedify's there`,
		);
	}
	return said.join(". ");
}

export const importQuestion = (from, to, part) => ({
	id: "import",
	type: "import",
	part,
	text: `Import your preferences from ${from} into ${to}? The old file is not touched.`,
	options: [option("ours", "import them"), option("theirs", "do not import")],
});

export const keptImport =
	"not imported, as you answered then; copy the file by hand if you want it after all";

export const declinedImport = "not imported; creedify does not ask again";

export const unaskedImport =
	"not imported, because --yes answers no questions; run ./install.sh without it to be asked";

export const keptEdited = (files) =>
	`the entry that was there is saved in ${files.join(" and ")}`;

const NAME_FOLDER =
	"(for an extra part, name its folder with --extra-parts again)";

// What brings the copy of the part that is due to supply a skill, by its record. `isTheirs` says that a skill
// of the user's is in its place.
export function broughtBack({ part, source }, record, isTheirs) {
	const copy = source === "corpus" ? "the corpus copy" : `the copy of ${part}`;
	const comes = isTheirs ? "asks before it replaces your skill with" : "brings";
	const line = `the next ./install.sh ${comes} ${copy}`;
	return record?.extra ? `${line} ${NAME_FOLDER}` : line;
}

export const mayBeBroughtBack = `if another installed part has it too, the next ./install.sh brings that part's copy ${NAME_FOLDER}`;

// Of a skill that a part leaves alone, because a later one has it too.
export const leftToLater = (next, record, isTheirs) =>
	`it is left to ${next.part}, which has this skill too and comes later in the list; ${broughtBack(next, record, isTheirs)}`;

export const backupGone = (path) =>
	`the backup of what you had (${path}) is gone, so nothing is put back`;

export const stateStays = (command) =>
	`it stays, with what is left to remove; run ${command} again`;

export const notAttempted =
	"not attempted, because another step of this part failed; it stays on record";

// Said of a Claude Code entry from before creedify whose item leaves the record.
export const willBeSaved =
	"the entry you had before creedify will be saved in this run's backup folder";
export const savedAt = (file) =>
	`the entry you had before creedify is now in ${file}`;
export const keptOnRecord = "creedify keeps it on record";

// What the user had before creedify, for an item that leaves the record without it.
function earlier({ item, at, where, uncopied }) {
	const { prior, kind, location, target, value } = item;
	if (!prior.present) return "";
	if (kind === "skill") {
		if (prior.backup) {
			return `; your folder from before creedify is in ~/${prior.backup}`;
		}
		return prior.link === undefined
			? ""
			: `; before creedify it was a link to ${prior.link}`;
	}
	if (kind === "key") {
		return `; before creedify it was ${theirs(at.path, prior.value)}`;
	}
	// The install copied the file before it replaced an entry. Claude Code's is never copied,
	// so that entry is saved apart.
	if (
		kind === "mcp" &&
		target !== "claude" &&
		!uncopied &&
		differingFields(prior.value, value).length
	) {
		return `; your entry ${location} from before creedify is in the copy of ${where} that the install made under ~/.creedify/backups/`;
	}
	return "";
}

// Of a skill that creedify put into a folder which its agent does not read any more, where the user has
// something to find by hand: the `copy` that is still there, or what they had there before.
export function strayReason(item, copy) {
	const had = earlier({ item });
	if (!copy && !had) return null;
	let why =
		"this agent reads another skills folder than when creedify installed it, so what you had there is not put back";
	if (copy) {
		const because = copy.isRead
			? "creedify did not install it for the agent that reads that folder now"
			: "no agent reads that folder any more";
		why = `the copy in ${copy.where} stays, because ${because}; delete it by hand if you do not want it`;
	}
	return `${why}${had}`;
}

// Whether the reason an item is left would point to the copy of an entry in a backup.
export const namesCopy = ({ kind, target, prior, value }) =>
	kind === "mcp" &&
	target !== "claude" &&
	prior.present &&
	differingFields(prior.value, value).length > 0;

export function leftReason(change, state) {
	const { item, seen, where } = change;
	if (state === "deleted") {
		return `you deleted it, so it stays deleted${earlier(change)}`;
	}
	if (state === "extended") {
		const table = `[mcp_servers.${item.location}]`;
		return `you added ${change.beside.join(", ")} under it, which Codex cannot read without the server, so the server and what you added stay; delete ${table} and all tables under it from ${where} by hand if you do not want them`;
	}
	const stays = (by) => `so it stays; ${by} if you do not want it`;
	switch (item.kind) {
		case "skill":
			return `you edited it since creedify installed it, ${stays("delete the folder by hand")}${earlier(change)}`;
		case "key":
			return `you changed it since creedify set it, ${stays("delete it by hand")}${earlier(change)}`;
		case "hook": {
			const fields = differingKeys(seen.value, item.value).join(", ");
			return `your hook differs from creedify's in: ${fields}, ${stays(`delete it from ${where} by hand`)}${earlier(change)}`;
		}
		case "mcp": {
			const fields = differingFields(seen.value, item.value).join(", ");
			const by =
				item.target === "claude"
					? `run ${`\`claude mcp remove -s user ${item.location}\``}`
					: `delete it from ${where} by hand`;
			const what = fields
				? `it differs in: ${fields} from what creedify set`
				: "you put a comment inside one of its values";
			return `${what}, ${stays(by)}${earlier(change)}`;
		}
		default:
			return "you edited the block, so it is left as it is; delete it by hand, from its BEGIN line to its END line";
	}
}

// Why a block is left alone whose agent reads another file by now than the one that creedify wrote it to,
// and what to do by hand. `now` is null where creedify does not follow the path, `holds` are those of the
// two files that can have a block. `isLeft` says that the part is off the record, and `isGone` that this
// run takes it off, so that it is not to be installed again.
export function heldReason(pair) {
	const { path, was, now, isThere, holds, own, others } = pair;
	const { part, isLeft, isGone } = pair;
	const leads = now
		? `${now}${isThere ? "" : ", which does not exist,"} is read in its place now`
		: `creedify does not follow where ${path} leads now`;
	const also = others.length
		? `, nor for another agent that reads one of them (${others.join(", ")})`
		: "";
	const why = `creedify last wrote it to ${was}, and ${leads}, so neither file was touched for ${own.join(" and ")}${also}`;
	const steps = holds.length
		? [
				`delete the block by hand, from its BEGIN line to its END line, in ${holds.join(" and in ")}`,
			]
		: [];
	if (isGone) return [why, ...steps].join("; ");
	// A part that was removed is not ticked any more, so it has to be named.
	const remove = isLeft ? "" : `./install.sh remove ${part} and `;
	steps.push(`run ${remove}./install.sh --parts ${part}`);
	return `${why}; put ${path} back as before and run ./install.sh, or ${steps.join(", then ")}`;
}

export const editedBlockReason = (rules) =>
	`you edited the block, so it is left as it is; take these rules out by hand: ${rules.map((rule) => rule.rule).join(" / ")}`;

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
		text = recorded
			? `${what} was edited by hand. Which should it be?`
			: `${what} is one that creedify has no record of, so it may hold an edit of yours. Which should it be?`;
	}
	return { text, options: [option("theirs", keep), option("ours", use)] };
}

const ASKED_AGAIN = "creedify asks again only when its own value changes";

export const keptEarlier = `kept earlier, as you answered then; ${ASKED_AGAIN}`;

// Only a skill is asked about on every run.
export function declinedReason({ recorded, deleted, change }) {
	const skill = change.item.kind === "skill";
	const again = skill
		? "to change that, run ./install.sh again and answer replace"
		: ASKED_AGAIN;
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
