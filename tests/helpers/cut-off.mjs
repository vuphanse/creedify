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

// What the run left, without the times and the places of backups.
function outcome(s) {
	const { skillFolders, ...files } = s.contents();
	const kept = (rel) => !rel.startsWith(".creedify/") && !HALF_BUILT.test(rel);
	const state = s.json(STATE);
	return {
		files: Object.fromEntries(
			Object.entries(files).filter(([rel]) => kept(rel)),
		),
		folders: skillFolders.filter(([rel]) => kept(rel)),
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

// Runs `argv` in the sandbox, cut off after any write, and gives the number of states it left.
export async function repeatAfterEachCut(s, argv) {
	const home = s.path(".");
	const copies = join(dirname(home), "cuts");
	mkdirSync(copies);
	const folders = await cutPoints(home, copies, () => runOk(s, argv));
	const whole = outcome(s);

	const wrong = [];
	for (const [index, folder] of folders.entries()) {
		copyHome(folder, home);
		// The lock names this process, which is still running.
		if (s.exists(".creedify")) {
			for (const name of readdirSync(s.path(".creedify"))) {
				if (name.startsWith("lock")) rmSync(s.path(".creedify", name));
			}
		}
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
