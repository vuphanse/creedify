// Works out what a run would change. Reads the machine and the record; writes nothing.
import { basename, dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { realPath } from "./context.mjs";
import { localPreferencesPath } from "./preferences/layers.mjs";
import { declaredItems, declares } from "./declared.mjs";
import { movedEntries } from "./moves.mjs";
import { ownFolder } from "./files.mjs";
import { localDocsNote } from "./older-setup.mjs";
import { keepRules } from "./part-rules.mjs";
import { corpusSkillsOf, ownSkillsOf, skillsInUse } from "./part-skills.mjs";
import {
	legacyNote,
	orderOn,
	proposeBlock,
	recordsWithout,
	ruleOrder,
	withRules,
} from "./plan-block.mjs";
import {
	emptyOut,
	heirOf,
	itemOfFolder,
	proposeItem,
	readState,
	reasonOf,
	sameItem,
	ABSENT,
} from "./plan-item.mjs";
import { planRemoval, recordedHeir, unticked } from "./plan-removal.mjs";
import { installedAgents, withBlockAgents } from "./record.mjs";
import {
	agentsAt,
	knownByRecord,
	proposeSkill,
	rank,
	realPlace,
	receivers,
	skillNames,
	skillSources,
} from "./plan-skills.mjs";
import { whatOf } from "./report.mjs";
import { TARGETS } from "./targets.mjs";

export { blockText } from "./plan-block.mjs";
export { editText, PlanError, readState, reasonOf, sha } from "./plan-item.mjs";
export { planBundle, realPlace } from "./plan-skills.mjs";

const targetOf = (id) => TARGETS.find((target) => target.id === id);

function proposeSettings(world, out, part, targets) {
	for (const item of declaredItems(world.ctx, part, targets)) {
		proposeItem(world, out, { part, ...item });
	}
}

// The remembered answers that nothing declares any more, of the parts that are loaded. One about an
// item that is on record, or was left, goes with that.
function staleAnswers(ctx, store, parts) {
	const items = [...store.data.items, ...store.data.left].filter(Boolean);
	// A block that was refused is still in its file, whichever parts its agent has.
	const isLasting = ({ kind, target }) =>
		kind === "block" && targetOf(target) !== undefined;
	return store.data.kept.filter(
		(entry) =>
			// An answer about taking over a file is about no item.
			entry.kind !== "import" &&
			!isLasting(entry) &&
			parts.some((part) => part.id === entry.part) &&
			!parts.some((part) => declares(ctx, part, entry)) &&
			!items.some((item) => sameItem(item, entry)),
	);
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
		const why =
			"something that is not a link is there, so it is left alone; the memorize command and the Antigravity session hook look there, and will not work";
		return {
			...emptyOut(),
			skipped: [{ part: change.part, what: change.where, why }],
		};
	}
	return { ...emptyOut(), changes: [change] };
}

// The required ones first, otherwise in the order of the list.
export function applyOrder(parts) {
	const ordered = [];
	const visit = (part) => {
		if (!part || ordered.includes(part)) return;
		for (const id of part.requires) visit(parts.find((p) => p.id === id));
		ordered.push(part);
	};
	parts.forEach(visit);
	return ordered;
}

// The record of a part once a run for the agents `covered` has done it. On an agent that the run
// leaves out it stays as it is, although its definition may not name that one any more or give
// other rules and skills.
function partRecord(store, part, covered, staged) {
	const earlier = store.data.parts[part.id];
	const isCovered = (id) => covered.includes(id);
	const targets = TARGETS.map((t) => t.id).filter((id) =>
		(isCovered(id) ? part.targets : (earlier?.targets ?? [])).includes(id),
	);
	const left = targets.filter((id) => !isCovered(id));
	const record = {
		label: part.label,
		source: part.dir,
		targets,
		requires: part.requires,
		uninstall: part.cli?.uninstall ?? null,
		rules: part.rules,
		// What a later run needs to know of a part whose definition it may not have.
		extra: part.source === "extra",
		corpusSkills: corpusSkillsOf(part, earlier?.corpusSkills, left),
	};
	const ownSkills = ownSkillsOf(part, staged, earlier?.ownSkills, left);
	if (ownSkills) record.ownSkills = ownSkills;
	return keepRules(record, earlier, left);
}

const sorted = (list = []) => [...list].sort();

