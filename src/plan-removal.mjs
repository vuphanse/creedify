// Works out how to undo what the record lists. Reads the record and the machine; writes nothing.
import { lstatSync, readlinkSync } from "node:fs";
import { basename, isAbsolute, join, normalize } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { cachedCorpus } from "./corpus.mjs";
import { guardPath, homeRelative, ownFolder } from "./files.mjs";
import { cameBack, hasCopy, sameEntry, tablesBeside } from "./mcp.mjs";
import { hasRules, rulesFor } from "./part-rules.mjs";
import { hasFromCorpus, hasOnRecord, namesOnRecord } from "./part-skills.mjs";
import { blockText, orderOn, recordsWithout } from "./plan-block.mjs";
import {
	ABSENT,
	decide,
	fileOf,
	holder,
	isAnnotated,
	isAnswerTo,
	isOwn,
	itemOfFolder,
	placeOf,
	PlanError,
	readState,
	reasonOf,
	sameItem,
	sha,
	skip,
} from "./plan-item.mjs";
import { agentsAt, realPlace, recordedSkills } from "./plan-skills.mjs";
import { installedAgents, recordedIds, withBlockAgents } from "./record.mjs";
import {
	alreadyBack,
	backupGone,
	broughtBack,
	declinedReason,
	editedBlockReason,
	leftReason,
	mayBeBroughtBack,
	namesCopy,
	staysNote,
	strayReason,
	unknownStays,
	whatOf,
	willBeSaved,
} from "./report.mjs";
import {
	hasMoved,
	heldBack,
	heldEntry,
	isBlock,
	isHeld,
	unknownFiles,
} from "./shared-file.mjs";
import { copyLeft, strayed } from "./skill-folders.mjs";
import { readSkill, readSource } from "./skills.mjs";
import { TARGETS } from "./targets.mjs";

const targetOf = (id) => TARGETS.find((target) => target.id === id);
const fromHome = (path) => path.slice("~/".length);

// A path from home that stays in home, in the one spelling the record writes.
const inHome = (rel) =>
	typeof rel === "string" &&
	!["", ".", ".."].includes(rel) &&
	!isAbsolute(rel) &&
	!rel.startsWith("../") &&
	normalize(rel) === rel;

function isSkillPlace(location, target) {
	if (typeof location !== "string" || !target) return false;
	const name = basename(location);
	return (
		![".", ".."].includes(name) &&
		location === `${fromHome(target.skillsDir)}/${name}`
	);
}

function keptBackup({ backup }) {
	if (backup === undefined) return true;
	return inHome(backup) && backup.startsWith(".creedify/backups/");
}

function fileLocation(location) {
	const [file, ...rest] = JSON.parse(location);
	return inHome(file) && rest.length ? { file, rest } : null;
}

// How each kind of item is found again from its record, or null for a record that creedify
// could not have written.
const PLACES = {
	skill(ctx, { location, target, prior, guarded = [] }) {
		if (!isSkillPlace(location, targetOf(target)) || !keptBackup(prior)) {
			return null;
		}
		const place = join(ctx.home, location);
		return { where: ctx.tilde(place), at: { place, recorded: { guarded } } };
	},
	key(ctx, { location }) {
		const found = fileLocation(location);
		if (!found) return null;
		const file = join(ctx.home, found.file);
		return { where: ctx.tilde(file), at: { file, path: found.rest } };
	},
	list(ctx, { location }) {
		const found = fileLocation(location);
		if (!found || found.rest.length < 2) return null;
		const file = join(ctx.home, found.file);
		const at = {
			file,
			path: found.rest.slice(0, -1),
			entry: found.rest.at(-1),
		};
		return { where: ctx.tilde(file), at };
	},
	hook(ctx, { location, value }) {
		const [event, matcher, command] = JSON.parse(location);
		if (typeof event !== "string" || value?.command !== command) return null;
		const file = ctx.expand("~/.claude/settings.json");
		const hook = { event, matcher: matcher || undefined, hook: value };
		return { where: ctx.tilde(file), at: { file, hook } };
	},
	block(ctx, { location, target }) {
		const instructions = targetOf(target)?.instructions;
		if (!instructions || location !== fromHome(instructions)) return null;
		const at = {
			file: ctx.expand(instructions),
			real: placeOf(ctx, { location }),
		};
		return { where: instructions, at };
	},
	mcp(ctx, { location, target }) {
		const agent = targetOf(target);
		if (typeof location !== "string" || !agent) return null;
		return { where: agent.mcp.file, at: {} };
	},
};

