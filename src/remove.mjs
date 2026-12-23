// The `remove` command.
import { applyPlan } from "./apply.mjs";
import { confirmed, runCommand, SelectionError } from "./install.mjs";
import { planRemoval, recordedIds, removeCommand } from "./plan-removal.mjs";
import { openRecord, reopenRecord, withLock } from "./record.mjs";
import { previewText, removalReport, reportText } from "./report.mjs";

export { planRemoval } from "./plan-removal.mjs";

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
