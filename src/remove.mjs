// Works out how to undo what the record lists, and runs the `remove` command. The planning reads
// the record and the machine, and writes nothing.
import { lstatSync, readlinkSync } from "node:fs";
import { basename, isAbsolute, join, normalize } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { applyPlan } from "./apply.mjs";
import { guardPath, ownFolder } from "./files.mjs";
import { confirmed, runCommand, SelectionError } from "./install.mjs";
import { cameBack, sameEntry } from "./mcp.mjs";
import { blockText, recordsWithout, rulesOf } from "./plan-block.mjs";
import {
	ABSENT,
	holder,
	PlanError,
	readState,
	reasonOf,
	sha,
} from "./plan-item.mjs";
import { realPlace } from "./plan-skills.mjs";
import { openRecord, reopenRecord, withLock } from "./record.mjs";
import {
	alreadyBack,
	backupGone,
	editedBlockReason,
	leftReason,
	previewText,
	removalReport,
	reportText,
	staysNote,
	whatOf,
	willBeSaved,
} from "./report.mjs";
import { readSkill } from "./skills.mjs";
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
		return { where: instructions, at: { file: ctx.expand(instructions) } };
	},
	mcp(ctx, { location, target }) {
		if (typeof location !== "string" || !targetOf(target)) return null;
		const where = {
			claude: "~/.claude.json",
			codex: "~/.codex/config.toml",
			antigravity: "~/.gemini/config/mcp_config.json",
		}[target];
		return { where, at: {} };
	},
};

