// Works out what a run would change. Reads the machine and the record; writes nothing.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readlinkSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { realPath } from "./context.mjs";
import {
	guardPath,
	homeRelative,
	ownFolder,
	ProtectedFileError,
	readManaged,
	refuseCredentials,
} from "./files.mjs";
import {
	addEntry,
	addHook,
	findHook,
	getAt,
	hasEntry,
	matcherKey,
	parseJson,
	printJson,
	replaceHook,
	setAt,
	SettingsError,
} from "./json-settings.mjs";
import { claudeWouldDrop, readEntry, sameEntry } from "./mcp.mjs";
import { BlockError, readBlock, writeBlock } from "./preferences/block.mjs";
import {
	loadLayers,
	localPreferencesPath,
	renderBody,
} from "./preferences/layers.mjs";
import {
	cutDownReason,
	declinedReason,
	ownHookReason,
	questionFor,
	whatOf,
} from "./report.mjs";
import { readSkill, readSource } from "./skills.mjs";
import { getToml, getTomlRaw, setToml } from "./toml-settings.mjs";
import { TARGETS } from "./targets.mjs";

export class PlanError extends Error {
	name = "PlanError";
}

const KNOWN_ERRORS = [
	"BlockError",
	"FileError",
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

const ABSENT = { present: false };
const present = (value) => ({ present: true, value });

export const sha = (text) => createHash("sha256").update(text).digest("hex");
const isToml = (file) => file.endsWith(".toml");
const targetOf = (id) => TARGETS.find((target) => target.id === id);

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
export function editText({ item, at, seen }, text) {
	if (item.kind === "block") return writeBlock(text, at.body);
	if (item.kind === "key" && isToml(at.file)) {
		return setToml(text ?? "", at.path, item.value);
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
function holder(ctx, { item, at, seen }) {
	if (item.kind === "list") return () => true;
	if (item.kind === "mcp") return (value) => sameEntry(seen.value, value);
	if (item.kind === "key" && isToml(at.file) && seen.present) {
		const read = getToml(readManaged(ctx, at.file) ?? "", at.path);
		return (value) => isDeepStrictEqual(read.value, value);
	}
	return (value) =>
		seen.link === undefined && isDeepStrictEqual(seen.value, value);
}

function decide(change, recorded, holds) {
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
	if (seen.present && holds(recorded.value)) return "update";
	// A change that was cut off: what was there before it is not the user's doing.
	if (recorded.status !== "done" && isDeepStrictEqual(seen, recorded.before)) {
		return seen.present ? "update" : "install";
	}
	return seen.present ? "differs" : "deleted";
}

const findItem = (store, { kind, target, location }) =>
	store.data.items.find(
		(item) =>
			item.kind === kind &&
			item.target === target &&
			item.location === location,
	);

const isKept = (store, entry) =>
	store.data.kept.some((kept) => isDeepStrictEqual(kept, entry));

function question(store, change, about) {
	const { item } = change;
	const kept =
		item.kind === "skill"
			? null
			: {
					kind: item.kind,
					target: item.target,
					location: item.location,
					declined: item.value,
				};
	const known = kept !== null && isKept(store, kept);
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
		known,
		why: declinedReason({ ...about, known, change }),
	};
}

const skip = (out, change, why) =>
	out.skipped.push({ part: change.part, what: whatOf(change), why });

// Puts one item into the plan: as a change, a question, something left alone, or nothing.
function propose(world, out, change, recorded, action) {
	const { item, seen } = change;
	const { store } = world;
	if (action === "none") return;
	if (action === "install" || action === "update") {
		out.changes.push({ ...change, op: action });
		return;
	}
	if (action === "adopt") {
		out.changes.push({ ...change, op: "adopt" });
		return;
	}
	const deleted = action === "deleted";
	const next = { ...change, op: deleted ? "install" : "update" };
	if (item.kind === "block" && !recorded) {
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
	out.questions.push(
		question(store, next, { recorded: Boolean(recorded), deleted }),
	);
}

// Proposes a change to one item of a file, which `at` locates.
function proposeItem(world, out, { part, kind, target, location, value, at }) {
	const { ctx, store } = world;
	const item = { kind, target, location, part: part.id, value };
	const change = { part: part.id, target, item, at };
	change.where = kind === "mcp" ? MCP_FILES[target] : ctx.tilde(at.file);
	change.seen = readState(ctx, change);
	const recorded = findItem(store, item);
	item.origin = kind === "block" ? "added" : "already-there";
	const action = decide(change, recorded, holder(ctx, change));
	if (action !== "adopt") item.origin = "added";
	if (kind === "block") item.prior = ABSENT;
	// Nothing below applies to an item that is only recorded.
	if (action !== "none" && action !== "adopt") {
		// Catches, before the preview, what could not be written.
		if (at.file) {
			inFile(ctx, at.file, () => editText(change, readManaged(ctx, at.file)));
		}
		if (kind === "mcp") describeMcp(change);
		if (kind === "key" && isToml(at.file)) {
			change.comments = /^[[{]/.test(change.seen.value?.tomlRaw ?? "");
		}
	}
	propose(world, out, change, recorded, action);
}

const MCP_FILES = {
	claude: "~/.claude.json",
	codex: "~/.codex/config.toml",
	antigravity: "~/.gemini/config/mcp_config.json",
};

// The commands a change to Claude Code's entry runs, and whether it costs comments.
function describeMcp(change) {
	const { item, seen } = change;
	if (item.target === "codex") change.comments = seen.present;
	if (item.target !== "claude") return;
	const command = (...args) => ["claude", "mcp", ...args];
	change.commands = [
		...(seen.present ? [command("remove", "-s", "user", item.location)] : []),
		command(
			"add-json",
			"-s",
			"user",
			item.location,
			JSON.stringify(item.value),
		),
	];
}

function proposeSettings(world, out, part, targets) {
	const { ctx } = world;
	const fileItem = (kind, target, file, location, value, at) => {
		const path = ctx.expand(file);
		proposeItem(world, out, {
			part,
			kind,
			target,
			location: JSON.stringify([homeRelative(ctx, path), ...location]),
			value,
			at: { file: path, ...at },
		});
	};
	const mine = (entries) =>
		entries.filter((entry) => targets.includes(entry.target));

	for (const { target, file, path, value } of mine(part.settings)) {
		fileItem("key", target, file, path, value, { path });
	}
	for (const { target, file, path, add } of mine(part.lists)) {
		for (const entry of add) {
			fileItem("list", target, file, [...path, entry], entry, { path, entry });
		}
	}
	for (const hook of targets.includes("claude") ? part.hooks : []) {
		const path = ctx.expand("~/.claude/settings.json");
		const { event, matcher } = hook;
		proposeItem(world, out, {
			part,
			kind: "hook",
			target: "claude",
			location: JSON.stringify([event, matcherKey(matcher), hook.hook.command]),
			value: hook.hook,
			at: { file: path, hook },
		});
	}
	for (const { target, name, entry } of mine(part.mcp)) {
		proposeItem(world, out, {
			part,
			kind: "mcp",
			target,
			location: name,
			value: entry,
			at: {},
		});
	}
}

// Two agents' folders can be one, by a link.
const realPlace = (ctx, place) =>
	join(guardPath(ctx, dirname(place)), basename(place));

// Where each skill of the chosen parts goes, and which part supplies it: a later one wins.
function skillSources(world, parts, targets) {
	const { ctx, corpus } = world;
	const places = new Map();
	const failures = new Map();
	for (const part of parts) {
		try {
			const own = new Map();
			for (const skill of part.skills) {
				const base = skill.from === "corpus" ? corpus.dir : join(part.dir);
				const from = join(base, "skills", skill.name);
				for (const target of skill.targets) {
					if (!targets.includes(target) || !part.targets.includes(target)) {
						continue;
					}
					const place = join(
						ctx.expand(targetOf(target).skillsDir),
						skill.name,
					);
					const key = realPlace(ctx, place);
					const found = own.get(key) ?? {
						part,
						name: skill.name,
						source: skill.from,
						from,
						places: [],
					};
					found.places.push({ target, place });
					own.set(key, found);
				}
			}
			for (const [key, found] of own) places.set(key, found);
		} catch (error) {
			failures.set(part.id, reasonOf(error));
		}
	}
	return { places, failures };
}

function recordedSkills(world, key) {
	const { ctx, store } = world;
	return store.data.items.filter((item) => {
		if (item.kind !== "skill") return false;
		try {
			return realPlace(ctx, join(ctx.home, item.location)) === key;
		} catch {
			return false;
		}
	});
}

// Parts that are not loaded, such as an extra one left off this run, count as last.
const rank = (world, id) => {
	const at = world.parts.findIndex((part) => part.id === id);
	return at === -1 ? Infinity : at;
};

function proposeSkill(world, out, key, { part, name, source, from, places }) {
	const { ctx, store } = world;
	const recorded = recordedSkills(world, key);
	const primary =
		recorded.find((item) => places.some((p) => p.target === item.target)) ??
		recorded[0];
	if (primary && rank(world, primary.part) > rank(world, part.id)) return;
	if (!statSync(from, { throwIfNoEntry: false })?.isDirectory()) {
		throw new PlanError(`there is no skill ${name} to copy`);
	}
	const { hash, guarded } = readSource(ctx, from);
	const itemFor = (target, location) => ({
		kind: "skill",
		target,
		location,
		part: part.id,
		source,
		value: hash,
		guarded,
	});
	const items = places.map(({ target, place }) =>
		itemFor(target, homeRelative(ctx, place)),
	);
	for (const { target, location } of recorded) {
		if (!items.some((item) => item.target === target)) {
			items.push(itemFor(target, location));
		}
	}

	const [{ place }] = places;
	const change = {
		part: part.id,
		target: items[0].target,
		item: items[0],
		also: items.slice(1),
		where: ctx.tilde(place),
		at: {
			place,
			from,
			recorded: primary && { guarded: primary.guarded },
		},
	};
	change.seen = readState(ctx, change);
	let action = decide(change, primary, holder(ctx, change));
	const unrecorded = items.filter((item) => !findItem(store, item));
	if (action === "none" && unrecorded.length) action = "adopt";

	for (const item of items) {
		const own = findItem(store, item);
		item.origin = action === "adopt" ? "already-there" : "added";
		// The other agent's record of this folder says what was there before creedify.
		if (!own && primary) {
			item.origin = primary.origin;
			item.prior = primary.prior;
		}
	}

	const replaces = action === "update" || action === "differs";
	if (replaces && change.seen.link === undefined) {
		const ships = new Set([...guarded, ...(primary?.guarded ?? [])]);
		try {
			refuseCredentials(ctx, place, (path) => ships.has(path));
		} catch (error) {
			if (!(error instanceof ProtectedFileError)) throw error;
			skip(
				out,
				change,
				`${error.message}; move that file or the folder away by hand to get creedify's copy`,
			);
			return;
		}
	}
	propose(world, out, change, primary, action);
}

const emptyOut = () => ({ changes: [], questions: [], skipped: [] });

// The block for agents that read one instruction file, from the rules of every part that
// `sourceOf` knows: in the order of the list, then those no longer listed.
export function blockText(ctx, { order, recorded, sourceOf }, targets) {
	const ids = [...new Set([...order, ...Object.keys(recorded)])];
	const rules = targets.flatMap((target) =>
		ids.flatMap((id) => {
			const source = sourceOf(id);
			return source?.targets.includes(target) ? source.rules : [];
		}),
	);
	const localFile = localPreferencesPath(ctx.home);
	try {
		return renderBody(
			loadLayers({
				repoRoot: ctx.repoRoot,
				localFile,
				partRules: [...new Set(rules)],
			}),
		);
	} catch (error) {
		if (!existsSync(localFile)) throw error;
		// The parser's message can quote what the file holds.
		const why =
			error.name === "SyntaxError" ? "is not valid JSON" : error.message;
		throw new PlanError(`${ctx.tilde(localFile)}: ${why}`);
	}
}

function proposeBlock(world, out, part, targets) {
	const { ctx, store, parts, chosen, isOut } = world;
	const recorded = store.data.parts;
	const rules = {
		order: parts.map(({ id }) => id),
		recorded,
		sourceOf: (id) =>
			(!isOut(id) && chosen.find((p) => p.id === id)) || recorded[id],
	};
	// Instruction files that are one file, by a link, take one block.
	const places = new Map();
	for (const target of targets) {
		const file = ctx.expand(targetOf(target).instructions);
		const key = guardPath(ctx, file);
		if (!places.has(key)) places.set(key, []);
		places.get(key).push({ target, file });
	}
	for (const [first, ...others] of places.values()) {
		const body = blockText(
			ctx,
			rules,
			[first, ...others].map((p) => p.target),
		);
		const location = homeRelative(ctx, first.file);
		const before = out.changes.length + out.questions.length;
		proposeItem(world, out, {
			part,
			kind: "block",
			target: first.target,
			location,
			value: sha(body),
			at: { file: first.file, body },
		});
		if (before === out.changes.length + out.questions.length) continue;
		const change =
			out.changes.at(-1)?.item.location === location
				? out.changes.at(-1)
				: out.questions.at(-1).change;
		change.also = others.map(({ target, file }) => ({
			...change.item,
			target,
			location: homeRelative(ctx, file),
		}));
	}
}

// An older renderer wrote to this file, which Codex does not read.
function legacyNote(ctx) {
	const file = ctx.expand("~/.codex/instructions.md");
	try {
		if (!readBlock(readManaged(ctx, file) ?? "")) return [];
	} catch {
		return [];
	}
	return [
		`${ctx.tilde(file)} still holds an old rules block, which creedify leaves alone; delete it by hand.`,
	];
}

function proposeLink(world) {
	const { ctx } = world;
	const path = join(ownFolder(ctx), "repo");
	const link = resolve(ctx.repoRoot);
	const change = {
		op: "link",
		part: "creedify",
		target: null,
		where: ctx.tilde(path),
		shownLink: ctx.tilde(link),
		at: { path, link },
	};
	change.seen = readState(ctx, change);
	const { seen } = change;
	if (seen.link !== undefined) {
		const leadsTo = resolve(dirname(path), seen.link);
		if (realPath(leadsTo) === realPath(link)) return emptyOut();
	} else if (seen.present) {
		const why = "something that is not a link is there, so it is left alone";
		return {
			...emptyOut(),
			skipped: [{ part: change.part, what: change.where, why }],
		};
	}
	return { ...emptyOut(), changes: [change] };
}

// The required ones first, otherwise in the order of the list.
function applyOrder(parts) {
	const ordered = [];
	const visit = (part) => {
		if (!part || ordered.includes(part)) return;
		for (const id of part.requires) visit(parts.find((p) => p.id === id));
		ordered.push(part);
	};
	parts.forEach(visit);
	return ordered;
}

function partRecord(store, part, targets) {
	const earlier = store.data.parts[part.id]?.targets ?? [];
	const all = new Set([...earlier, ...targets]);
	return {
		label: part.label,
		source: part.dir,
		targets: TARGETS.map((t) => t.id).filter((id) => all.has(id)),
		requires: part.requires,
		uninstall: part.cli?.uninstall ?? null,
		rules: part.rules,
	};
}

export function makePlan({ ctx, store, parts, selection, corpus }) {
	const chosen = applyOrder(
		parts.filter((part) => selection.install.includes(part.id)),
	);
	const failed = new Map();
	const world = { ctx, store, parts, corpus, chosen };
	const targetsOf = (part) =>
		selection.targets.filter((id) => part.targets.includes(id));
	const planned = new Map(chosen.map((part) => [part.id, emptyOut()]));
	const skippedParts = new Map();
	const isOut = (id) => failed.has(id) || skippedParts.has(id);
	world.isOut = isOut;

	const fail = (part, reason) => {
		failed.set(part.id, reason);
		planned.set(part.id, emptyOut());
	};
	// A part with nothing left of it must not leave its dependants to run without it.
	const dropDependants = () => {
		for (const part of chosen) {
			const missing = part.requires.find(isOut);
			if (!missing || isOut(part.id)) continue;
			const how = failed.has(missing) ? "which failed" : "which is skipped";
			skippedParts.set(part.id, `requires ${missing}, ${how}`);
			planned.set(part.id, emptyOut());
		}
	};

	for (const part of chosen) {
		if (targetsOf(part).length) continue;
		const names = part.targets.map((id) => targetOf(id).label).join(", ");
		skippedParts.set(part.id, `it works only with ${names}`);
	}
	const usable = chosen.filter((part) => !isOut(part.id));
	const skills = skillSources(world, usable, selection.targets);
	for (const part of usable) {
		if (skills.failures.has(part.id)) {
			fail(part, skills.failures.get(part.id));
			continue;
		}
		const out = planned.get(part.id);
		try {
			for (const [key, source] of skills.places) {
				if (source.part === part) proposeSkill(world, out, key, source);
			}
			proposeSettings(world, out, part, targetsOf(part));
		} catch (error) {
			fail(part, reasonOf(error));
		}
	}
	dropDependants();

	const notes = [];
	const renderers = parts.filter(
		(part) =>
			part.rendersRules &&
			(planned.has(part.id) ||
				store.data.items.some(
					(item) => item.kind === "block" && item.part === part.id,
				)),
	);
	for (const part of renderers) {
		if (isOut(part.id)) continue;
		if (!planned.has(part.id)) planned.set(part.id, emptyOut());
		const installed = store.data.parts[part.id]?.targets ?? [];
		const targets = targetsOf(part).filter(
			(id) => chosen.includes(part) || installed.includes(id),
		);
		try {
			proposeBlock(world, planned.get(part.id), part, targets);
			if (targets.includes("codex")) notes.push(...legacyNote(ctx));
		} catch (error) {
			fail(part, reasonOf(error));
		}
	}
	dropDependants();

	const all = emptyOut();
	const renderer = parts.find((part) => part.rendersRules);
	if (renderer && !renderers.length) {
		for (const part of chosen) {
			if (!part.rules.length || isOut(part.id)) continue;
			all.skipped.push({
				part: part.id,
				what: `the rules of ${part.label}`,
				why: `they go into the block of "${renderer.label}", which is not installed`,
			});
		}
	}
	for (const [id, why] of skippedParts) {
		all.skipped.push({ part: id, what: "", why });
	}
	for (const out of planned.values()) {
		all.changes.push(...out.changes);
		all.questions.push(...out.questions);
		all.skipped.push(...out.skipped);
	}
	if (all.changes.length || all.questions.length || store.data.items.length) {
		const link = proposeLink(world);
		all.changes.unshift(...link.changes);
		all.skipped.push(...link.skipped);
	}

	const listed = [...planned.keys()]
		.filter((id) => !isOut(id))
		.map((id) => parts.find((part) => part.id === id));
	return {
		...all,
		notes,
		failed: [...failed].map(([part, reason]) => ({ part, reason })),
		remember: [],
		knownParts: parts.map((part) => part.id),
		parts: applyOrder(listed).map((part) => ({
			id: part.id,
			label: part.label,
			requires: part.requires,
			notes: part.notes.filter(
				(note) => !note.target || selection.targets.includes(note.target),
			),
			// A part that is only here for the block keeps the record it has.
			record: chosen.includes(part)
				? partRecord(store, part, targetsOf(part))
				: store.data.parts[part.id],
		})),
	};
}

const YES = ["ours", "replace"];

// The plan with every question answered. Without an answer the user's things stay.
export function settle(plan, answers) {
	const changes = [...plan.changes];
	const skipped = [...plan.skipped];
	const remember = [];
	for (const asked of plan.questions) {
		if (YES.includes(answers.get(asked))) {
			changes.push(asked.change);
			continue;
		}
		const { part, change, why, kept, known } = asked;
		skipped.push({ part, what: whatOf(change), why });
		if (kept && !known) remember.push(kept);
	}
	const changing = new Set(changes.map((change) => change.part));
	return {
		...plan,
		changes,
		questions: [],
		skipped,
		remember,
		notes: [
			...plan.parts
				.filter((part) => changing.has(part.id))
				.flatMap((part) => part.notes.map((note) => note.text)),
			...plan.notes,
		],
	};
}
