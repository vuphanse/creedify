// The steps of an install run, in order. Nothing at home changes before the confirmation.
import { applyPlan } from "./apply.mjs";
import { stageBundle } from "./bundle.mjs";
import { fetchCorpus, keepCorpus } from "./corpus.mjs";
import { loadParts } from "./definitions.mjs";
import { applyOrder, makePlan, reasonOf, settle } from "./plan.mjs";
import { openRecord, reopenRecord, withLock } from "./record.mjs";
import { previewText, reportText } from "./report.mjs";
import { detectTargets, TARGETS } from "./targets.mjs";
import { checkTools } from "./tools.mjs";

export class SelectionError extends Error {
	name = "SelectionError";

	// `code` is the exit code: 2 for wrong usage.
	constructor(message, code = 2) {
		super(message);
		this.code = code;
	}
}

// What can be wrong with the machine or the parts, as opposed to with creedify.
const REPORTED = [
	"DefinitionError",
	"FetchError",
	"FileError",
	"LockError",
	"ProtectedFileError",
	"RecordChangedError",
	"RecordError",
];

const anyOf = (labels) =>
	labels.length > 1
		? `${labels.slice(0, -1).join(", ")} or ${labels.at(-1)}`
		: labels.join();

async function pick(ctx, command, list) {
	if (command.yes) return list.items.map((item) => item.id);
	return ctx.prompter.checklist(list);
}

async function chooseTargets(command, ctx) {
	const detected = detectTargets(ctx);
	if (command.targets) {
		for (const id of command.targets) {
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
		return command.targets;
	}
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
		items: detected.map(({ id, label }) => ({ id, label, ticked: true })),
	});
	if (!picked.length) throw new SelectionError("no agent is ticked", 1);
	return picked;
}

// The parts, with every part that a chosen one requires.
function withRequired(ctx, parts, chosen) {
	const ids = new Set(chosen);
	for (const id of ids) {
		for (const needed of parts.find((part) => part.id === id).requires) {
			if (ids.has(needed)) continue;
			ctx.out(`${needed} is ticked too, because ${id} needs it.`);
			ids.add(needed);
		}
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

async function chooseParts(command, ctx, parts) {
	if (command.parts) return withRequired(ctx, parts, command.parts);
	const picked = await pick(ctx, command, {
		name: "parts",
		title: "Install which parts?",
		items: parts.map((part) => ({
			id: part.id,
			label: `${part.label}${part.recommended ? " (recommended)" : ""}: ${part.description}`,
			ticked: true,
		})),
	});
	if (!picked.length) throw new SelectionError("no part is ticked", 1);
	return withRequired(ctx, parts, picked);
}

async function ask(command, ctx, questions) {
	const answers = new Map();
	if (command.yes) return answers;
	for (const question of questions) {
		answers.set(question, await ctx.prompter.choose(question));
	}
	return answers;
}

// The skills of each part whose CLI can list them now, or why it could not. A part that waits for
// an install is planned without them.
function stageBundles(ctx, chosen, { out, installs }, targets) {
	const waiting = installs.flatMap((install) => install.parts);
	const bundles = new Map();
	for (const part of chosen) {
		if (!part.skillCommand || out.has(part.id) || waiting.includes(part.id)) {
			continue;
		}
		try {
			bundles.set(part.id, { skills: stageBundle(ctx, part, targets) });
		} catch (error) {
			bundles.set(part.id, { error: reasonOf(error) });
		}
	}
	return bundles;
}

const exitCode = ({ failed }) => (failed.length ? 1 : 0);

// The record of the commit and the copy of the skills, once the changes are made.
function keepWhatWasUsed(ctx, store, corpus, result) {
	store.data.corpusCommit = corpus.commit;
	store.save();
	try {
		keepCorpus(ctx, corpus);
	} catch (error) {
		result.failed.push({ part: "creedify", reason: reasonOf(error) });
	}
}

async function steps(command, ctx) {
	const parts = loadParts(ctx, command.extraParts);
	// Before any list, so that nobody answers one only to be told the command was wrong.
	checkParts(command, parts);
	const targets = await chooseTargets(command, ctx);
	const install = await chooseParts(command, ctx, parts);
	const chosen = applyOrder(parts.filter(({ id }) => install.includes(id)));
	const tools = await checkTools(command, ctx, chosen, targets);
	const corpus = fetchCorpus(ctx);
	const store = openRecord(ctx);
	const draft = makePlan({
		ctx,
		store,
		parts,
		selection: { targets, install, remove: [] },
		corpus,
		bundles: stageBundles(ctx, chosen, tools, targets),
		unmet: tools.unmet,
		installs: tools.installs,
	});
	const plan = settle(draft, await ask(command, ctx, draft.questions));
	ctx.onPlan?.(plan);

	ctx.out(previewText(plan));
	const nothing = !plan.changes.length && !plan.remember.length;
	// Without changes the preview says nothing about what was left out.
	if (!plan.changes.length) {
		const left = reportText({ ...plan, done: [] });
		if (left) ctx.out(left);
		for (const note of plan.notes) ctx.out(note);
	}
	if (nothing || command.dryRun) return exitCode(plan);
	const question = plan.changes.length
		? "Apply these changes?"
		: "Remember these answers?";
	if (!(await confirmed(command, ctx, question))) return exitCode(plan);

	const result = await withLock(ctx, async () => {
		const locked = reopenRecord(ctx, store);
		const applied = await applyPlan(ctx, locked, plan);
		keepWhatWasUsed(ctx, locked, corpus, applied);
		return applied;
	});
	ctx.out(reportText(result));
	return exitCode(result);
}

// The last word before anything changes, which --yes gives.
export async function confirmed(command, ctx, text) {
	if (command.yes || (await ctx.prompter.confirm(text))) return true;
	ctx.out("Nothing was changed.");
	return false;
}

// What every command that changes the machine does around its own steps. `verb` says what
// --yes would do without asking.
export async function runCommand(command, ctx, verb, work) {
	if (!command.yes && !ctx.isTTY) {
		ctx.out(
			`creedify: there is no terminal to ask in; run it with --yes to ${verb} without questions`,
		);
		return 2;
	}
	for (const name of ctx.ignoredEnv) {
		const folder = name === "CODEX_HOME" ? "~/.codex" : "~/.claude";
		ctx.out(
			`${name} is set; creedify works on ${folder} all the same, not on the folder it names.`,
		);
	}
	try {
		return await work(command, ctx);
	} catch (error) {
		if (error.name !== "SelectionError" && !REPORTED.includes(error.name)) {
			throw error;
		}
		ctx.out(`creedify: ${error.message}`);
		return error.name === "SelectionError" ? error.code : 1;
	}
}

export const install = (command, ctx) =>
	runCommand(command, ctx, "install", steps);
