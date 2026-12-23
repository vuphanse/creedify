// The steps of an install run, in order. Nothing at home changes before the confirmation.
import { applyPlan } from "./apply.mjs";
import { stageBundle } from "./bundle.mjs";
import { fetchCorpus, keepCorpus } from "./corpus.mjs";
import { loadParts } from "./definitions.mjs";
import { applyOrder, makePlan, reasonOf, settle } from "./plan.mjs";
import { openRecord, reopenRecord, withLock } from "./record.mjs";
import { previewText, removalReport, reportText } from "./report.mjs";
import { chooseSelection } from "./selection.mjs";
import { settleInterrupted } from "./settle.mjs";
import { checkTools } from "./tools.mjs";

export { defaultTicks, SelectionError } from "./selection.mjs";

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
	const store = openRecord(ctx);
	settleInterrupted(ctx, store);
	const { selection, declined } = await chooseSelection(
		command,
		ctx,
		store,
		parts,
	);
	const { targets, install } = selection;
	const chosen = applyOrder(parts.filter(({ id }) => install.includes(id)));
	const tools = await checkTools(command, ctx, chosen, targets);
	const corpus = fetchCorpus(ctx);
	const draft = makePlan({
		ctx,
		store,
		parts,
		selection,
		corpus,
		bundles: stageBundles(ctx, chosen, tools, targets),
		unmet: tools.unmet,
		installs: tools.installs,
	});
	const plan = settle(draft, await ask(command, ctx, draft.questions));
	ctx.onPlan?.(plan);

	ctx.out(previewText(plan));
	// What changes the machine, or takes something off the record.
	const altered =
		plan.changes.length > 0 || Boolean(plan.removal?.parts.length);
	const changes = altered || plan.unfinished;
	// Without changes the preview says nothing about what was left out.
	if (!changes) {
		const left = reportText({ ...plan, done: [] });
		if (left) ctx.out(left);
		for (const note of plan.notes) ctx.out(note);
	}
	const nothing = !changes && !plan.remember.length && !declined.length;
	if (nothing || command.dryRun) return exitCode(plan);
	let question = "Remember these answers?";
	if (changes) question = "Bring the record up to date?";
	if (altered) question = "Apply these changes?";
	if (!(await confirmed(command, ctx, question))) return exitCode(plan);

	const result = await withLock(ctx, async () => {
		const locked = reopenRecord(ctx, store);
		settleInterrupted(ctx, locked);
		const applied = await applyPlan(ctx, locked, plan);
		// A run that only had answers to remember writes the record and nothing else.
		if (changes) keepWhatWasUsed(ctx, locked, corpus, applied);
		return applied;
	});
	ctx.out(plan.removal ? removalReport(result) : reportText(result));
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
