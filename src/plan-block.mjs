// The rules block: what it holds and which instruction files take it. Writes nothing.
import { existsSync } from "node:fs";
import {
	FileError,
	guardPath,
	homeRelative,
	isSameFile,
	ProtectedFileError,
	readManaged,
} from "./files.mjs";
import { rulesFor, shareRules, withEarlierRules } from "./part-rules.mjs";
import {
	findItem,
	isAnswerAt,
	isOwn,
	keptAnswer,
	PlanError,
	proposeItem,
	readState,
	sha,
} from "./plan-item.mjs";
import { readBlock } from "./preferences/block.mjs";
import {
	loadLayers,
	localPreferencesPath,
	renderBody,
} from "./preferences/layers.mjs";
import {
	isFromBefore,
	isOwnText,
	isRefused,
	leftAt,
	recordedAt,
} from "./shared-file.mjs";
import { TARGETS } from "./targets.mjs";

// The records as they are once each part of `drop` is gone from the agents it gives, or from all
// for null.
export function recordsWithout(records, drop) {
	const left = { ...records };
	for (const [id, targets] of Object.entries(drop)) {
		if (!left[id]) continue;
		const kept = targets
			? left[id].targets.filter((target) => !targets.includes(target))
			: [];
		const { earlierRules } = left[id];
		left[id] = withEarlierRules({ ...left[id], targets: kept }, earlierRules);
	}
	return left;
}

// The order in which a run with these parts writes the rules of a block, given the one from before
// it. A part that is not loaded keeps its place, and a new one goes behind the one it follows in the
// list.
export function ruleOrder(parts, earlier) {
	const loaded = parts.map(({ id }) => id);
	const known = loaded.filter((id) => earlier.includes(id));
	return withMissing(
		earlier.map((id) => (loaded.includes(id) ? known.shift() : id)),
		loaded,
	);
}

function withMissing(order, ids) {
	const all = [...order];
	for (const [i, id] of ids.entries()) {
		if (all.includes(id)) continue;
		all.splice(all.indexOf(ids[i - 1]) + 1, 0, id);
	}
	return all;
}

// The order that the last run for each of these agents gave the parts. Where they have different ones,
// that of the first group goes first, and the others say where the parts go that only they know or
// have. A record from before each agent had its own holds one for all.
export function orderOn({ ruleOrders, knownParts, parts }, ...groups) {
	const agents = groups.flatMap((group) =>
		TARGETS.map(({ id }) => id).filter(
			(id) => group.includes(id) && ruleOrders[id],
		),
	);
	if (!agents.length) return knownParts;
	const [first, ...others] = [...new Set(agents)];
	const placed = [first];
	const isOn = (ids, part) =>
		ids.some((id) => parts[part]?.targets.includes(id));
	return others.reduce((order, id) => {
		// Agents without a part can have it in their order since they shared a block with one that has it.
		const settled = order.filter(
			(part) => isOn(placed, part) || !isOn([id], part),
		);
		placed.push(id);
		return withMissing(settled, ruleOrders[id]);
	}, ruleOrders[first]);
}

// The parts that give one of these agents rules: in the order of the list, then those no longer
// listed.
export const withRules = ({ order, records }, targets) =>
	[...new Set([...order, ...Object.keys(records)])].filter(
		(id) => rulesFor(records[id], targets).length,
	);

// The block for agents that read one instruction file, from the rules of the parts whose records
// name one of them.
export function blockText(ctx, { order, records, localFile: given }, targets) {
	const partRules = withRules({ order, records }, targets).flatMap((id) =>
		rulesFor(records[id], targets),
	);
	const localFile = localPreferencesPath(ctx.home, given);
	try {
		return renderBody(
			// The local file's choice of profile is for the standalone render script only.
			loadLayers(ctx, { localFile, profile: "personal", partRules }),
		);
	} catch (error) {
		const saysWhich =
			error instanceof FileError || error instanceof ProtectedFileError;
		if (saysWhich || !existsSync(localFile)) throw error;
		throw new PlanError(`${ctx.tilde(localFile)}: ${error.message}`);
	}
}

const instructionsOf = (ctx, target) =>
	ctx.expand(TARGETS.find((t) => t.id === target).instructions);

