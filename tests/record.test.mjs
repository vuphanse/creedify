import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	linkSync,
	readdirSync,
	rmSync,
	statSync,
} from "node:fs";
import { test } from "node:test";
import {
	LockError,
	openRecord,
	RecordChangedError,
	RecordError,
	reopenRecord,
	withLock,
} from "../src/record.mjs";
import { moduleUrl, startModule } from "./helpers/module-child.mjs";
import { sandbox } from "./helpers/sandbox.mjs";
import { repoRoot } from "./helpers/test-paths.mjs";

const STATE = ".creedify/state.json";
const LOCK = ".creedify/lock";
const GUARD = ".creedify/lock.takeover";

function box() {
	const s = sandbox();
	return { s, ctx: s.context() };
}

const item = (given) => ({
	kind: "key",
	target: "claude",
	location: JSON.stringify([".claude/settings.json", "effortLevel"]),
	part: "working-setup",
	value: "xhigh",
	prior: { present: false },
	origin: "added",
	status: "pending",
	...given,
});

const modeOf = (s, rel) => statSync(s.path(rel)).mode & 0o777;
const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid;

test("an item is on disk as pending before its change", () => {
	const { ctx } = box();
	const store = openRecord(ctx);
	const before = { present: true, value: "low" };
	store.begin(item({ prior: before, before, status: "done" }));
	const [pending] = openRecord(ctx).data.items;
	assert.equal(pending.status, "pending");
	assert.deepEqual(pending.prior, before);
	assert.deepEqual(pending.before, before);
	store.finish(item());
	const [done] = openRecord(ctx).data.items;
	assert.equal(done.status, "done");
	assert.ok(!("before" in done));
	assert.deepEqual(done.prior, before);
});

test("beginning a recorded item again keeps what the user had and its origin", () => {
	const { ctx } = box();
	const first = item({ separator: "\n" });
	const store = openRecord(ctx);
	store.begin(first);
	store.finish(first);
	const before = { present: true, value: "xhigh" };
	const prior = { present: true, value: "other" };
	store.begin(
		item({ value: "max", prior, before, origin: "already-there", part: "x" }),
	);
	const { items } = openRecord(ctx).data;
	assert.deepEqual(items, [
		{ ...first, value: "max", part: "x", before, status: "pending" },
	]);
	store.begin(item({ value: "max" }));
	assert.ok(!("before" in openRecord(ctx).data.items[0]));
});

test("items differ by kind, target and location, and removal is on disk at once", () => {
	const { ctx } = box();
	const store = openRecord(ctx);
	const items = [
		item(),
		item({ kind: "list" }),
		item({ target: "codex" }),
		item({ location: "other" }),
	];
	for (const each of items) store.begin(each);
	assert.equal(openRecord(ctx).data.items.length, 4);
	store.startRemoval(items[1]);
	assert.deepEqual(
		openRecord(ctx).data.items.map((each) => each.status),
		["pending", "removing", "pending", "pending"],
	);
	store.drop(items[2]);
	assert.deepEqual(
		openRecord(ctx).data.items.map((each) => each.location),
		[items[0].location, items[1].location, "other"],
	);
	store.drop(items[2]);
	assert.throws(() => store.finish(items[2]), /not in the record/);
	assert.throws(() => store.startRemoval(items[2]), /not in the record/);
});

test("commands are on disk with their time", () => {
	const s = sandbox();
	const ctx = s.context({ now: () => new Date("2026-01-02T03:04:05.006Z") });
	openRecord(ctx).command("ai-cortex", ["npm", "install", "-g", "x"]);
	assert.deepEqual(openRecord(ctx).data.commands, [
		{
			at: "2026-01-02T03:04:05.006Z",
			part: "ai-cortex",
			argv: ["npm", "install", "-g", "x"],
		},
	]);
});

test("prior distinguishes absent from null", () => {
	const { ctx } = box();
	const store = openRecord(ctx);
	store.begin(item({ location: "absent", prior: { present: false } }));
	store.begin(
		item({ location: "null", prior: { present: true, value: null } }),
	);
	store.save();
	assert.deepEqual(
		openRecord(ctx).data.items.map((each) => each.prior),
		[{ present: false }, { present: true, value: null }],
	);
});

test("reading a record that is not there creates nothing", () => {
	const { s, ctx } = box();
	const before = s.snapshot();
	const store = openRecord(ctx);
	assert.equal(store.exists, false);
	assert.deepEqual(store.data, {
		version: 1,
		corpusCommit: null,
		knownParts: [],
		link: null,
		parts: {},
		files: {},
		items: [],
		kept: [],
		commands: [],
	});
	assert.deepEqual(s.snapshot(), before);
	store.save();
	assert.equal(store.exists, true);
	assert.equal(openRecord(ctx).exists, true);
});

test("the record is written atomically with mode 0600 in a 0700 folder", () => {
	const { s, ctx } = box();
	const store = openRecord(ctx);
	const mask = process.umask(0o277);
	try {
		store.save();
	} finally {
		process.umask(mask);
	}
	assert.equal(modeOf(s, ".creedify"), 0o700);
	assert.equal(modeOf(s, STATE), 0o600);
	chmodSync(s.path(".creedify"), 0o755);
	chmodSync(s.path(STATE), 0o644);
	// Writing in place would change the second name of the old file as well.
	linkSync(s.path(STATE), s.path("old"));
	const old = s.read("old");
	store.data.knownParts.push("one");
	store.save();
	assert.equal(s.read("old"), old);
	assert.deepEqual(s.json(STATE).knownParts, ["one"]);
	assert.equal(modeOf(s, ".creedify"), 0o700);
	assert.equal(modeOf(s, STATE), 0o600);
	assert.deepEqual(readdirSync(s.path(".creedify")), ["state.json"]);
});

