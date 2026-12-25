// A run that is cut off at each of its writes in turn and then repeated has to end where the whole
// run does.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { copyHome, cutPoints } from "./cut-points.mjs";
import { items, STATE } from "./install.mjs";
import { runOk } from "./remove.mjs";

// A write that was cut off leaves what it was building under this name, which nothing reads.
const HALF_BUILT = /(^|\/)\.creedify-[0-9a-f]{12}(\.tmp)?($|\/)/;

// What the agents and the user have, without creedify's own folder and what is half built.
export function ofTheUser(s) {
	const { skillFolders, ...files } = s.contents();
	const kept = ([rel]) =>
		!rel.startsWith(".creedify/") && !HALF_BUILT.test(rel);
	return {
		files: Object.fromEntries(Object.entries(files).filter(kept)),
		folders: skillFolders.filter(kept),
	};
}

// What the run left, without the times and the places of backups.
function outcome(s) {
	const state = s.json(STATE);
	return {
		...ofTheUser(s),
		parts: Object.entries(state.parts)
			.map(([id, part]) => [id, [...part.targets].sort()])
			.sort(),
		chosen: state.chosen,
		items: items(s)
			.map((item) =>
				JSON.stringify([
					item.kind,
					item.target,
					item.location,
					item.part,
					item.status,
					item.value,
					item.prior,
				]),
			)
			.sort(),
	};
}

// Runs `start` in the sandbox and gives the homes that it would leave, were it cut off at each write.
async function cutRun(s, start) {
	const home = s.path(".");
	const copies = join(dirname(home), "cuts");
	rmSync(copies, { recursive: true, force: true });
	mkdirSync(copies);
	return cutPoints(home, copies, start);
}

function putBack(s, folder) {
	copyHome(folder, s.path("."));
	// The lock names this process, which is still running.
	if (!s.exists(".creedify")) return;
	for (const name of readdirSync(s.path(".creedify"))) {
		if (name.startsWith("lock")) rmSync(s.path(".creedify", name));
	}
}

// Does `next` in each home that `start` leaves when it is cut off after any write, and gives their
// number.
export async function afterEachCut(s, start, next) {
	const folders = await cutRun(s, start);
	for (const folder of folders) {
		putBack(s, folder);
		await next();
	}
	return folders.length;
}

// Leaves the home as the first of `folders` in which an item has this status and `isSo` holds.
function putBackFirst(s, folders, wanted, isSo) {
	for (const folder of folders) {
		putBack(s, folder);
		const isWanted = s.exists(STATE)
			? items(s).some(({ status }) => status === wanted)
			: false;
		if (isWanted && isSo()) return;
	}
	assert.fail(`no home has an item that is ${wanted} in that state`);
}

// Leaves the home as `start` does when it is cut off with a change on record that it had yet to make.
// `isUnmade` says of a home whether what the change is about is still there.
export async function cutBeforeWrite(s, start, isUnmade) {
	const folders = await cutRun(s, start);
	putBackFirst(s, folders.toReversed(), "pending", isUnmade);
}

// Leaves the home as `start` does when it is cut off right after it took out what `isGone` asks about.
export async function cutAfterRemoval(s, start, isGone) {
	putBackFirst(s, await cutRun(s, start), "removing", isGone);
}

// Runs `argv` in the sandbox, cut off after any write, and gives the number of states it left.
export async function repeatAfterEachCut(s, argv) {
	const folders = await cutRun(s, () => runOk(s, argv));
	const whole = outcome(s);

	const wrong = [];
	for (const [index, folder] of folders.entries()) {
		putBack(s, folder);
		const run = await s.run(argv);
		try {
			assert.equal(run.code, 0, run.out);
			assert.deepEqual(outcome(s), whole);
		} catch (error) {
			wrong.push(`state ${index}: ${error.message.slice(0, 1500)}`);
		}
	}
	assert.equal(
		wrong.length,
		0,
		`${wrong.length} of ${folders.length}\n${wrong.slice(0, 4).join("\n")}`,
	);
	return folders.length;
}
