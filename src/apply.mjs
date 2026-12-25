// Makes the changes of a settled plan. Each is recorded before it is made and marked after.
import { symlinkSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { applyRemoval } from "./apply-removal.mjs";
import {
	checkUnchanged,
	findItem,
	letSignalsIn,
	writeSkill,
} from "./apply-shared.mjs";
import { stageBundle } from "./bundle.mjs";
import {
	createBackup,
	FileError,
	homeRelative,
	makeOwnFolder,
	markCreated,
	readManaged,
	writeManaged,
	attempt,
} from "./files.mjs";
import { writeEntry, keepEdited } from "./mcp.mjs";
import { withEarlierRules } from "./part-rules.mjs";
import { orderOn } from "./plan-block.mjs";
import { isAnswerTo, placeOf, sameItem } from "./plan-item.mjs";
import {
	applyOrder,
	blockText,
	editText,
	itemsOf,
	planBundle,
	realPlace,
	reasonOf,
	sha,
} from "./plan.mjs";
import { agentsInUse, updateChosen } from "./record.mjs";
import { doneText, keptEdited, notAttempted, whatOf } from "./report.mjs";
import { answerFor, recordedAt, shareAnswers } from "./shared-file.mjs";
import { putInPlace } from "./skills.mjs";
import { InstallError, runInstall, stillLacking } from "./tools.mjs";

// An adopted item is as the machine has it, so only the record changes.
function adopt({ store, backup }, change) {
	const { item: first, seen } = change;
	const stays = seen?.present ? seen.value : undefined;
	const kept = keepEdited(backup, findItem(store, first), null, stays);
	for (const item of itemsOf(change)) {
		const prior =
			item.prior ?? (item.kind === "skill" ? { present: true } : change.seen);
		store.begin({ ...item, prior, before: change.seen });
		store.finish(item);
	}
	return { kept };
}

const WRITES = {
	skill: writeSkill,
	mcp({ ctx, store, backup }, { item, part }) {
		const io = { store, backup, part };
		return writeEntry(ctx, io, item.target, item.location, item.value);
	},
	import({ ctx }, { at }) {
		const text = readManaged(ctx, at.from);
		if (text === null) throw new FileError(`${ctx.tilde(at.from)} is gone`);
		makeOwnFolder(ctx);
		// Never over a file that has appeared since the preview.
		attempt(ctx, "write", at.path, () =>
			writeFileSync(at.path, text, { mode: 0o600, flag: "wx" }),
		);
	},
	link({ ctx, store }, { at }) {
		makeOwnFolder(ctx);
		putInPlace(ctx, at.path, (made) => symlinkSync(at.link, made));
		store.data.link = at.link;
		store.save();
	},
	file({ ctx, store, backup }, change) {
		const { at, seen } = change;
		const edit = editText(change, readManaged(ctx, at.file));
		for (const item of itemsOf(change)) {
			const next = { ...item, before: seen };
			next.prior ??= seen;
			// A block that is replaced keeps the separator it was added with.
			if (item.kind === "block" && !seen.present) {
				next.separator = edit.separator;
			}
			store.begin(next);
		}
		const shared = change.also ? itemsOf(change).map((i) => i.location) : [];
		writeManaged(ctx, store, backup, at.file, edit.text, shared);
		if (edit.containers?.length) {
			const { containers } = store.data.files[homeRelative(ctx, at.file)];
			for (const path of edit.containers) {
				if (!containers.some((known) => isDeepStrictEqual(known, path))) {
					containers.push(path);
				}
			}
			store.save();
		}
		for (const item of itemsOf(change)) store.finish(item);
	},
};

// The block as it is due now that the other parts are done, failed or skipped. Null when the file
// and the record already hold that.
function blockAtItsTurn({ ctx, store, plan }, change) {
	// Its own part is done only with the block, which holds that part's rules too.
	const own = plan.parts.find(({ id }) => id === change.part);
	const records = { ...store.data.parts, [own.id]: own.record };
	const agents = itemsOf(change).map((item) => item.target);
	const order = orderOn(store.data, agents);
	const body = blockText(ctx, { order, records }, agents);
	const value = sha(body);
	const next = {
		...change,
		at: { ...change.at, body },
		item: { ...change.item, value },
		also: change.also?.map((item) => ({ ...item, value })),
	};
	const { seen } = change;
	if (!seen.present || seen.value !== value) {
		if (next.op === "adopt") next.op = seen.present ? "update" : "install";
		return next;
	}
	const recorded = itemsOf(next).every((item) => {
		const found = findItem(store, item);
		return found?.status === "done" && found.value === value;
	});
	return recorded ? null : { ...next, op: "adopt" };
}

// Returns the change as it was made, or null when there turned out to be nothing to make.
function make(run, planned) {
	checkUnchanged(run, planned);
	const kind =
		planned.op === "import" ? "import" : (planned.item?.kind ?? "link");
	const change = kind === "block" ? blockAtItsTurn(run, planned) : planned;
	if (!change) return null;
	if (change.made) {
		const names = itemsOf(change).map(({ location }) => location);
		markCreated(run.store, names);
	}
	const write = change.op === "adopt" ? adopt : (WRITES[kind] ?? WRITES.file);
	const kept = write(run, change)?.kept;
	if (change.item) run.store.forgetAnswers(itemsOf(change));
	return { ...change, kept };
}

// What is known about the run before its first change, so that a run that is cut off leaves it.
function recordRun(ctx, store, plan) {
	updateChosen(store.data, plan.choice ?? {});
	// Items and answers that another part declares now.
	for (const { part, ...moved } of plan.moves ?? []) {
		for (const entry of [...store.data.items, ...store.data.kept]) {
			if (sameItem(entry, moved)) entry.part = part;
		}
	}
	for (const { id, record } of plan.parts) {
		// Agents and rules are recorded once the part is done, because a block takes the rules of
		// every part that is recorded on its agent.
		const earlier = store.data.parts[id] ?? {};
		const { targets = [], rules = [], earlierRules } = earlier;
		store.data.parts[id] = withEarlierRules(
			{ ...record, targets, rules },
			earlierRules,
		);
	}
	// On an agent that this run does not cover the order stays as it is, also where it was only that
	// of all agents so far.
	const present = [...agentsInUse(store)].map((target) => [
		target,
		orderOn(store.data, [target]),
	]);
	Object.assign(
		store.data.ruleOrders,
		Object.fromEntries(present),
		plan.orders,
	);
	// The loaded parts in list order, then those that were not.
	store.data.knownParts = [
		...new Set([...plan.knownParts, ...store.data.knownParts]),
	];
	store.data.kept = store.data.kept.filter(
		(kept) => !plan.forget?.some((gone) => isDeepStrictEqual(gone, kept)),
	);
	for (const answer of plan.remember) remember(ctx, store, answer);
	store.refuse(plan.refused ?? []);
	store.save();
}

// An item has one answer, the last, and a block one for each file that its agent has read.
function remember(ctx, { data }, answer, item = answer) {
	const others = data.kept.filter((kept) => !isAnswerTo(ctx, kept, item));
	data.kept = [...others, answerFor(ctx, answer, item)];
}

// Runs each install once, however many parts wait for it.
function installer(run, plan, done) {
	const { ctx, store } = run;
	const installs = plan.changes.filter((change) => change.op === "command");
	const failures = new Map();
	return async ({ id, cli }) => {
		for (const install of installs.filter((i) => i.parts.includes(id))) {
			if (!failures.has(install)) {
				await letSignalsIn();
				let failure = null;
				// Its output is held back, and it can take minutes.
				ctx.out(`Running ${install.argv.join(" ")} …`);
				try {
					runInstall(ctx, install.argv);
					store.command(id, install.argv);
					done.push({ part: id, text: doneText(install) });
				} catch (error) {
					failure = reasonOf(error);
				}
				failures.set(install, failure);
			}
			const reason = failures.get(install) ?? stillLacking(ctx, cli);
			if (reason) return reason;
		}
		return null;
	};
}

// The skills of a part that could list them only now, in place of what the preview had for them.
function listSkills({ ctx, store, plan }, id, changes) {
	const part = plan.sources.parts.find((other) => other.id === id);
	const staged = stageBundle(ctx, part, plan.sources.targets);
	const listed = planBundle(ctx, store, plan.sources, id, staged);
	const covered = (change) =>
		change.item?.kind === "skill" &&
		listed.supplied.includes(realPlace(ctx, change.at.place));
	return {
		...listed,
		changes: [...listed.changes, ...changes.filter((c) => !covered(c))],
	};
}

// Takes the block off the record of the agents that others took it over from. Each stays there
// unless another one has it now: a block on no record would pass for one that is not creedify's.
function dropReplaced({ ctx, store }, replaced) {
	const goes = replaced.map(({ target }) => target);
	for (const item of replaced) {
		const place = placeOf(ctx, item);
		const taken = recordedAt(ctx, store, place).some(
			({ target, status }) => status === "done" && !goes.includes(target),
		);
		if (place !== null && taken) store.leave(item);
	}
}

export async function applyPlan(ctx, store, plan) {
	const run = { ctx, store, backup: createBackup(ctx), plan };
	const done = [];
	const skipped = [...plan.skipped];
	const failed = [...plan.failed];
	const installed = new Set(Object.keys(store.data.parts));
	const broken = new Set(
		[...failed, ...skipped.filter(({ what }) => what === "")].map(
			({ part }) => part,
		),
	);
	recordRun(ctx, store, plan);
	// What is removed goes first, so that the install sees the places it frees.
	const { broken: unremoved = [], ...removed } = plan.removal
		? await applyRemoval(run, plan, { done, skipped, failed })
		: { notes: [], uninstall: [] };
	// A failed action stops its part, whichever half of the run it was in.
	for (const id of unremoved) broken.add(id);
	const changes = plan.changes.filter((change) => !change.removal);

	const apply = async (id, changes) => {
		for (const change of changes) {
			await letSignalsIn();
			try {
				const made = make(run, change);
				if (!made) continue;
				let text = doneText(made);
				if (made.kept?.length) {
					text += `; ${keptEdited(made.kept.map((file) => ctx.tilde(file)))}`;
				}
				done.push({ part: id, text });
			} catch (error) {
				const reason = `${whatOf(change)}: ${reasonOf(error)}`;
				failed.push({ part: id, reason });
				broken.add(id);
				return;
			}
		}
	};
	const finish = ({ id, record }) => {
		if (broken.has(id)) return;
		store.data.parts[id] = record;
		updateChosen(store.data, { drop: { [id]: record.targets } });
		store.save();
	};
	const isBlock = (change) => change.item?.kind === "block";
	const blocks = changes.filter(isBlock);
	const others = changes.filter(
		(change) => !isBlock(change) && change.op !== "command",
	);
	const of = (id, changes) => changes.filter((change) => change.part === id);
	const install = installer(run, plan, done);

	// Skills whose supplier is known only after its install, by place.
	const taken = new Map();
	const order = new Map(plan.knownParts.map((id, i) => [id, i]));
	// A later part that now supplies a skill takes it from an earlier one.
	const stillDue = ({ item, at }, id) => {
		if (item?.kind !== "skill" || !taken.size) return true;
		const taker = taken.get(realPlace(ctx, at.place));
		if (!taker || order.get(id) >= order.get(taker)) return true;
		return broken.has(taker) && findItem(store, item)?.part !== taker;
	};

	await apply("creedify", of("creedify", others));
	const withBlock = plan.parts.filter(({ id }) => of(id, blocks).length);
	// Those parts go first, so that it is known what they supply before others write it.
	const first = plan.parts.filter((part) => part.later);
	for (const part of applyOrder([...first, ...plan.parts])) {
		const { id, requires, later } = part;
		const missing = requires.find((other) => broken.has(other));
		if (missing) {
			const why = `requires ${missing}, which failed`;
			skipped.push({ part: id, what: "", why });
			broken.add(id);
			continue;
		}
		if (broken.has(id)) {
			if (of(id, plan.changes).some((change) => !change.removal)) {
				skipped.push({ part: id, what: "", why: notAttempted });
			}
			continue;
		}
		let changes = of(id, others).filter((change) => stillDue(change, id));
		let supplied = [];
		try {
			const reason = await install(part);
			if (reason) throw new InstallError(reason);
			if (later) {
				const listed = listSkills(run, id, changes);
				skipped.push(...listed.skipped);
				({ changes, supplied } = listed);
			}
		} catch (error) {
			failed.push({ part: id, reason: reasonOf(error) });
			broken.add(id);
			continue;
		}
		for (const place of supplied) taken.set(place, id);
		await apply(id, changes);
		if (!withBlock.includes(part)) finish(part);
	}

	// The block comes after every part, because it holds the rules of those that are done.
	for (const part of withBlock) {
		if (broken.has(part.id)) continue;
		await apply(part.id, of(part.id, blocks));
		finish(part);
	}
	for (const { item, made, answer } of plan.takes ?? []) {
		if (broken.has(item.part)) continue;
		if (made) markCreated(store, [item.location]);
		// First, or a run that is cut off in between would leave a block that no answer holds back.
		if (answer) remember(ctx, store, answer, item);
		store.begin(item);
		store.finish(item);
	}
	dropReplaced(run, plan.removal?.replaced ?? []);
	await letSignalsIn();

	// A part that left nothing behind must not count as installed.
	const present = new Set(store.data.items.map((item) => item?.part));
	for (const id of broken) {
		if (!installed.has(id) && !present.has(id)) delete store.data.parts[id];
	}
	const inUse = agentsInUse(store);
	for (const agent of Object.keys(store.data.ruleOrders)) {
		if (!inUse.has(agent)) delete store.data.ruleOrders[agent];
	}
	shareAnswers(ctx, store.data);
	// Saving would bring a deleted record back.
	if (store.exists) store.save();
	const backup = run.backup.dir && ctx.tilde(run.backup.dir);
	return { done, skipped, failed, backup, ...removed };
}