// What later runs read of a part's record. Lists whose order says nothing are sorted; that of
// the rules is their order in the block. A changed `source` is only a clone that was moved.
const meaningOf = (record) => ({
	label: record.label,
	targets: sorted(record.targets),
	requires: sorted(record.requires),
	uninstall: record.uninstall,
	rules: record.rules,
	earlierRules: record.earlierRules ?? {},
	extra: record.extra,
	corpusSkills: skillsInUse(record.corpusSkills, record.targets),
	ownSkills: skillsInUse(record.ownSkills, record.targets),
});

// Whether a part says something else of itself now than its record does. A new part that puts
// nothing on the machine is still to be recorded: for its rules, once there is a block, and for its
// skills, once the part goes that supplies them now.
function isOutdated({ data }, id, record) {
	const earlier = data.parts[id];
	if (!earlier) return true;
	// A record that does not have the names of these skills yet gets them with the next change.
	const { ownSkills = record.ownSkills } = earlier;
	return !isDeepStrictEqual(
		meaningOf({ ...earlier, ownSkills }),
		meaningOf(record),
	);
}

// The parts whose rules now stand elsewhere among those of an agent than its order on record says.
// Parts that give the agent no rules have no say in what its block holds.
function reorderedParts({ data }, records, orders) {
	const found = new Set();
	for (const [agent, order] of Object.entries(orders)) {
		const earlier = orderOn(data, [agent]);
		const before = withRules({ order: earlier, records }, [agent]);
		const now = withRules({ order, records }, [agent]);
		for (const [i, id] of now.entries()) {
			if (id !== before[i]) found.add(id);
		}
	}
	return found;
}

// Whether a part has put this skill where the agent reads it, be it for another agent with the same folder.
function hasSkill({ ctx, store }, name, target) {
	const place = join(ctx.expand(targetOf(target).skillsDir), name);
	const sharing = agentsAt(ctx, place).map((agent) => agent.target);
	return store.data.items.some(
		(item) =>
			item.kind === "skill" &&
			sharing.includes(item.target) &&
			basename(item.location) === name,
	);
}

// Recorded parts that this run did not choose, cut down to the skills they can supply in place
// of a later part that dropped out. A skill counts as that part's when it declares it, its CLI
// listed it in this run or it is recorded to it. What is recorded to any part is left alone.
function standIns(world, chosen, dropped, targets) {
	const { store, parts } = world;
	if (!dropped.length) return [];
	const ids = new Set(dropped.map((part) => part.id));
	const names = new Set([
		...dropped.flatMap((part) => [...skillNames(world, part)]),
		...store.data.items
			.filter((item) => item.kind === "skill" && ids.has(item.part))
			.map((item) => basename(item.location)),
	]);
	const last = Math.max(...dropped.map((part) => rank(world, part.id)));
	return parts.flatMap((part) => {
		const record = store.data.parts[part.id];
		if (chosen.includes(part) || !record || rank(world, part.id) > last) {
			return [];
		}
		const skills = part.skills.flatMap((skill) => {
			if (!names.has(skill.name)) return [];
			const missing = skill.targets.filter(
				(id) =>
					targets.includes(id) &&
					record.targets.includes(id) &&
					!hasSkill(world, skill.name, id),
			);
			return missing.length ? [{ ...skill, targets: missing }] : [];
		});
		return skills.length ? [{ ...part, skills }] : [];
	});
}

// Says which skills of a part that dropped out are not among those `supplied` in this run and
// not installed either.
function unsupplied(world, part, supplied, targets) {
	const names = [...skillNames(world, part)].filter(
		(name) =>
			!supplied.has(name) &&
			targets.some((target) => !hasSkill(world, name, target)),
	);
	return names.length ? `; skills not installed: ${names.join(", ")}` : "";
}