test("a record that cannot be understood stops the run and stays as it is", () => {
	const { s, ctx } = box();
	for (const [text, problem] of [
		["{", /is not valid JSON/],
		["", /is not valid JSON/],
		["null", /version/],
		[`{"version":2,"items":[]}`, /version/],
		[`{"version":1}`, /is damaged/],
		[Buffer.from([0x22, 0xff, 0x22]), /is not UTF-8 text/],
	]) {
		s.write(STATE, text);
		const before = s.snapshot();
		assert.throws(
			() => openRecord(ctx),
			(error) =>
				error instanceof RecordError &&
				error.message.startsWith(`~/${STATE}`) &&
				problem.test(error.message) &&
				!error.message.includes(s.home),
		);
		assert.deepEqual(s.snapshot(), before);
	}
});

test("the record read under the lock must be the one the plan was made from", async () => {
	const { s, ctx } = box();
	const refused = async (planned) => {
		const before = s.snapshot([".claude", "state.json"]);
		await assert.rejects(
			withLock(ctx, () => {
				const store = reopenRecord(ctx, planned);
				store.begin(item());
			}),
			(error) =>
				error instanceof RecordChangedError && error.message.includes(STATE),
		);
		assert.deepEqual(s.snapshot([".claude", "state.json"]), before);
	};

	const noRecord = openRecord(ctx);
	openRecord(ctx).save();
	await refused(noRecord);

	const planned = openRecord(ctx);
	openRecord(ctx).begin(item({ location: "other" }));
	await refused(planned);

	const vanished = openRecord(ctx);
	rmSync(s.path(STATE));
	await refused(vanished);

	const unchanged = openRecord(ctx);
	unchanged.data.knownParts.push("only in memory");
	assert.deepEqual(reopenRecord(ctx, unchanged).data.knownParts, []);
	unchanged.save();
	reopenRecord(ctx, unchanged);
});

test("a second run is refused while the lock is held, and a dead process's lock is taken over", async () => {
	const { s, ctx } = box();
	let ran = false;
	const second = () => withLock(ctx, () => (ran = true));
	const heldBy = (pid) => (error) =>
		error instanceof LockError &&
		error.message.includes(String(pid)) &&
		error.message.includes(`~/${LOCK}`) &&
		!error.message.includes(s.home);

	const result = await withLock(ctx, async () => {
		assert.equal(s.read(LOCK), String(process.pid));
		await assert.rejects(second(), heldBy(process.pid));
		assert.equal(s.read(LOCK), String(process.pid));
		return "done";
	});
	assert.equal(result, "done");
	assert.equal(ran, false);
	assert.deepEqual(readdirSync(s.path(".creedify")), []);
	assert.equal(modeOf(s, ".creedify"), 0o700);

	for (const stale of [String(deadPid()), "", "not a number", "0", "-1"]) {
		ran = false;
		s.write(LOCK, stale);
		await second();
		assert.ok(ran, `lock holding '${stale}'`);
		assert.deepEqual(readdirSync(s.path(".creedify")), []);
	}
});

test("only one run takes over a dead process's lock", async () => {
	const { s, ctx } = box();
	s.write(LOCK, String(deadPid()));
	// The parent of this process stands for another run that is alive.
	s.write(GUARD, String(process.ppid));
	await assert.rejects(
		withLock(ctx, () => assert.fail("ran")),
		LockError,
	);
	s.write(GUARD, String(deadPid()));
	await withLock(ctx, () => {});
	assert.deepEqual(readdirSync(s.path(".creedify")), []);
});

test("a second name of the lock left by a killed run does not change it", async () => {
	const { s, ctx } = box();
	s.write(LOCK, String(process.ppid));
	linkSync(s.path(LOCK), s.path(`${LOCK}.${process.pid}`));
	await assert.rejects(
		withLock(ctx, () => assert.fail("ran")),
		LockError,
	);
	assert.equal(s.read(LOCK), String(process.ppid));
});

test("the lock is released when the work fails, and only by its holder", async () => {
	const { s, ctx } = box();
	await assert.rejects(
		withLock(ctx, () => {
			throw new Error("failed work");
		}),
		/failed work/,
	);
	assert.ok(!existsSync(s.path(LOCK)));
	await withLock(ctx, () => s.write(LOCK, String(process.ppid)));
	assert.equal(s.read(LOCK), String(process.ppid));
});

test("the lock is released when the process is stopped or crashes", async () => {
	const { s } = box();
	const holding = (work) =>
		startModule(`
			import { createContext } from "${moduleUrl("src/context.mjs")}";
			import { withLock } from "${moduleUrl("src/record.mjs")}";
			const ctx = createContext(${JSON.stringify({ home: s.home, env: {}, repoRoot })});
			await withLock(ctx, async () => {
				console.log("held");
				${work}
			});
		`);
	const wait = `setInterval(() => {}, 1000); await new Promise(() => {});`;
	for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
		const { child, done, firstLine } = holding(wait);
		await firstLine;
		assert.equal(s.read(LOCK), String(child.pid));
		child.kill(signal);
		await done;
		assert.ok(!existsSync(s.path(LOCK)), signal);
	}
	for (const work of [
		`process.exit(3);`,
		`setImmediate(() => { throw new Error("crash"); }); ${wait}`,
	]) {
		await holding(work).done;
		assert.ok(!existsSync(s.path(LOCK)), work);
	}
});