// Proposes the block of the file at `place`, which all of `agents` read. `known` are the blocks on
// record for it, those that this run takes off the record included, and those that were left there.
function proposeShared(world, out, { part, place, agents, body, known }) {
	const { ctx, store } = world;
	const value = sha(body);
	const itemOf = (target) => ({
		kind: "block",
		target,
		location: homeRelative(ctx, instructionsOf(ctx, target)),
	});
	const file = instructionsOf(ctx, agents[0]);
	const seen = readState(ctx, { item: { kind: "block" }, at: { file } });
	const isUnknown = seen.present && !known.length;
	let lead = agents[0];
	let recorded;
	let answer;
	if (seen.present && seen.value === value) {
		// One whose record lacks this value, so that it is brought up to date with the others.
		const isCurrent = (target) => {
			const found = findItem(store, itemOf(target));
			return found?.status === "done" && found.value === value;
		};
		lead = agents.find((target) => !isCurrent(target)) ?? lead;
		// No edit is there any more for any of them to have kept.
		for (const kept of store.data.kept) {
			if (isAnswerAt(ctx, kept, place)) world.stale.add(kept);
		}
	} else if (seen.present) {
		// What creedify wrote for one agent is not the user's edit for another.
		const isOurs = (item) => isOwn(item, (own) => own === seen.value);
		recorded = known.find(isOurs) ?? known[0];
		const answerOf = (target) =>
			keptAnswer(ctx, store, { ...itemOf(target), value });
		const knownTargets = known.map(({ target }) => target);
		// Where an agent has this very block on record and no answer, nobody has refused to have it replaced:
		// an answer of another agent is about a file that this one had before.
		const isOpen = known.some((item) => isOurs(item) && !answerOf(item.target));
		answer = isOpen
			? null
			: [...agents, ...knownTargets].map(answerOf).find(Boolean);
	}

	// Any of the agents can be the last one left, so each keeps what is known of the file.
	const { separator } = known.find((item) => item.separator) ?? {};
	const made = known.some((item) => store.data.files[item.location]?.created);
	// What the agents without a record of the block get when it stays as it is.
	const takes = agents
		.filter((other) => recorded && !findItem(store, itemOf(other)))
		.map((other) => ({
			item: {
				...recorded,
				value: recorded.last ?? recorded.value,
				part: part.id,
				...itemOf(other),
			},
			made,
			answer,
		}));

	const before = out.changes.length;
	const asked = out.questions.length;
	const { target, location } = itemOf(lead);
	proposeItem(world, out, {
		part,
		kind: "block",
		target,
		location,
		value,
		at: { file: instructionsOf(ctx, target), body },
		recorded,
		answer,
		isFree:
			isUnknown &&
			!isRefused(ctx, store, place) &&
			(isOwnText(world.before, seen.value) ||
				isFromBefore(world.before, seen.value)),
	});
	let change = out.changes[before];
	const without = isUnknown ? agents : [];
	if (out.questions.length > asked) {
		const question = out.questions.at(-1);
		Object.assign(question, { takes, without });
		({ change } = question);
	}
	if (!change) {
		out.takes.push(...takes);
		out.without.push(...without);
		return;
	}
	if (seen.present && separator) change.item.separator = separator;
	change.made = made;
	change.also = agents
		.filter((other) => other !== target)
		.map((other) => ({ ...change.item, ...itemOf(other) }));
}

// `inRun` are the parts of this run, whose `records` are brought up to date for the agents that
// read a block along with one of `targets`. Gives the order of the rules for each agent.
export function proposeBlock(world, out, part, targets, { records, inRun }) {
	const { ctx, parts, store, before } = world;
	const orders = {};
	// Instruction files that are one file, by a link, take one block.
	const places = new Map();
	for (const target of targets) {
		const place = guardPath(ctx, instructionsOf(ctx, target));
		if (!places.has(place)) places.set(place, []);
		places.get(place).push(target);
	}
	for (const [place, reading] of places) {
		// Agents that are not in this run read the file all the same.
		const others = recordedAt(ctx, store, place)
			.filter((item) => item.part === part.id)
			.map(({ target }) => target);
		for (const id of inRun) {
			records[id] = shareRules(records[id], reading, others);
		}
		const agents = [...new Set([...reading, ...others])];
		const recorded = recordedAt(ctx, before, place);
		const known = [...recorded, ...leftAt(ctx, before, place)];
		const had = recorded.map(({ target }) => target);
		const order = ruleOrder(parts, orderOn(store.data, had, agents));
		for (const target of agents) orders[target] = order;
		const body = blockText(
			ctx,
			{ order, records, localFile: world.localFile },
			agents,
		);
		proposeShared(world, out, { part, place, agents, body, known });
	}
	return orders;
}

// An older renderer wrote to this file, which Codex does not read.
export function legacyNote(ctx) {
	const file = ctx.expand("~/.codex/instructions.md");
	try {
		// Through a link it can be a file that an agent does read, and whose block is the live one.
		const live = TARGETS.some(({ instructions }) =>
			isSameFile(file, ctx.expand(instructions)),
		);
		if (live || !readBlock(readManaged(ctx, file) ?? "")) return [];
	} catch {
		return [];
	}
	return [
		`${ctx.tilde(file)} still holds an old rules block, which creedify leaves alone; delete it by hand.`,
	];
}