// A change for one recorded item, without what is to be done about it.
export function changeFor(ctx, item) {
	const refuse = () => {
		const what = item
			? `${item.kind} ${JSON.stringify(item.location)}`
			: "something that is no item";
		throw new PlanError(
			`the record names ${what}, which is not something creedify could have written; nothing there was touched. Correct ~/.creedify/state.json by hand`,
		);
	};
	if (!item || !Object.hasOwn(PLACES, item.kind)) refuse();
	if (typeof item.prior?.present !== "boolean") refuse();
	let found = null;
	try {
		found = PLACES[item.kind](ctx, item);
	} catch (error) {
		if (error.name !== "SyntaxError" && error.name !== "TypeError") throw error;
	}
	if (!found) refuse();
	const { part, target } = item;
	return { removal: true, part, target, item, ...found };
}

// Whether the machine holds `other`, a state in the form of a record's `prior`.
export function isAt(ctx, { item, at, seen }, other) {
	if (!other.present) return !seen.present;
	if (!seen.present) return false;
	if (item.kind === "list") return true;
	if (item.kind === "mcp") return sameEntry(seen.value, other.value);
	if (item.kind !== "skill") return isDeepStrictEqual(seen.value, other.value);
	if (other.link !== undefined) return seen.link === other.link;
	if (seen.link !== undefined) return false;
	if (!other.backup) return seen.value === other.value;
	const kept = join(ctx.home, other.backup);
	return readSkill(ctx, kept, { recorded: at.recorded }).hash === seen.value;
}

// A skill folder that was there before and was never replaced, so that nothing holds a copy.
const isUncopied = ({ kind }, prior) =>
	kind === "skill" &&
	prior.present &&
	!prior.backup &&
	prior.link === undefined;

// What a removal of Claude Code's entry that stopped half way left to be done, if that is it.
function halfRestored(change) {
	const { item, seen } = change;
	const { prior, missing, status } = item;
	if (item.kind !== "mcp" || item.target !== "claude" || !prior.present) {
		return null;
	}
	if (missing && cameBack(seen, prior)) return "back";
	return status === "removing" && !missing && cameBack(seen, prior)
		? "undo"
		: null;
}

// "undo": the machine holds what creedify recorded. "same": it already holds what was there
// before. "changed", "extended" and "deleted": the user did something since.
function classify(ctx, change) {
	const { item, seen } = change;
	const { prior, status } = item;
	if (isAt(ctx, change, prior)) return "same";
	const half = halfRestored(change);
	if (half) return half;
	// A run that stopped half way can have taken the old thing away without putting the new one
	// there, which is not the user's doing. After `missing` was reported, the entry was back.
	const lost =
		status !== "done" && !seen.present && prior.present && !item.missing;
	if (lost && !isUncopied(item, prior)) return "undo";
	const ours =
		seen.present &&
		isOwn(item, holder(ctx, change)) &&
		!isAnnotated(change, prior);
	if (ours && isUncopied(item, prior)) return "same";
	// Tables that stand beside an entry from before creedify can stay when that one comes back.
	if (ours && change.beside?.length && !prior.present) return "extended";
	if (ours) return "undo";
	return seen.present ? "changed" : "deleted";
}

const commandsFor = ({ item, seen }) => {
	if (item.kind !== "mcp" || item.target !== "claude") return undefined;
	const command = (action, ...more) => [
		"claude",
		"mcp",
		action,
		"-s",
		"user",
		item.location,
		...more,
	];
	return [
		...(seen.present ? [command("remove")] : []),
		...(item.prior.present ? [command("add-json", "-")] : []),
	];
};

// What is to be done to take a skill's folder back to `prior`.
function skillRestore(ctx, { item }) {
	const { prior } = item;
	if (!prior.backup) return { restore: prior };
	const kept = join(ctx.home, prior.backup);
	if (lstatSync(kept, { throwIfNoEntry: false })?.isDirectory()) {
		return { restore: prior };
	}
	return { restore: ABSENT, note: backupGone(ctx.tilde(kept)) };
}

