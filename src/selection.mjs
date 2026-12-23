// Which agents and parts a run is for: the two lists, the flags that stand for them, and what was
// unticked.
import { installedAgents, recordedIds } from "./record.mjs";
import { detectTargets, TARGETS } from "./targets.mjs";

export class SelectionError extends Error {
	name = "SelectionError";

	// `code` is the exit code: 2 for wrong usage.
	constructor(message, code = 2) {
		super(message);
		this.code = code;
	}
}

const anyOf = (labels) =>
	labels.length > 1
		? `${labels.slice(0, -1).join(", ")} or ${labels.at(-1)}`
		: labels.join();

// What the lists start with: what is installed, what was chosen and is not done, and the parts
// that no earlier run knew. With nothing installed or chosen on any of the detected agents, all
// agents.
export function defaultTicks(store, detected, parts) {
	const { chosen, knownParts } = store.data;
	const wanted = new Set([
		...recordedIds(store).flatMap((id) => installedAgents(store.data, id)),
		// A part that is not loaded cannot be finished in this run, so its agents would only draw
		// the other parts to them.
		...parts.flatMap(({ id }) => chosen[id] ?? []),
	]);
	const ids = detected.map(({ id }) => id);
	const targets = ids.filter((id) => wanted.has(id));
	return {
		targets: targets.length ? targets : ids,
		parts: parts
			.map(({ id }) => id)
			.filter(
				(id) =>
					installedAgents(store.data, id).length ||
					chosen[id] ||
					!knownParts.includes(id),
			),
	};
}

async function pick(ctx, command, list) {
	if (command.yes) {
		return list.items.filter((item) => item.ticked).map((item) => item.id);
	}
	return ctx.prompter.checklist(list);
}

function checkTargets(named, detected) {
	for (const id of named) {
		const target = TARGETS.find((t) => t.id === id);
		if (!target) {
			const known = TARGETS.map((t) => t.id).join(", ");
			throw new SelectionError(
				`there is no target "${id}"; the targets are ${known}`,
			);
		}
		if (!detected.includes(target)) {
			throw new SelectionError(
				`${target.label} is not set up on this machine (no ${target.detect})`,
			);
		}
	}
	return named;
}

async function chooseTargets(command, ctx, detected, ticks) {
	if (command.targets) return checkTargets(command.targets, detected);
	if (!detected.length) {
		const labels = anyOf(TARGETS.map((target) => target.label));
		throw new SelectionError(
			`found none of ${labels} on this machine; install one and start it once`,
			1,
		);
	}
	const picked = await pick(ctx, command, {
		name: "targets",
		title: "Set up which agents?",
		items: detected.map(({ id, label }) => ({
			id,
			label,
			ticked: ticks.targets.includes(id),
		})),
	});
	if (!picked.length) throw new SelectionError("no agent is ticked", 1);
	return picked;
}

// The parts, with every part that a chosen one requires, and every part on the list that one
// which is installed and not on it requires.
function withRequired(ctx, parts, chosen, store) {
	const listed = (id) => parts.find((part) => part.id === id);
	const ids = new Set(chosen);
	const add = (needed, by) => {
		if (ids.has(needed)) return;
		ctx.out(`${needed} is ticked too, because ${by} needs it.`);
		ids.add(needed);
	};
	for (const id of store ? recordedIds(store) : []) {
		if (listed(id) || !installedAgents(store.data, id).length) continue;
		for (const needed of store.data.parts[id]?.requires ?? []) {
			if (listed(needed) && installedAgents(store.data, needed).length) {
				add(needed, id);
			}
		}
	}
	for (const id of ids) {
		for (const needed of listed(id).requires) add(needed, id);
	}
	return [...ids];
}

function checkParts(command, parts) {
	const unknown = command.parts?.find(
		(id) => !parts.some((part) => part.id === id),
	);
	if (!unknown) return;
	const known = parts.map((part) => part.id).join(", ");
	throw new SelectionError(
		`there is no part "${unknown}"; the parts are ${known}`,
	);
}

async function chooseParts(command, ctx, parts, store, ticks) {
	if (command.parts) return withRequired(ctx, parts, command.parts);
	const picked = await pick(ctx, command, {
		name: "parts",
		title: "Install which parts?",
		items: parts.map((part) => ({
			id: part.id,
			label: `${part.label}${part.recommended ? " (recommended)" : ""}: ${part.description}`,
			ticked: ticks.parts.includes(part.id),
		})),
	});
	const chosen = withRequired(ctx, parts, picked, store);
	// Unticking all that is installed removes it, which is something to do.
	const installed = parts.some(
		({ id }) => installedAgents(store.data, id).length,
	);
	if (!chosen.length && !installed) {
		throw new SelectionError("no part is ticked", 1);
	}
	return chosen;
}

// What goes: only what was unticked in a list, within what the flags name. A part of creedify's
// that creedify no longer has goes like an unticked one.
function removals(command, store, parts, detected, { targets, install }) {
	const installed = (id) => installedAgents(store.data, id).length > 0;
	const listed = !command.yes;
	const unticked =
		listed && !command.parts
			? parts
					.map(({ id }) => id)
					.filter((id) => installed(id) && !install.includes(id))
			: [];
	const dropped = command.parts
		? []
		: recordedIds(store).filter(
				(id) =>
					store.data.parts[id]?.extra === false &&
					!parts.some((part) => part.id === id),
			);
	const onTargets = new Set(
		recordedIds(store).flatMap((id) => installedAgents(store.data, id)),
	);
	return {
		parts: [...unticked, ...dropped],
		targets:
			listed && !command.targets
				? detected
						.map(({ id }) => id)
						.filter((id) => onTargets.has(id) && !targets.includes(id))
				: [],
		only: { parts: command.parts, targets: command.targets },
	};
}

// `parts` are the loaded ones. Gives the selection of a run, and the new parts that the user
// left unticked, which is an answer to remember.
export async function chooseSelection(command, ctx, store, parts) {
	// Before any list, so that nobody answers one only to be told the command was wrong.
	checkParts(command, parts);
	const detected = detectTargets(ctx);
	const ticks = defaultTicks(store, detected, parts);
	const targets = await chooseTargets(command, ctx, detected, ticks);
	// An agent that the list did not show ticked was not taken off by the user.
	const unpicked = command.targets
		? []
		: ticks.targets.filter((id) => !targets.includes(id));
	const install = await chooseParts(command, ctx, parts, store, ticks);
	const asked = !command.yes && !command.parts && store.exists;
	const declined = asked
		? ticks.parts.filter(
				(id) => !store.data.knownParts.includes(id) && !install.includes(id),
			)
		: [];
	const remove = removals(command, store, parts, detected, {
		targets,
		install,
	});
	return { selection: { targets, unpicked, install, remove }, declined };
}