// One pass over the chosen parts. A part that turns out to fail is added to `failed`, and the
// pass is then made again, because other parts may now supply what it did.
function draft(base, { chosen, selection, failed, skippedParts }) {
	const { ctx, store, parts } = base;
	const targetsOf = (part) =>
		selection.targets.filter((id) => part.targets.includes(id));
	const planned = new Map(chosen.map((part) => [part.id, emptyOut()]));
	const isOut = (id) => failed.has(id) || skippedParts.has(id);
	// A part with nothing left of it must not leave its dependants to run without it.
	const dropDependants = () => {
		for (const part of chosen) {
			const missing = part.requires.find(isOut);
			if (!missing || isOut(part.id)) continue;
			const how = failed.has(missing) ? "which failed" : "which is skipped";
			skippedParts.set(part.id, `requires ${missing}, ${how}`);
		}
	};

	dropDependants();
	const usable = chosen.filter((part) => !isOut(part.id));
	const isByRecord = knownByRecord(
		base,
		usable.map(({ id }) => id),
		selection.targets,
	);
	const world = { ...base, isByRecord };
	const extra = standIns(
		world,
		chosen,
		chosen.filter((part) => isOut(part.id) && targetsOf(part).length),
		selection.targets,
	);
	const skills = skillSources(world, [...usable, ...extra], selection.targets);
	for (const part of [...usable, ...extra]) {
		if (skills.failures.has(part.id)) {
			failed.set(part.id, skills.failures.get(part.id));
			continue;
		}
		const out = planned.get(part.id) ?? emptyOut();
		planned.set(part.id, out);
		try {
			for (const [key, source] of skills.places) {
				if (source.part === part) proposeSkill(world, out, key, source);
			}
			if (!extra.includes(part)) {
				proposeSettings(world, out, part, targetsOf(part));
			}
		} catch (error) {
			failed.set(part.id, reasonOf(error));
		}
	}
	dropDependants();

	// The records of the parts as they will be when no change fails.
	const records = withBlockAgents(store.data);
	const inRun = chosen.filter((part) => !isOut(part.id)).map(({ id }) => id);
	for (const part of chosen) {
		if (!inRun.includes(part.id)) continue;
		const staged = world.bundles.get(part.id)?.skills;
		records[part.id] = partRecord(store, part, selection.targets, staged);
	}

	const notes = [];
	const renders = new Set();
	// Also for an agent without a block, which can get one in a run that does not load all its parts.
	const orders = Object.fromEntries(
		selection.targets.map((id) => [
			id,
			ruleOrder(parts, orderOn(store.data, [id])),
		]),
	);
	const installedOn = ({ id }) =>
		installedAgents({ parts: records, items: store.data.items }, id);
	const renderers = parts.filter(
		(part) =>
			part.rendersRules && (planned.has(part.id) || installedOn(part).length),
	);
	for (const part of renderers) {
		if (isOut(part.id)) continue;
		if (!planned.has(part.id)) planned.set(part.id, emptyOut());
		// By what is installed, since a part that this run did not choose keeps its block on an agent
		// that its definition no longer names.
		const targets = selection.targets.filter((id) =>
			installedOn(part).includes(id),
		);
		try {
			const out = planned.get(part.id);
			const by = { records, inRun };
			const written = proposeBlock(world, out, part, targets, by);
			Object.assign(orders, written);
			for (const target of Object.keys(written)) renders.add(target);
			if (targets.includes("codex")) notes.push(...legacyNote(ctx));
			if (targets.length) notes.push(...localDocsNote(ctx));
		} catch (error) {
			failed.set(part.id, reasonOf(error));
		}
	}
	dropDependants();

	for (const id of planned.keys()) {
		if (isOut(id)) planned.delete(id);
	}
	return {
		planned,
		records,
		notes,
		renderers,
		renders,
		orders,
		sources: skills.places,
	};
}

// The skills on record, by the place that they stand for.
function skillsOnRecord(ctx, store) {
	const places = new Map();
	for (const item of store.data.items) {
		if (item?.kind !== "skill") continue;
		try {
			const place = realPlace(ctx, join(ctx.home, item.location));
			places.set(place, [...(places.get(place) ?? []), item]);
		} catch {
			// The removal says what is wrong with a record that names no such place.
		}
	}
	return places;
}

// The places of recorded skills that every agent's record gives up, which the removal handles.
const givenUp = (skills, goes) =>
	new Set(
		[...skills]
			.filter(([, items]) => items.every(goes))
			.map(([place]) => place),
	);

// The items of these parts, on these agents, that their definitions no longer ask for.
function undeclared(ctx, store, parts, targets, bundles) {
	return new Set(
		store.data.items.filter((item) => {
			const part = parts.find(({ id }) => id === item?.part);
			if (!part || !targets.includes(item.target)) return false;
			return !declares(ctx, part, item, bundles.get(part.id)?.skills);
		}),
	);
}

// Whether a run that was cut off left a part chosen, or put it on an agent and never got to
// record that.
function finishedUnrecorded(store, left, id, record) {
	const earlier = store.data.parts[id];
	if (store.data.chosen[id]?.some((t) => record?.targets.includes(t))) {
		return true;
	}
	return Boolean(
		earlier &&
		record?.targets.some(
			(target) =>
				!earlier.targets.includes(target) &&
				left.data.items.some(
					(item) => item?.part === id && item.target === target,
				),
		),
	);
}