// Puts one item into the plan.
function planItem(ctx, out, change) {
	change.seen = readState(ctx, change);
	if (change.item.kind === "mcp") {
		const { target, location } = change.item;
		change.beside = tablesBeside(ctx, target, location);
	}
	const state = classify(ctx, change);
	if (state === "undo") {
		const extra =
			change.item.kind === "skill"
				? skillRestore(ctx, change)
				: { commands: commandsFor(change) };
		out.changes.push({ ...change, ...extra, op: "remove" });
		return;
	}
	if (state === "same" || state === "back") {
		const note =
			state === "back" ? alreadyBack(change.item) : staysNote(change.item);
		out.changes.push({ ...change, op: "forget", note });
		return;
	}
	const { kind, target, location, prior } = change.item;
	// A copy that is named must be there.
	const uncopied =
		namesCopy(change.item) && !hasCopy(ctx, target, location, prior);
	const why = leftReason({ ...change, uncopied }, state);
	const entry = { part: change.part, what: whatOf(change), why };
	const claude = kind === "mcp" && target === "claude" && prior.present;
	if (!claude && !uncopied) {
		out.skipped.push(entry);
		out.changes.push(quietly(change));
		return;
	}
	// `save` is the line about the item, which is completed once it is known where that went.
	const save = { ...entry, why: `${why}; ${willBeSaved}` };
	out.skipped.push(save);
	out.changes.push({ ...quietly(change), save, why });
}

// Runs `work` for one item, so that what is wrong with it leaves the others to be removed.
function guarded(out, item, work) {
	try {
		work();
	} catch (error) {
		const part = item?.part ?? "creedify";
		const what = item?.location === undefined ? "" : String(item.location);
		out.failed.push({ part, reason: `${what}: ${reasonOf(error)}` });
	}
}

const quietly = (change) => ({ ...change, op: "forget", quiet: true });

const alsoOf = (changes) => changes.slice(1).map(({ item }) => item);

// Skills that stand for one folder, by where that leads.
function skillsByPlace(ctx, out, changes) {
	const groups = new Map();
	for (const change of changes) {
		if (change.item.kind !== "skill") continue;
		guarded(out, change.item, () => {
			const place = realPlace(ctx, change.at.place);
			if (!groups.has(place)) groups.set(place, []);
			groups.get(place).push(change);
		});
	}
	return groups.values();
}

const goesFrom = (drop, id, target) =>
	id in drop && (drop[id]?.includes(target) ?? true);

// The last part in the list that is installed on an agent with this folder, stays there, and has this skill
// by its record, with the `places` of the skill for these agents. It is the one that is due, so without its
// copy no earlier part takes the skill over: it is `missing` then. `sources` says where copies are: `corpus`
// is the folder of the corpus, and `own` gives that of a skill which a part has itself.
export function recordedHeir(
	ctx,
	store,
	drop,
	sources,
	{ item, also = [] },
	eligible = () => true,
) {
	const { data } = store;
	const name = basename(item.location);
	const sharing = agentsAt(ctx, join(ctx.home, item.location));
	// A part whose own items go can only take the skill over for another agent.
	const lets = (id, target) =>
		[item, ...also].some((each) => each.part === id && each.target === target);
	const placesOf = (id) =>
		sharing.filter(
			({ target }) =>
				eligible(id, target) &&
				!lets(id, target) &&
				!goesFrom(drop, id, target) &&
				installedAgents(data, id).includes(target) &&
				hasOnRecord(data.parts[id], name, target),
		);
	const part = data.knownParts.findLast((id) => placesOf(id).length);
	if (!part) return null;
	const places = placesOf(part);
	const isCorpus = places.some(({ target }) =>
		hasFromCorpus(data.parts[part], name, target),
	);
	const source = isCorpus ? "corpus" : "part";
	let from;
	if (isCorpus) from = sources.corpus && join(sources.corpus, "skills", name);
	// In a folder that an agent has to itself, such a skill waits for a run of its part.
	else if (sharing.length > 1) from = sources.own?.(part, name);
	try {
		readSource(ctx, from);
	} catch {
		return { part, source, missing: true };
	}
	return { part, source, from, places };
}

