// Works out what a run would change. Reads the machine and the record; writes nothing.
import { dirname, join, resolve } from "node:path";
import { realPath } from "./context.mjs";
import { homeRelative, ownFolder } from "./files.mjs";
import { matcherKey } from "./json-settings.mjs";
import { legacyNote, proposeBlock } from "./plan-block.mjs";
import { emptyOut, proposeItem, readState, reasonOf } from "./plan-item.mjs";
import { proposeSkill, skillSources } from "./plan-skills.mjs";
import { whatOf } from "./report.mjs";
import { TARGETS } from "./targets.mjs";

export { blockText } from "./plan-block.mjs";
export { editText, PlanError, readState, reasonOf, sha } from "./plan-item.mjs";

const targetOf = (id) => TARGETS.find((target) => target.id === id);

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

// The record of a part once it is done on `targets`.
function partRecord(store, part, targets) {
	const earlier = store.data.parts[part.id]?.targets ?? [];
	const all = [...earlier, ...targets];
	return {
		label: part.label,
		source: part.dir,
		targets: TARGETS.map((t) => t.id).filter(
			(id) => all.includes(id) && part.targets.includes(id),
		),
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
	const world = { ctx, store, parts, corpus };
	const targetsOf = (part) =>
		selection.targets.filter((id) => part.targets.includes(id));
	const planned = new Map(chosen.map((part) => [part.id, emptyOut()]));
	const skippedParts = new Map();
	const isOut = (id) => failed.has(id) || skippedParts.has(id);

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

	// The records of the parts as they will be when no change fails.
	const records = { ...store.data.parts };
	for (const part of chosen) {
		if (isOut(part.id)) continue;
		records[part.id] = partRecord(store, part, targetsOf(part));
	}

	const notes = [];
	const renderers = parts.filter(
		(part) =>
			part.rendersRules &&
			(planned.has(part.id) || records[part.id]?.targets.length),
	);
	for (const part of renderers) {
		if (isOut(part.id)) continue;
		if (!planned.has(part.id)) planned.set(part.id, emptyOut());
		const targets = targetsOf(part).filter((id) =>
			records[part.id].targets.includes(id),
		);
		try {
			proposeBlock(world, planned.get(part.id), part, targets, records);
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
			record: records[part.id],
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
