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
	ABSENT,
	findItem,
	isAbout,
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
import { recordedAt } from "./shared-file.mjs";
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

// The order that a run with these parts puts on record, in which it writes the rules: parts that are
// not loaded come after those that are.
export const ruleOrder = (parts, { data }) => [
	...new Set([...parts.map(({ id }) => id), ...data.knownParts]),
];

// The block for agents that read one instruction file, from the rules of the parts whose records
// name one of them: in the order of the list, then those no longer listed.
export function blockText(ctx, { order, records, localFile: given }, targets) {
	const ids = [...new Set([...order, ...Object.keys(records)])];
	const partRules = ids.flatMap((id) => rulesFor(records[id], targets));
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

// Proposes the block of one file that all of `agents` read. `known` are the blocks on record for
// it, those that this run takes off the record included.
function proposeShared(world, out, { part, agents, body, known }) {
	const { ctx, store } = world;
	const value = sha(body);
	const itemOf = (target) => ({
		kind: "block",
		target,
		location: homeRelative(ctx, instructionsOf(ctx, target)),
	});
	const file = instructionsOf(ctx, agents[0]);
	const seen = readState(ctx, { item: { kind: "block" }, at: { file } });
	let lead = agents[0];
	let recorded;
	const answer = store.data.kept.findLast((kept) =>
		isAbout(ctx, kept, itemOf(lead)),
	);
	if (seen.present && seen.value === value) {
		// One whose record lacks this value, so that it is brought up to date with the others.
		const isCurrent = (target) => {
			const found = findItem(store, itemOf(target));
			return found?.status === "done" && found.value === value;
		};
		lead = agents.find((target) => !isCurrent(target)) ?? lead;
	} else if (seen.present && known.length) {
		// What creedify wrote for one agent is not the user's edit for another.
		recorded = known.find((item) => item.value === seen.value) ?? known[0];
	} else if (seen.present && answer) {
		// The user kept their edit, and the block went off the record when its part left the agent. It
		// comes back with the value that they declined, so that it still counts as edited.
		if (agents.includes(answer.target)) lead = answer.target;
		recorded = {
			...itemOf(lead),
			part: part.id,
			value: answer.declined,
			origin: "added",
			prior: ABSENT,
		};
	}

	// Any of the agents can be the last one left, so each keeps what is known of the file.
	const { separator } = known.find((item) => item.separator) ?? {};
	const made = known.some((item) => store.data.files[item.location]?.created);
	// What the agents without a record of the block get when the user keeps an edited one.
	const takes = agents
		.filter((other) => recorded && !findItem(store, itemOf(other)))
		.map((other) => ({
			item: { ...recorded, part: part.id, ...itemOf(other) },
			made,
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
	});
	let change = out.changes[before];
	if (out.questions.length > asked) {
		const question = out.questions.at(-1);
		question.takes = takes;
		({ change } = question);
	}
	if (!change) {
		out.takes.push(...takes);
		return;
	}
	if (seen.present && separator) change.item.separator = separator;
	change.made = made;
	change.also = agents
		.filter((other) => other !== target)
		.map((other) => ({ ...change.item, ...itemOf(other) }));
}

// `inRun` are the parts of this run, whose `records` are brought up to date for the agents that
// read a block along with one of `targets`.
export function proposeBlock(world, out, part, targets, { records, inRun }) {
	const { ctx, parts, store, before } = world;
	const order = ruleOrder(parts, store);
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
		const body = blockText(
			ctx,
			{ order, records, localFile: world.localFile },
			agents,
		);
		const known = recordedAt(ctx, before, place);
		proposeShared(world, out, { part, agents, body, known });
	}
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