// A change for one recorded item, without what is to be done about it.
function changeFor(ctx, item) {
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
function isAt(ctx, { item, at, seen }, other) {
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
// before. "changed" and "deleted": the user did something since.
function classify(ctx, change) {
	const { item, seen } = change;
	const { prior, before, status } = item;
	if (isAt(ctx, change, prior)) return "same";
	const half = halfRestored(change);
	if (half) return half;
	// A run that stopped half way can have taken the old thing away without putting the new one
	// there, which is not the user's doing. After `missing` was reported, the entry was back.
	const lost =
		status !== "done" && !seen.present && prior.present && !item.missing;
	if (lost && !isUncopied(item, prior)) return "undo";
	const ours =
		(seen.present && holder(ctx, change)(item.value)) ||
		(status !== "done" && before !== undefined && isAt(ctx, change, before));
	if (ours) return isUncopied(item, prior) ? "same" : "undo";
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
	const why = leftReason(change, state);
	const entry = { part: change.part, what: whatOf(change), why };
	const { kind, target, prior } = change.item;
	if (kind !== "mcp" || target !== "claude" || !prior.present) {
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

// Items that stand for one folder or one file, by where that leads.
function shared(ctx, out, changes, kind, keyOf) {
	const groups = new Map();
	for (const change of changes) {
		if (change.item.kind !== kind) continue;
		guarded(out, change.item, () => {
			const key = keyOf(change);
			if (!groups.has(key)) groups.set(key, []);
			groups.get(key).push(change);
		});
	}
	return [...groups.values()];
}

// Two agents' skills folders can be one. It is left to the agent that still has it, and put
// back a single time when the last one goes.
function planSkills(ctx, out, changes, chosen) {
	const keyOf = ({ at }) => realPlace(ctx, at.place);
	// A skill that another installed part also declares is freed here; that part's copy comes
	// with its next install.
	for (const group of shared(ctx, out, changes, "skill", keyOf)) {
		const going = group.filter(({ item }) => chosen(item));
		if (!going.length) continue;
		if (going.length < group.length) {
			out.changes.push(...going.map(quietly));
			continue;
		}
		const [first] = going;
		guarded(out, first.item, () =>
			planItem(ctx, out, { ...first, also: alsoOf(going) }),
		);
	}
}

// A block that stays loses the rules of the parts that go.
function planRender(ctx, out, store, { parts, targets }, staying) {
	const [first] = staying;
	const agents = staying.map(({ target }) => target);
	const readers = targets
		? [...agents, ...targets.filter((id) => !agents.includes(id))]
		: agents;
	const rules = rulesOf(store.data.parts, parts, readers);
	if (!rules.length) return;

	const change = { ...first, op: "render", also: alsoOf(staying) };
	change.seen = readState(ctx, change);
	if (!change.seen.present) return;
	const records = recordsWithout(store.data.parts, parts, targets);
	const order = store.data.knownParts;
	const value = sha(blockText(ctx, { order, records }, agents));
	const { item, seen } = change;
	if (value === item.value) return;
	if (seen.value === value) {
		out.changes.push({ ...change, quiet: true });
		return;
	}
	const cutOff =
		item.status !== "done" &&
		item.before !== undefined &&
		isAt(ctx, change, item.before);
	if (seen.value !== item.value && !cutOff) {
		const why = editedBlockReason(rules);
		out.skipped.push({ part: change.part, what: whatOf(change), why });
		return;
	}
	out.changes.push(change);
}

function planBlocks(ctx, out, store, changes, removal, chosen) {
	const keyOf = ({ at }) => guardPath(ctx, at.file);
	for (const group of shared(ctx, out, changes, "block", keyOf)) {
		const going = group.filter(({ item }) => chosen(item));
		const staying = group.filter(({ item }) => !chosen(item));
		const [first] = going.length ? going : staying;
		guarded(out, first.item, () => {
			if (!staying.length) {
				planItem(ctx, out, { ...first, also: alsoOf(going) });
				return;
			}
			out.changes.push(...going.map(quietly));
			try {
				planRender(ctx, out, store, removal, staying);
			} catch (error) {
				// Their rules are still in the block, and only their records can take them out.
				out.held.push(
					...removal.parts.filter((id) => store.data.parts[id]?.rules.length),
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

const recordedIds = ({ data }) => [
	...new Set([
		...Object.keys(data.parts),
		...data.items.flatMap((item) => (item?.part ? [item.part] : [])),
	]),
];

// What a report tells the user to run again, for the parts that were given by id.
const removeCommand = (ids) =>
	["./install.sh remove", ...(ids ?? [])].join(" ");

// The plan that undoes what the record lists: all of it for null, which takes creedify's own
// files too, otherwise the items that match both of what is given.
export function planRemoval(ctx, store, choose) {
	const { parts: named = null, targets = null } = choose ?? {};
	const parts = named ?? recordedIds(store);
	const chosen = (item) =>
		(!named || named.includes(item?.part)) &&
		(!targets || targets.includes(item?.target));
	const out = { changes: [], skipped: [], failed: [], held: [] };

	// Newest first, so that what one item made for another is undone after it.
	const located = [];
	for (const item of store.data.items.toReversed()) {
		const single = !["skill", "block"].includes(item?.kind);
		if (single && !chosen(item)) continue;
		// Unchosen ones are located only to see what they share with the chosen.
		const heard = chosen(item) ? out : { failed: [] };
		guarded(heard, item, () => located.push(changeFor(ctx, item)));
	}
	for (const change of located) {
		if (["skill", "block"].includes(change.item.kind)) continue;
		guarded(out, change.item, () => planItem(ctx, out, change));
	}
	planSkills(ctx, out, located, chosen);
	planBlocks(ctx, out, store, located, { parts, targets }, chosen);
	if (!choose) planOwn(ctx, out, store);

	// Block renders are of parts that stay, so their part is labelled too.
	const groups = [...new Set([...parts, ...out.changes.map((c) => c.part)])]
		.filter((id) => id !== "creedify")
		.map((id) => ({ id, label: store.data.parts[id]?.label ?? id }));
	const { held, ...found } = out;
	// Without names, `remove` would take everything, so targets alone point back to the install.
	const command = choose && !named ? "./install.sh" : removeCommand(named);
	return {
		...found,
		questions: [],
		notes: [],
		remember: [],
		knownParts: store.data.knownParts,
		parts: [],
		removal: { parts, targets, groups, held, command },
	};
}

const isInstalled = (store, id) =>
	store.data.parts[id]?.targets.length > 0 ||
	store.data.items.some((item) => item?.part === id);

// What `planRemoval` is to be given for the named parts, or undefined when none of them is
// installed.
function chooseNamed(ctx, store, named) {
	if (!named) return null;
	const recorded = recordedIds(store);
	const unknown = named.find(
		(id) => !recorded.includes(id) && !store.data.knownParts.includes(id),
	);
	if (unknown) {
		throw new SelectionError(
			`there is no part "${unknown}"; the installed parts are ${recorded.join(", ")}`,
		);
	}
	for (const id of named) {
		if (!recorded.includes(id)) ctx.out(`${id} is not installed.`);
	}
	const parts = named.filter((id) => recorded.includes(id));
	if (!parts.length) return undefined;

	const rest = recorded.filter((id) => !parts.includes(id));
	for (const id of parts) {
		const dependants = rest.filter(
			(other) =>
				store.data.parts[other]?.requires.includes(id) &&
				isInstalled(store, other),
		);
		if (dependants.length) {
			const all = [...parts, ...dependants].join(",");
			throw new SelectionError(
				`${id} is needed by ${dependants.join(", ")}; to remove them together, run ./install.sh remove ${all}`,
			);
		}
	}
	return rest.length ? { parts } : null;
}

const exitCode = ({ failed }) => (failed.length ? 1 : 0);

async function steps(command, ctx) {
	const store = openRecord(ctx);
	if (!store.exists) {
		ctx.out("Nothing is installed.");
		return 0;
	}
	const choose = chooseNamed(ctx, store, command.parts);
	if (choose === undefined) return 0;
	const plan = planRemoval(ctx, store, choose);
	// Ids that cover everything installed are still the ones to give again.
	plan.removal.command = removeCommand(command.parts);
	ctx.onPlan?.(plan);

	ctx.out(previewText(plan));
	const nothing = !plan.changes.length && !plan.removal.parts.length;
	if (nothing) {
		const left = reportText({ ...plan, done: [] });
		if (left) ctx.out(left);
	}
	if (nothing || command.dryRun) return exitCode(plan);
	if (!(await confirmed(command, ctx, "Apply these changes?"))) {
		return exitCode(plan);
	}

	const result = await withLock(ctx, () =>
		applyPlan(ctx, reopenRecord(ctx, store), plan),
	);
	ctx.out(removalReport(result));
	return exitCode(result);
}

export const remove = (command, ctx) =>
	runCommand(command, ctx, "remove", steps);