// The record as it is once the items that go are gone.
function recordAfter(ctx, store, { goes, drop, moved, skills }) {
	const heirs = new Map();
	for (const items of skills.values()) {
		const speaker = itemOfFolder(ctx, items);
		if (!goes(speaker)) continue;
		for (const item of items) heirs.set(item, heirOf(speaker, item));
	}
	const owned = (item) => {
		const next = heirs.get(item) ?? item;
		return moved.has(item) ? { ...next, part: moved.get(item).part } : next;
	};
	const data = {
		...store.data,
		parts: recordsWithout(store.data.parts, drop),
		items: store.data.items.filter((item) => !goes(item)).map(owned),
	};
	return { data };
}

// The installs of the parts that are still in the plan, each among the changes of the first.
function addInstalls(planned, installs) {
	for (const { command, argv, upgradeFrom, parts } of [...installs].reverse()) {
		const ids = parts.filter((id) => planned.has(id));
		if (!ids.length) continue;
		planned.get(ids[0]).changes.unshift({
			op: "command",
			part: ids[0],
			parts: ids,
			target: null,
			where: command,
			argv,
			upgradeFrom,
		});
	}
}

// The file of the older setup is copied before anything is rendered from it.
function addImport(ctx, planned, { from, renderer }) {
	if (!planned.has(renderer)) return;
	const path = localPreferencesPath(ctx.home);
	planned.get(renderer).changes.unshift({
		op: "import",
		part: renderer,
		target: null,
		where: ctx.tilde(path),
		shownFrom: ctx.tilde(from),
		at: { path, from },
		seen: ABSENT,
	});
}

// What the preview says of a part whose skills only its CLI can list, once that is installed.
const laterNote = (part) => ({
	text: `The skills of ${part.label} come from ${part.cli.command} itself, so they are listed only after the install.`,
});

