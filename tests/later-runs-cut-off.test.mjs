// A first install that stops after any of its writes is finished by running the command again.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { copyHome, cutPoints } from "./helpers/cut-points.mjs";
import { items, SETTINGS, STATE } from "./helpers/install.mjs";
import { runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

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

test("a first install cut off after any write is finished by the next run", async () => {
	const s = sandbox();
	s.write(SETTINGS, `{"effortLevel":"low","env":{"A":"1"}}`);
	const home = s.path(".");
	const copies = join(dirname(home), "cuts");
	mkdirSync(copies);
	const folders = await cutPoints(home, copies, () => runOk(s, ["--yes"]));
	assert.ok(folders.length > 20, `only ${folders.length} states`);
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
		const run = await s.run(["--yes"]);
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
});