// Gives a skill that another part also declares to that part, so that it is not deleted: the
// part's copy takes its place, and what was there before creedify stays on record. `others` are the items
// for the folder that do not go.
function handOver(ctx, out, change, next, others) {
	change.seen = readState(ctx, change);
	const state = classify(ctx, change);
	const { item } = change;
	// A folder that is as the user had it can be creedify's to hand on all the same: one that was only
	// ever recorded, or a copy with the same bytes.
	const adopted =
		state === "same" && change.seen.present && isOwn(item, holder(ctx, change));
	// The old copy goes before the new one comes, so a run that was cut off can have left none.
	const isCutOff = item.status === "pending" && !change.seen.present;
	if (state !== "undo" && !adopted && !isCutOff) return false;

	const holding = [item, ...change.also, ...others];
	out.changes.push(handTo(ctx, next, change, holding));
	return true;
}

// The change that gives a skill to the part of `next`. `holding` is what is on record for the folder until
// the new copy is there.
function handTo(ctx, next, { item, at }, holding) {
	const { hash, guarded } = readSource(ctx, next.from);
	const items = next.places.map(({ target, place }) => ({
		kind: "skill",
		target,
		location: homeRelative(ctx, place),
		part: next.part,
		source: next.source,
		value: hash,
		guarded,
	}));
	const [{ target, place }] = next.places;
	const handed = {
		removal: true,
		op: "hand",
		part: next.part,
		target,
		item: items[0],
		also: items.slice(1),
		holding,
		leaving: holding.filter(
			(old) => !items.some((each) => sameItem(each, old)),
		),
		isMove: item.part === next.part,
		where: ctx.tilde(place),
		at: { ...at, place, from: next.from },
	};
	handed.seen = readState(ctx, handed);
	return handed;
}

// Whether an extra part goes from a folder while a part stays there that can have the same skill. An older
// record names only skills of the corpus, and only an extra part comes after others that have their own.
function mayComeBack(ctx, { data }, drop, { item }) {
	if (!data.parts[item.part]?.extra) return false;
	return agentsAt(ctx, join(ctx.home, item.location)).some(({ target }) =>
		Object.keys(data.parts).some(
			(id) =>
				id !== item.part &&
				data.parts[id]?.ownSkills === undefined &&
				!goesFrom(drop, id, target) &&
				installedAgents(data, id).includes(target),
		),
	);
}

// Two agents' skills folders can be one. It is left to the agent that still has it, and put
// back a single time when the last one goes.
function planSkills(ctx, out, store, changes, { drop, goes, heir }) {
	const { knownParts } = store.data;
	const isLater = (id, other) =>
		knownParts.indexOf(id) > knownParts.indexOf(other);
	for (const group of skillsByPlace(ctx, out, changes)) {
		const speaker = itemOfFolder(
			ctx,
			group.map(({ item }) => item),
		);
		const isSpeaker = ({ item }) => item === speaker;
		const going = group
			.filter(({ item }) => goes(item))
			.sort((a, b) => isSpeaker(b) - isSpeaker(a));
		if (!going.length) continue;
		const others = group.filter(({ item }) => !goes(item)).map((c) => c.item);
		const leave = () =>
			out.changes.push(
				...going.map((change) => ({
					...quietly(change),
					heirs: isSpeaker(change) ? others : [],
				})),
			);
		const [first] = going;
		if (others.some(({ part }) => part === first.item.part)) {
			leave();
			continue;
		}
		guarded(out, first.item, () => {
			const change = { ...first, also: alsoOf(going) };
			const next = heir(change);
			// Items of two parts for one folder are what a run leaves that was cut off while the skill went from
			// one to the other.
			const isNext =
				next &&
				!next.missing &&
				!others.some(({ part }) => isLater(part, next.part));
			if (isNext && handOver(ctx, out, change, next, others)) return;
			if (others.length) {
				leave();
				return;
			}
			planItem(ctx, out, change);
			const planned = out.changes.at(-1);
			if (planned?.op !== "remove") return;
			const { present } = planned.restore;
			const isDeleted = !next && !present;
			const hints = [
				planned.note,
				next?.missing &&
					broughtBack(next, store.data.parts[next.part], present),
				isDeleted && mayComeBack(ctx, store, drop, change) && mayBeBroughtBack,
			];
			planned.note = hints.filter(Boolean).join("; ");
		});
	}
}

