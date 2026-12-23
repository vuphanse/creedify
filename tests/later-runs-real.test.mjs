// Every part as shipped, run a second time over a home in which the user had values of their own.
import assert from "node:assert/strict";
import { test } from "node:test";
import { conflictingValues, runOk } from "./helpers/remove.mjs";
import { livedInHome, realSandbox } from "./helpers/lived-in.mjs";

test("an unchanged later run of every part writes nothing", async () => {
	const s = conflictingValues(livedInHome(realSandbox()));
	// Keeps theirs everywhere, which is remembered, and leaves their own skills.
	await runOk(s, ["--yes"]);
	const before = s.snapshot();

	const unattended = await runOk(s, ["--yes"]);
	assert.deepEqual(unattended.plan.changes, []);
	assert.deepEqual(s.snapshot(), before);

	const skills = new Proxy(
		{},
		{ get: (_, id) => (String(id).startsWith("skill:") ? "skip" : undefined) },
	);
	const asked = await runOk(s, [], skills);
	assert.deepEqual(asked.plan.changes, []);
	// A skipped skill is the one thing asked about again.
	assert.deepEqual(
		asked.asked.filter((a) => !["checklist", "skill"].includes(a.type)),
		[],
	);
	assert.match(asked.out, /kept earlier/);
	assert.deepEqual(s.snapshot(), before);
});
