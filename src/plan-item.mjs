// How one item of a plan is read, compared with the record and put into the plan. Writes nothing.
import { createHash } from "node:crypto";
import { lstatSync, readlinkSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { guardPath, readManaged, recordName } from "./files.mjs";
import {
	addEntry,
	addHook,
	findHook,
	getAt,
	hasEntry,
	parseJson,
	printJson,
	replaceHook,
	setAt,
	SettingsError,
} from "./json-settings.mjs";
import {
	claudeWouldDrop,
	ownAgain,
	readEntry,
	sameEntry,
	sameText,
} from "./mcp.mjs";
import { BlockError, readBlock, writeBlock } from "./preferences/block.mjs";
import {
	cutDownReason,
	declinedReason,
	keptEarlier,
	ownHookReason,
	questionFor,
	whatOf,
} from "./report.mjs";
import { readSkill } from "./skills.mjs";
import { TARGETS } from "./targets.mjs";
import {
	commentsInside,
	commentsOf,
	getToml,
	getTomlRaw,
	newBeside,
	setToml,
} from "./toml-settings.mjs";

export class PlanError extends Error {
	name = "PlanError";
}

const KNOWN_ERRORS = [
	"BlockError",
	"BundleError",
	"FileError",
	"InstallError",
	"McpError",
	"PlanError",
	"ProtectedFileError",
	"SettingsError",
];

// A bug must not read like something wrong with the user's files.
export const reasonOf = (error) =>
	KNOWN_ERRORS.includes(error.name)
		? error.message
		: `unexpected error: ${error.name}: ${error.message}`;

export const ABSENT = { present: false };
const present = (value) => ({ present: true, value });

export const sha = (text) => createHash("sha256").update(text).digest("hex");
const isToml = (file) => file.endsWith(".toml");

// `takes` are blocks that stay as they are, for the record of one more agent. `without` are the agents
// that keep a block which is on no record, and so have none of creedify's.
export const emptyOut = () => ({
	changes: [],
	questions: [],
	skipped: [],
	takes: [],
	without: [],
});

// Names the file in what is found wrong with its text.
function inFile(ctx, file, work) {
	try {
		return work();
	} catch (error) {
		if (!(error instanceof SettingsError || error instanceof BlockError)) {
			throw error;
		}
		throw new PlanError(`${ctx.tilde(file)}: ${error.message}`);
	}
}

const readDoc = (ctx, file) => parseJson(readManaged(ctx, file));

function linkState(path) {
	const stat = lstatSync(path, { throwIfNoEntry: false });
	if (!stat) return ABSENT;
	return stat.isSymbolicLink()
		? { present: true, link: readlinkSync(path) }
		: { present: true };
}

// What the machine holds where a change applies, in the form of a record's `prior`.
const STATES = {
	skill(ctx, { at }) {
		const found = readSkill(ctx, at.place, {
			from: at.from,
			recorded: at.recorded,
		});
		if (found.state === "absent") return ABSENT;
		if (found.state === "link") return { present: true, link: found.to };
		return present(found.hash);
	},
	key(ctx, { at }) {
		return inFile(ctx, at.file, () => {
			if (!isToml(at.file)) return getAt(readDoc(ctx, at.file), at.path);
			const text = readManaged(ctx, at.file) ?? "";
			const raw = getTomlRaw(text, at.path);
			return raw === null ? ABSENT : present({ tomlRaw: raw });
		});
	},
	list(ctx, { at }) {
		return inFile(ctx, at.file, () => ({
			present: hasEntry(readDoc(ctx, at.file), at.path, at.entry),
		}));
	},
	hook(ctx, { at }) {
		return inFile(ctx, at.file, () => findHook(readDoc(ctx, at.file), at.hook));
	},
	mcp: (ctx, { item }) => readEntry(ctx, item.target, item.location),
	block(ctx, { at }) {
		return inFile(ctx, at.file, () => {
			const found = readBlock(readManaged(ctx, at.file) ?? "");
			return found ? present(sha(found.body)) : ABSENT;
		});
	},
	link: (ctx, { at }) => linkState(at.path),
};

export const readState = (ctx, change) =>
	STATES[change.item?.kind ?? "link"](ctx, change);

// The new text of a settings or instruction file after one change, from its text before it.
export function editText({ item, at, seen, own }, text) {
	if (item.kind === "block") return writeBlock(text, at.body);
	if (item.kind === "key" && isToml(at.file)) {
		return setToml(text ?? "", at.path, own ?? item.value);
	}
	const doc = parseJson(text);
	let containers = [];
	if (item.kind === "key") containers = setAt(doc, at.path, item.value);
	else if (item.kind === "list") {
		containers = addEntry(doc, at.path, at.entry);
	} else if (seen.present) replaceHook(doc, at.hook, at.hook.hook);
	else containers = addHook(doc, at.hook);
	return { text: printJson(doc), containers };
}

// Whether what is there is a given value of ours.
export function holder(ctx, { item, at, seen }) {
	if (item.kind === "list") return () => true;
	if (item.kind === "mcp") return (value) => sameEntry(seen.value, value);
	if (item.kind === "key" && isToml(at.file) && seen.present) {
		const read = getToml(readManaged(ctx, at.file) ?? "", at.path);
		return (value) => isDeepStrictEqual(read.value, value);
	}
	return (value) =>
		seen.link === undefined && isDeepStrictEqual(seen.value, value);
}

const isCodexEntry = ({ kind, target }) => kind === "mcp" && target === "codex";

// The comments inside a value of config.toml, which cannot stay when another value takes its place.
export function innerComments({ item, at }, state) {
	if (!state?.present) return [];
	if (isCodexEntry(item)) return commentsInside(state.value.text);
	return item.kind === "key" && isToml(at.file)
		? commentsInside(`key = ${state.value.tomlRaw}`)
		: [];
}

const parsedToml = ({ tomlRaw }) => getToml(`key = ${tomlRaw}`, ["key"]).value;

// Whether what is there has the value of `known`, a state from before creedify, however it is written.
const isValueOf = ({ item, seen }, known) =>
	isCodexEntry(item)
		? sameEntry(seen.value, known.value)
		: isDeepStrictEqual(parsedToml(seen.value), parsedToml(known.value));

// Whether the user has put a comment inside the value since creedify put it there or found it, which makes
// it an edited one although it is still equal. creedify writes none of its own, so only where the value
// is that of `known` can it have come with some.
export function isAnnotated(change, known) {
	const comments = innerComments(change, change.seen);
	if (!comments.length) return false;
	const isKnown = known?.present && isValueOf(change, known);
	return comments.some(newBeside(isKnown ? innerComments(change, known) : []));
}

// What a replacement does to comments of the user's: "back" when a removal brings them back with the
// value, "gone" when it does not, or null when none is lost.
function commentsLost(change, recorded) {
	const { item, at, seen } = change;
	const isToRead =
		isCodexEntry(item) || (item.kind === "key" && isToml(at.file));
	if (!isToRead || !seen.present) return null;
	const same = isCodexEntry(item) ? sameText : isDeepStrictEqual;
	if (recorded && !same(seen, recorded.prior)) {
		// Those of an entry get lines of their own.
		const isLost = !isCodexEntry(item) && isAnnotated(change, recorded.prior);
		return isLost ? "gone" : null;
	}
	const comments = isCodexEntry(item)
		? commentsOf(seen.value.text)
		: innerComments(change, seen);
	return comments.length ? "back" : null;
}

// Claude Code writes more into an entry than it was given.
const wasBefore = (change, before) =>
	change.item.kind === "mcp" && change.seen.present && before?.present
		? sameEntry(change.seen.value, before.value) && !isAnnotated(change, before)
		: isDeepStrictEqual(change.seen, before);

// Replacing these takes the old one away before the new one is there.
const movesFirst = ({ kind, target }) =>
	kind === "skill" || (kind === "mcp" && target === "claude");

// Whether what is there is creedify's own by this record: the value on it, or, where a run was cut off
// before it put that in place, the one that creedify had there until then.
export const isOwn = ({ value, last }, holds) =>
	holds(value) || (last !== undefined && holds(last));

// What creedify has there until the item is changed next: a change that was cut off may not have put its
// value in place, and an item can have been left with the copy of another part.
export const lastOf = ({ status, value, last }) =>
	status === "pending" ? last : (last ?? value);

// An item that stays for a skill folder, once `speaker`, which said what is there, goes: it says from then on
// what was there before creedify, and which copy of creedify's is.
export function heirOf(speaker, item) {
	const { prior, origin } = speaker;
	const last = lastOf(speaker);
	return { ...item, prior, origin, ...(last !== item.value && { last }) };
}

export function decide(change, recorded, holds) {
	const { item, seen } = change;
	if (!recorded) {
		if (!seen.present) return "install";
		return holds(item.value) ? "adopt" : "differs";
	}
	if (seen.present && holds(item.value)) {
		const upToDate =
			recorded.status === "done" &&
			recorded.part === item.part &&
			isDeepStrictEqual(recorded.value, item.value);
		return upToDate ? "none" : "adopt";
	}
	const isEdited = isAnnotated(change, recorded.prior);
	if (seen.present && !isEdited && isOwn(recorded, holds)) return "update";
	if (recorded.status === "done") return seen.present ? "differs" : "deleted";
	// A change that was cut off. The user gave up what it was to replace for this one value, and only
	// until they said no.
	const isApproved =
		!recorded.refused && isDeepStrictEqual(recorded.value, item.value);
	if (isApproved && wasBefore(change, recorded.before)) {
		return seen.present ? "update" : "install";
	}
	if (seen.present) return "differs";
	// Nothing is there where the change took the old thing away first, or creedify never had anything.
	const isNew = recorded.status === "pending" && recorded.last === undefined;
	return movesFirst(item) || isNew ? "install" : "deleted";
}

export const findItem = (store, { kind, target, location }) =>
	store.data.items.find(
		(item) =>
			item.kind === kind &&
			item.target === target &&
			item.location === location,
	);

export const sameItem = (a, b) =>
	a.kind === b.kind && a.target === b.target && a.location === b.location;

// The file that a path leads to now, by whatever link, or null for none that creedify may open.
export function endOf(ctx, path) {
	try {
		return guardPath(ctx, path);
	} catch {
		return null;
	}
}

// The one that the agent of this block reads now.
export const placeOf = (ctx, { location }) =>
	endOf(ctx, join(ctx.home, String(location)));

// The file that a block, or an answer about one, was put on record for. It has a `file` where the path of
// its agent led there by a link.
export const fileOf = (ctx, { file, location }) =>
	resolve(guardPath(ctx, ctx.home), String(file ?? location));

// Of the items for one skill folder, the one that says what is there and what was before creedify. A skills
// folder that became a link after an install is gone with what it held, so it is that of one that still is a
// folder.
export function itemOfFolder(ctx, items) {
	const isFolder = ({ location }) => {
		const folder = dirname(location);
		return recordName(ctx, join(ctx.home, folder)) === folder;
	};
	return (
		items.find(isFolder) ??
		items.find(({ prior }) => prior?.present) ??
		items[0]
	);
}

// Whether an answer is about the block of the file at `place`, whichever agent it was for.
export const isAnswerAt = (ctx, answer, place) =>
	answer.kind === "block" && fileOf(ctx, answer) === place;

// Whether an answer is about this item. One about a block is about that of its file, which each agent
// that reads it has.
export const isAnswerTo = (ctx, answer, item) =>
	item.kind === "block"
		? isAnswerAt(ctx, answer, placeOf(ctx, item))
		: sameItem(answer, item);

// The answer "keep yours" about this item, while creedify still declares the value declined.
export const keptAnswer = (ctx, store, item) =>
	store.data.kept.find(
		(kept) =>
			isAnswerTo(ctx, kept, item) &&
			isDeepStrictEqual(kept.declined, item.value),
	);

function question(change, about) {
	const { item } = change;
	// The spec has only skills asked about again.
	const kept =
		item.kind === "skill"
			? null
			: {
					kind: item.kind,
					target: item.target,
					location: item.location,
					part: change.part,
					declined: item.value,
				};
	const { text, options } = questionFor(change, about);
	return {
		id: `${item.kind}:${item.target}:${item.location}`,
		type: item.kind,
		part: change.part,
		target: item.target,
		location: item.location,
		text,
		options,
		change,
		kept,
		why: declinedReason({ ...about, change }),
	};
}

export const skip = (out, change, why) =>
	out.skipped.push({ part: change.part, what: whatOf(change), why });

// Puts one item into the plan: as a change, a question, something left alone, or nothing.
export function propose(world, out, change, recorded, action) {
	const { ctx, store } = world;
	const { item, seen } = change;
	if (action === "none" || action === "adopt") {
		// The machine holds creedify's value, so an earlier "no" to it says nothing any more.
		for (const kept of store.data.kept) {
			if (isAnswerTo(ctx, kept, item)) world.stale?.add(kept);
		}
		if (action === "adopt") out.changes.push({ ...change, op: "adopt" });
		return;
	}
	// "install" on record: a run was cut off before it wrote a block where there was none.
	const isNewBlock =
		item.kind === "block" &&
		(action === "install" || (!recorded && change.isFree));
	// Also where the user has since deleted theirs: that is no yes to creedify's value. A new block has
	// nothing of theirs to keep.
	if (!isNewBlock && keptAnswer(ctx, store, item)) {
		skip(out, change, keptEarlier);
		return;
	}
	if (action === "install" || action === "update") {
		out.changes.push({ ...change, op: action });
		return;
	}
	const deleted = action === "deleted";
	const next = { ...change, op: deleted ? "install" : "update" };
	if (isNewBlock) {
		out.changes.push(next);
		return;
	}
	if (item.kind === "hook" && !recorded) {
		skip(out, change, ownHookReason(change));
		return;
	}
	if (
		item.kind === "mcp" &&
		item.target === "claude" &&
		seen.present &&
		!(recorded && sameEntry(seen.value, recorded.value)) &&
		claudeWouldDrop(seen.value).length
	) {
		skip(out, change, cutDownReason(change));
		return;
	}
	const asked = question(next, { recorded: Boolean(recorded), deleted });
	// A no to it ends a change that was cut off.
	asked.ends = recorded?.status === "pending" && !recorded.refused;
	out.questions.push(asked);
}

// Proposes a change to one item of a file, which `at` locates. `recorded` stands in for the
// item's own record. `isFree` says of a block on no record that it cannot be an edit of the user's.
export function proposeItem(
	world,
	out,
	{ part, kind, target, location, value, at, recorded: given, isFree },
) {
	const { ctx, store } = world;
	const item = { kind, target, location, part: part.id, value };
	const change = { part: part.id, target, item, at, isFree };
	change.where =
		kind === "mcp"
			? TARGETS.find(({ id }) => id === target).mcp.file
			: ctx.tilde(at.file);
	change.seen = readState(ctx, change);
	const recorded = given ?? findItem(store, item);
	item.origin = kind === "block" ? "added" : "already-there";
	const action = decide(change, recorded, holder(ctx, change));
	if (action !== "adopt") item.origin = "added";
	if (kind === "block") item.prior = ABSENT;
	// Nothing below applies to an item that is only recorded.
	if (action !== "none" && action !== "adopt") {
		change.own = ownText(change, recorded?.prior);
		// Catches, before the preview, what could not be written.
		if (at.file) {
			inFile(ctx, at.file, () => editText(change, readManaged(ctx, at.file)));
		}
		if (kind === "mcp" && target === "claude") describeCommands(change);
		change.comments = commentsLost(change, recorded);
	}
	propose(world, out, change, recorded, action);
}

// The user's value from before creedify as they wrote it, where creedify's has become the same.
function ownText({ item, at }, prior) {
	if (item.kind === "mcp") return ownAgain(prior, item.value);
	const isKey = item.kind === "key" && isToml(at.file) && prior?.present;
	return isKey && isDeepStrictEqual(parsedToml(prior.value), item.value)
		? prior.value
		: null;
}

// The commands a change to Claude Code's entry runs.
function describeCommands(change) {
	const { item, seen, own } = change;
	const command = (...args) => ["claude", "mcp", ...args];
	change.commands = [
		...(seen.present ? [command("remove", "-s", "user", item.location)] : []),
		command(
			"add-json",
			"-s",
			"user",
			item.location,
			JSON.stringify(own ?? item.value),
		),
	];
}