// Whether what is there holds the same bytes as a source. What cannot be read as a skill does not.
function isCopyOf(ctx, place, from) {
	try {
		return readSkill(ctx, place, { from }).hash === readSource(ctx, from).hash;
	} catch {
		return false;
	}
}

// A skill can be missing while a part is due to supply it that could not when the one before it went. Once
// that part goes too, the copy comes of the one that is due then.
function planSuccessors(ctx, out, store, { drop, goes, successor }) {
	const { data } = store;
	const isLater = (id, other) =>
		data.knownParts.indexOf(id) > data.knownParts.indexOf(other);
	const planned = new Set();
	const succeed = (id, target, location) => {
		const place = join(ctx.home, location);
		const key = realPlace(ctx, place);
		if (planned.has(key)) return;
		const change = { item: { part: id, target, location }, at: { place } };
		const next = successor(change);
		if (!next || next.missing || isLater(next.part, id)) return;
		const holding = recordedSkills({ ctx, store }, key);
		// A run that was cut off here can have left the item, with or without the copy.
		const isCutOff = holding.every(
			(item) =>
				!goes(item) && item.part === next.part && item.status === "pending",
		);
		if (!isCutOff) return;
		planned.add(key);
		const recorded = holding.length ? itemOfFolder(ctx, holding) : undefined;
		const isThere = lstatSync(place, { throwIfNoEntry: false }) !== undefined;
		if (isThere && !recorded) {
			if (isCopyOf(ctx, place, next.from)) return;
			const left = {
				part: next.part,
				item: { kind: "skill" },
				where: ctx.tilde(next.places[0].place),
			};
			skip(out, left, declinedReason({ change: left }));
			return;
		}
		change.at.recorded = recorded && { guarded: recorded.guarded };
		const handed = handTo(ctx, next, change, holding);
		// The user can have put something there since the cut, which only a question may replace.
		if (decide(handed, recorded, holder(ctx, handed)) === "differs") {
			skip(out, handed, declinedReason({ recorded: true, change: handed }));
			return;
		}
		out.changes.push(handed);
	};
	for (const id of Object.keys(drop)) {
		for (const target of installedAgents(data, id)) {
			if (!goesFrom(drop, id, target)) continue;
			for (const name of namesOnRecord(data.parts[id], target)) {
				const location = `${fromHome(targetOf(target).skillsDir)}/${name}`;
				guarded(out, { part: id, location }, () =>
					succeed(id, target, location),
				);
			}
		}
	}
}

// The skills of parts that go in folders that their agents do not read any more. creedify touches none of
// these, so that only the record forgets them.
function planStrayed(ctx, out, store, goes) {
	const going = strayed(store.data).filter(goes);
	for (const item of going) {
		const left = copyLeft(ctx, store, item);
		const copy = left && { ...left, where: ctx.tilde(left.place) };
		const why = strayReason(item, copy);
		const what = ctx.tilde(join(ctx.home, item.location));
		if (why) out.skipped.push({ part: item.part, what, why });
	}
	return going;
}

// Whether a part that goes had a say in the block of these agents.
const isTouched = (store, drop, agents) =>
	Object.entries(drop).some(([id, from]) =>
		installedAgents(store.data, id).some(
			(target) => agents.includes(target) && (from?.includes(target) ?? true),
		),
	);