export function makePlan({
	ctx,
	store,
	parts,
	selection,
	corpus,
	bundles = new Map(),
	unmet = new Map(),
	installs = [],
	older = { from: null, skipped: [], remember: [] },
}) {
	const chosen = applyOrder(
		parts.filter((part) => selection.install.includes(part.id)),
	);
	const gone = unticked(store, selection.remove);
	// A part whose needs or CLI fail it says nothing of what it declares.
	const speaking = chosen.filter(
		(part) => !unmet.has(part.id) && !bundles.get(part.id)?.error,
	);
	// A part that names none of these agents any more is not planned, so what it still has on
	// them goes as from an unticked one.
	for (const { id, targets } of speaking) {
		if (targets.some((target) => selection.targets.includes(target))) continue;
		const from = installedAgents(store.data, id).filter((target) =>
			selection.targets.includes(target),
		);
		if (from.length) gone.drop[id] = [...(gone.drop[id] ?? []), ...from];
	}
	const dropped = undeclared(ctx, store, speaking, selection.targets, bundles);
	// Where a part that this run does not install can have a skill from all the same.
	const copies = {
		corpus: corpus.dir,
		own(id, name) {
			const part = parts.find((other) => other.id === id);
			const isOwn = (skill) => skill.name === name && skill.from === "part";
			return part?.skills.some(isOwn) ? join(part.dir, "skills", name) : null;
		},
	};
	// A part that this run installs supplies its skills itself, on the agents of the run. `isOut`
	// says which of the chosen ones it does not install.
	const heirByRecord = (change, isOut) => {
		const inRun = chosen.map(({ id }) => id).filter((id) => !isOut(id));
		const world = { parts, bundles };
		const isByRecord = knownByRecord(world, inRun, selection.targets);
		return recordedHeir(ctx, store, gone.drop, copies, change, isByRecord);
	};
	const speaks = (id) => speaking.some((part) => part.id === id);
	const moved = movedEntries(ctx, store, parts, {
		chosen,
		speaking,
		targets: selection.targets,
		drop: gone.drop,
		bundles,
		heir: (change) => heirByRecord(change, (id) => !speaks(id)),
	});
	const unticks = (item) => !moved.has(item) && gone.goes(item);
	const goes = (item) =>
		unticks(item) || (!moved.has(item) && dropped.has(item));
	const skills = skillsOnRecord(ctx, store);
	const world = {
		ctx,
		store: recordAfter(ctx, store, { goes, drop: gone.drop, moved, skills }),
		before: store,
		parts,
		corpus,
		bundles,
		handled: givenUp(skills, goes),
		// Filled with the remembered answers that the machine has made needless.
		stale: new Set(),
		// Where the block's own rules are read from, while a file to import is not yet in place.
		localFile: older.from,
	};
	const failed = new Map();
	const skippedParts = new Map(unmet);
	for (const part of chosen) {
		if (part.targets.some((id) => selection.targets.includes(id))) {
			const bundle = bundles.get(part.id);
			if (bundle?.error) failed.set(part.id, bundle.error);
			continue;
		}
		const names = part.targets.map((id) => targetOf(id).label).join(", ");
		skippedParts.set(part.id, `it works only with ${names}`);
	}

	let result;
	let failures;
	do {
		failures = failed.size;
		result = draft(world, { chosen, selection, failed, skippedParts });
	} while (failed.size !== failures);
	const { planned, records, notes, renderers, renders, orders, sources } =
		result;
	const unfinished = [...planned.keys()].some((id) =>
		finishedUnrecorded(store, world.store, id, records[id]),
	);
	const reordered = reorderedParts(store, records, orders);
	const changed = chosen
		.map(({ id }) => id)
		.filter((id) => planned.has(id) && isOutdated(store, id, records[id]));
	// Two agents that share a file from now on can give another place to parts that are not loaded too.
	const outdated = [...new Set([...parts.map(({ id }) => id), ...reordered])]
		.filter((id) => reordered.has(id) || changed.includes(id))
		.map((id) => records[id].label);
	addInstalls(planned, installs);
	if (older.from) addImport(ctx, planned, older);
	// A part that failed keeps what it has.
	const removed = (item) =>
		goes(item) && (gone.goes(item) || !failed.has(item.part));
	const supplier = (change) => {
		const key = realPlace(ctx, change.at.place);
		const found = sources.get(key);
		if (!found || failed.has(found.part.id)) return null;
		const { part, source, from } = found;
		return {
			part: part.id,
			source,
			from,
			places: receivers(world, key, found),
		};
	};
	const isOut = (id) => failed.has(id) || skippedParts.has(id);
	// The later part of the two, also where its copy cannot be had now.
	const heir = (change) => {
		const now = supplier(change);
		const noted = heirByRecord(change, isOut);
		if (!now || !noted) return now ?? noted;
		// The corpus of the run has every skill that a part can still have from there.
		const isGone = noted.missing && noted.source === "corpus";
		const isLater = rank(world, noted.part) > rank(world, now.part);
		return isLater && !isGone ? noted : now;
	};
	// What the run supplies itself is planned with its installs.
	const successor = (change) =>
		supplier(change) ? null : heirByRecord(change, isOut);
	const removal =
		Object.keys(gone.drop).length || store.data.items.some(removed)
			? planRemoval(ctx, store, {
					goes: removed,
					drop: gone.drop,
					renders,
					heir,
					successor,
					command: "./install.sh",
				})
			: null;

	const handed = (removal?.changes ?? []).filter(({ op }) => op === "hand");
	// The install half has planned the skill there as well where some items for the folder stay.
	const settled = new Set(handed.map(({ at }) => realPlace(ctx, at.place)));
	const isDue = ({ item, at }) =>
		item?.kind !== "skill" || !settled.has(realPlace(ctx, at.place));
	for (const out of planned.values()) {
		out.changes = out.changes.filter(isDue);
		out.questions = out.questions.filter(({ change }) => isDue(change));
	}
	const supplied = new Set([
		...[...sources.values()].map(({ name }) => name),
		...handed.map(({ at }) => basename(at.place)),
	]);
	for (const part of chosen) {
		const reasons = failed.has(part.id) ? failed : skippedParts;
		if (!reasons.has(part.id)) continue;
		const lost = unsupplied(world, part, supplied, selection.targets);
		reasons.set(part.id, `${reasons.get(part.id)}${lost}`);
	}

	const all = emptyOut();
	all.skipped.push(...older.skipped);
	const renderer = parts.find((part) => part.rendersRules);
	if (renderer && !failed.has(renderer.id)) {
		const reached = [
			...renders,
			...installedAgents(world.store.data, renderer.id),
		];
		const outs = [...planned.values()];
		const without = outs.flatMap((out) => out.without);
		// The parts whose rules some agents do not get, because they have no block of creedify's.
		const unread = (isWithout) =>
			chosen.flatMap((part) => {
				const isWaiting = part.rules.length && planned.has(part.id);
				if (!isWaiting || part === renderer) return [];
				const missing = selection.targets.filter(
					(id) => part.targets.includes(id) && isWithout(id),
				);
				if (!missing.length) return [];
				const names = missing.map((id) => targetOf(id).label).join(", ");
				const where = renderers.length ? ` on ${names}` : "";
				return {
					part: part.id,
					what: `the rules of ${part.label}`,
					why: `they go into the block of "${renderer.label}", which is not installed${where}; creedify keeps them on record for it`,
				};
			});
		all.skipped.push(
			...unread((id) => !reached.includes(id) || without.includes(id)),
		);
		for (const asked of outs.flatMap((out) => out.questions)) {
			asked.unread = unread((id) => asked.without?.includes(id));
		}
	}
	for (const [id, why] of skippedParts) {
		all.skipped.push({ part: id, what: "", why });
	}
	for (const out of planned.values()) {
		all.changes.push(...out.changes);
		all.questions.push(...out.questions);
		all.skipped.push(...out.skipped);
		all.takes.push(...out.takes);
	}
	if (all.changes.length || all.questions.length || store.data.items.length) {
		const link = proposeLink(world);
		all.changes.unshift(...link.changes);
		all.skipped.push(...link.skipped);
	}

	const listed = [...planned.keys()].map((id) =>
		parts.find((part) => part.id === id),
	);
	const installing = new Set(
		installs
			.flatMap((install) => install.parts)
			.filter((id) => planned.has(id)),
	);
	const later = (part) => Boolean(part.skillCommand) && installing.has(part.id);
	return {
		...all,
		changes: [...(removal?.changes ?? []), ...all.changes],
		// Both halves of a run can meet one pair of files that is left alone.
		skipped: [...(removal?.skipped ?? []), ...all.skipped].filter(
			({ pair }, i, entries) =>
				!pair || entries.findIndex((entry) => entry.pair === pair) === i,
		),
		notes,
		failed: [
			...(removal?.failed ?? []),
			...[...failed].map(([part, reason]) => ({ part, reason })),
		],
		...(removal && { removal: removal.removal }),
		remember: older.remember,
		unfinished,
		outdated,
		moves: [...moved.values()],
		forget: [...world.stale, ...staleAnswers(ctx, store, parts)],
		knownParts: parts.map((part) => part.id),
		orders,
		parts: applyOrder(listed).map((part) => ({
			id: part.id,
			label: part.label,
			requires: part.requires,
			notes: [
				...part.notes.filter(
					(note) => !note.target || selection.targets.includes(note.target),
				),
				...(later(part) ? [laterNote(part)] : []),
			],
			record: records[part.id],
			// Set for a part that waits for an install of this run.
			cli: installing.has(part.id) ? part.cli : null,
			later: later(part),
		})),
		// What planning the skills of a part again, after its install, starts from.
		sources: {
			parts,
			corpus,
			bundles,
			targets: selection.targets,
			inRun: listed.map((part) => part.id),
		},
	};
}