// A block that stays loses the rules of the parts that go. `group` are the blocks on record for its
// file, those that go included. An unedited one is compared even when these parts have no rules on
// record, because it can hold one that an earlier run could not take out.
function planRender(ctx, out, store, { drop, group, staying }) {
	const all = group.map(({ target }) => target);
	const agents = staying.map(({ target }) => target);
	if (!isTouched(store, drop, all)) return;

	const before = withBlockAgents(store.data);
	const records = recordsWithout(before, drop);
	const lost = (ids) =>
		ids.flatMap((id) => {
			const stay = rulesFor(records[id], agents);
			return rulesFor(before[id], all).filter(
				(rule) => !stay.some((other) => isDeepStrictEqual(rule, other)),
			);
		});
	const needed = lost(Object.keys(drop)).length > 0;
	const change = {
		...staying[0],
		op: "render",
		also: alsoOf(staying),
		needed,
	};
	let value;
	try {
		change.seen = readState(ctx, change);
		if (!change.seen.present) return;
		const order = orderOn(store.data, agents);
		value = sha(blockText(ctx, { order, records }, agents));
	} catch (error) {
		if (!needed) return;
		throw error;
	}
	const { item, seen } = change;
	const isAnswered = store.data.kept.some((answer) =>
		staying.some((other) => isAnswerTo(ctx, answer, other.item)),
	);
	if (seen.value === value) {
		const isRecorded = [item, ...change.also].every(
			(each) => each.status === "done" && each.value === value,
		);
		// Also only to forget what the user answered about an edit that is no longer there.
		if (!isRecorded || isAnswered) {
			out.changes.push({ ...change, quiet: true });
		}
		return;
	}
	// A run that was cut off can have recorded the value and not have written it.
	if (value === item.value && item.status === "done") return;
	const next = { item: { ...item, value }, seen };
	if (decide(next, item, holder(ctx, change)) === "update") {
		out.changes.push(change);
		return;
	}
	const rules = lost(Object.keys(before));
	if (!rules.length) return;
	const why = editedBlockReason(rules);
	out.skipped.push({ part: change.part, what: whatOf(change), why });
}

// `renders` are the agents whose block the run writes itself. Those of `pairs` only leave the record.
function planBlocks(ctx, out, store, changes, { drop, goes, renders, pairs }) {
	const blocks = changes.filter(({ item }) => isBlock(item));
	const free = blocks.filter(({ item }) => !isHeld(pairs, item.target));
	const leaving = blocks.filter(
		(change) => !free.includes(change) && goes(change.item),
	);
	// Those that hold others back go last, or the others would be free after a run that was cut off.
	leaving.sort((a, b) => hasMoved(ctx, a.item) - hasMoved(ctx, b.item));
	out.changes.push(...leaving.map(quietly));
	for (const pair of pairs) {
		const isMeant =
			pair.items.some(goes) ||
			leaving.some(({ item }) => isHeld([pair], item.target));
		if (!isMeant && !isTouched(store, drop, pair.agents)) continue;
		out.skipped.push(heldEntry(ctx, pair, pair.items.every(goes)));
	}
	// By file, because the run can write it for an agent that has no block on record yet.
	const rendered = new Set(
		[...renders].map((id) =>
			guardPath(ctx, ctx.expand(targetOf(id).instructions)),
		),
	);
	for (const [place, group] of Map.groupBy(free, ({ at }) => at.real)) {
		const going = group.filter(({ item }) => goes(item));
		const staying = group.filter(({ item }) => !goes(item));
		const [first] = going.length ? going : staying;
		guarded(out, first.item, () => {
			const written = rendered.has(place);
			if (!staying.length && !written) {
				planItem(ctx, out, { ...first, also: alsoOf(going) });
				return;
			}
			if (written && !staying.length) {
				out.replaced.push(...going.map(({ item }) => item));
				return;
			}
			out.changes.push(...going.map(quietly));
			if (written) return;
			try {
				planRender(ctx, out, store, { drop, group, staying });
			} catch (error) {
				// Their rules are still in the block, and only their records can take them out.
				out.held.push(
					...Object.keys(drop).filter((id) => hasRules(store.data.parts[id])),
				);
				throw error;
			}
		});
	}
}

// Creedify's own link to the clone and its record, which go when everything does.
function planOwn(ctx, out, store) {
	const change = (op, name, more) => {
		const path = join(ownFolder(ctx), name);
		const where = ctx.tilde(path);
		return {
			removal: true,
			op,
			part: "creedify",
			target: null,
			where,
			...more,
		};
	};
	const path = join(ownFolder(ctx), "repo");
	const stat = lstatSync(path, { throwIfNoEntry: false });
	// A link that leads elsewhere now is not the one creedify made.
	if (stat?.isSymbolicLink() && readlinkSync(path) === store.data.link) {
		const seen = { present: true, link: store.data.link };
		out.changes.push(change("remove", "repo", { at: { path }, seen }));
	}
	out.changes.push(change("erase", "state.json", {}));
}

// What a report tells the user to run again, for the parts that were given by id.
export const removeCommand = (ids) =>
	["./install.sh remove", ...(ids ?? [])].join(" ");

// What an install run removes: the items of the unticked parts, on the agents that `--targets`
// names if it was given, and those on the unticked agents, of the parts that `--parts` names if
// it was given. `drop` says which agents each part goes from: null for all.
export function unticked(store, remove = {}) {
	const { parts = [], targets = [], only = {} } = remove;
	const inParts = (id) => !only.parts || only.parts.includes(id);
	const inTargets = (id) => !only.targets || only.targets.includes(id);
	const goes = (item) =>
		(parts.includes(item?.part) && inTargets(item.target)) ||
		(targets.includes(item?.target) && inParts(item.part));
	const drop = {};
	for (const id of recordedIds(store)) {
		if (parts.includes(id) && !only.targets) {
			drop[id] = null;
			continue;
		}
		const from = installedAgents(store.data, id).filter(
			(target) =>
				(parts.includes(id) && inTargets(target)) ||
				(targets.includes(target) && inParts(id)),
		);
		if (from.length) drop[id] = from;
	}
	return { goes, drop };
}

// The plan that undoes what the record lists: all of it for null, which takes creedify's own
// files too. `choose` names parts or agents, or both, which an item must then match; an install
// run gives `goes`, `drop`, `renders` and `command` instead.
export function planRemoval(ctx, store, choose) {
	const { parts: named = null, targets = null } = choose ?? {};
	const {
		goes = (item) =>
			(!named || named.includes(item?.part)) &&
			(!targets || targets.includes(item?.target)),
		drop = Object.fromEntries(
			(named ?? recordedIds(store)).map((id) => [id, targets]),
		),
		renders = new Set(),
		// Without the corpus of a run, only the cached one can give a skill to another part.
		heir = (change) =>
			recordedHeir(ctx, store, drop, { corpus: cachedCorpus(ctx) }, change),
		successor = heir,
		// Without names, `remove` would take everything, so targets alone point to the install.
		command = choose && !named ? "./install.sh" : removeCommand(named),
	} = choose ?? {};
	const out = { changes: [], skipped: [], failed: [], held: [], replaced: [] };

	// The `remove` command also looks again at the blocks that stayed when their part went. They come
	// last, so that a file is named for an agent that has its block on record.
	const left = choose?.goes ? [] : store.data.left;
	const again = left.filter((item) => goes(item) && !hasMoved(ctx, item));
	// Newest first, so that what one item made for another is undone after it.
	const located = [];
	for (const item of [...again, ...store.data.items].toReversed()) {
		const single = !["skill", "block"].includes(item?.kind);
		if (single && !goes(item)) continue;
		// The others are located only to see what they share with those that go.
		const heard = goes(item) ? out : { failed: [] };
		guarded(heard, item, () => located.push(changeFor(ctx, item)));
	}
	for (const change of located) {
		if (["skill", "block"].includes(change.item.kind)) continue;
		guarded(out, change.item, () => planItem(ctx, out, change));
	}
	planSkills(ctx, out, store, located, { drop, goes, heir });
	planSuccessors(ctx, out, store, { drop, goes, successor });
	const strays = planStrayed(ctx, out, store, goes);
	// Those that stayed in one of two files which are left alone stay for as long as that holds.
	const besides = ({ was, now }) =>
		again
			.filter((item) => [was, now].includes(fileOf(ctx, item)))
			.map(({ target }) => target);
	const pairs = heldBack(ctx, store, { left }).map((pair) => ({
		...pair,
		agents: [...pair.agents, ...besides(pair)],
	}));
	planBlocks(ctx, out, store, located, { drop, goes, renders, pairs });
	if (!choose) {
		// Once the record is gone, nothing can tell these from blocks that were there before creedify.
		for (const file of unknownFiles(ctx, store, pairs)) {
			out.skipped.push({ what: `rules block in ~/${file}`, why: unknownStays });
		}
		planOwn(ctx, out, store);
	}

	const parts = Object.keys(drop);
	// Block renders are of parts that stay, so their part is labelled too.
	const groups = [...new Set([...parts, ...out.changes.map((c) => c.part)])]
		.filter((id) => id !== "creedify")
		.map((id) => ({ id, label: store.data.parts[id]?.label ?? id }));
	const { held, replaced, ...found } = out;
	return {
		...found,
		questions: [],
		notes: [],
		remember: [],
		knownParts: store.data.knownParts,
		parts: [],
		removal: { drop, parts, groups, held, replaced, strays, command },
	};
}