const YES = ["ours", "replace"];

export const itemsOf = ({ item, also = [] }) => [item, ...also];

// The plan with every question answered. Without an answer the user's things stay.
export function settle(plan, answers) {
	const changes = [...plan.changes];
	const skipped = [...plan.skipped];
	const remember = [...plan.remember];
	const takes = [...plan.takes];
	const refused = [];
	for (const asked of plan.questions) {
		if (YES.includes(answers.get(asked))) {
			changes.push(asked.change);
			continue;
		}
		const { part, change, why, kept } = asked;
		const { unread = [] } = asked;
		skipped.push({ part, what: whatOf(change), why }, ...unread);
		if (kept) remember.push(kept);
		if (asked.ends) refused.push(...itemsOf(change));
		takes.push(...(asked.takes ?? []));
	}
	// An install that parts share changes all of them. A part's notes are about what it adds.
	const changing = new Set(
		changes
			.filter((change) => !change.removal)
			.flatMap((change) => change.parts ?? [change.part]),
	);
	return {
		...plan,
		changes,
		questions: [],
		skipped,
		remember,
		refused,
		takes,
		notes: [
			...plan.parts
				.filter((part) => changing.has(part.id))
				.flatMap((part) => part.notes.map((note) => note.text)),
			...plan.notes,
		],
	};
}
