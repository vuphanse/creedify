// Agents whose skills folders are one by a link and that do not have the same parts. The copy there is that
// of the latest part in the list that any of them has, and only the agents with that part have an item.
import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { basename } from "node:path";
import { test } from "node:test";
import { ofTheUser } from "./helpers/cut-off.mjs";
import { corpusSkill, items, skillId, STATE } from "./helpers/install.mjs";
import {
	addSkillPart,
	both,
	FOLDERS,
	installOn,
	itemsOf,
	linkCodex,
	LINKS,
	removePart,
	skillFile,
	UNEVEN,
} from "./helpers/linked-skills.mjs";
import { editState, runOk, sharedHome } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

const WIP = "writing-implementation-plans";
const SPECS = "shaping-specs";
const GENERAL = "general-skills";
const WHISPER = "ai-whisper";
const WIP_FILE = skillFile("claude", WIP);

const install = (s, part, agents) => installOn(s, part, agents, WIP);

function linkedBox(link = linkCodex) {
	const s = sandbox({ parts: "real" });
	link(s);
	return s;
}

// Whose copy the folder holds, and whose items there are, for the agents of the two parts.
function assertDue(s, { whisper = [], general = [] }) {
	const isWhisper = whisper.length > 0;
	const agents = isWhisper ? whisper : general;
	for (const agent of both) {
		const file = skillFile(agent, WIP);
		assert.equal(s.exists(file), agents.length > 0, agent);
		if (isWhisper) assert.match(s.read(file), /bundled with ai-whisper/);
		else if (agents.length) assert.equal(s.read(file), corpusSkill(s, WIP));
	}
	const owner = isWhisper ? [WHISPER, "bundle"] : [GENERAL, "corpus"];
	const found = s.exists(STATE) ? itemsOf(s, WIP) : [];
	assert.deepEqual(
		found.map((item) => [item.target, item.part, item.source, item.status]),
		agents.map((agent) => [agent, ...owner, "done"]),
	);
}

const without = (agents, gone) => agents.filter((id) => id !== gone);
const withThe = (agents, more) =>
	both.filter((id) => agents.includes(id) || id === more);

// What is run, by the agents that have general-skills and ai-whisper, and who has them then.
const WAYS = {
	"remove ai-whisper": (general) => ({
		run: [["remove", WHISPER, "--yes"]],
		has: { general },
	}),
	"remove general-skills": (general, whisper) => ({
		run: [["remove", GENERAL, "--yes"]],
		has: { whisper },
	}),
	"ai-whisper unticked with --targets": (general, whisper) => {
		const agent = whisper.at(-1);
		return {
			run: [["--targets", agent], { parts: [GENERAL] }],
			has: {
				whisper: without(whisper, agent),
				general: withThe(general, agent),
			},
		};
	},
	"an agent unticked for ai-whisper with --parts": (general, whisper) => {
		const rest = without(both, whisper[0]);
		return {
			run: [["--parts", WHISPER], { targets: rest }],
			has: { whisper: rest, general },
		};
	},
	"an agent unticked for everything": (general, whisper) => {
		const rest = without(both, whisper[0]);
		return {
			run: [[], { targets: rest }],
			has: { whisper: rest, general: rest },
		};
	},
};

for (const isGeneralFirst of [true, false]) {
	for (const [general, whisper] of UNEVEN) {
		const steps = [
			[GENERAL, general],
			[WHISPER, whisper],
		];
		if (!isGeneralFirst) steps.reverse();
		const shown = steps.map(([id, on]) => `${id} on ${on.join(" and ")}`);
		const home = sharedHome(
			() => sandbox({ parts: "real" }),
			async (s) => {
				linkCodex(s);
				const before = ofTheUser(s);
				for (const [id, on] of steps) await install(s, id, on);
				return before;
			},
		);
		test(`a shared skills folder with ${shown.join(", then ")}`, async (t) => {
			for (const [way, plan] of Object.entries(WAYS)) {
				await t.test(way, async () => {
					const { s, before } = await home();
					assertDue(s, { general, whisper });
					const { run, has } = plan(general, whisper);
					await runOk(s, ...run);
					assertDue(s, has);
					const again = await runOk(s, ...run);
					assert.deepEqual(again.plan?.changes ?? [], []);
					await runOk(s, ["remove", "--yes"]);
					assert.deepEqual(ofTheUser(s), before);
				});
			}
		});
	}
}

test("which way the link leads makes no difference", async () => {
	for (const link of Object.values(LINKS)) {
		for (const [general, whisper] of UNEVEN.slice(0, 2)) {
			const s = linkedBox(link);
			const before = ofTheUser(s);
			await install(s, WHISPER, whisper);
			await install(s, GENERAL, general);
			assertDue(s, { general, whisper });
			await runOk(s, ["--parts", WHISPER], { targets: general });
			assertDue(s, { general, whisper: general });
			await removePart(s, WHISPER);
			assertDue(s, { general });
			await runOk(s, ["remove", "--yes"]);
			assert.deepEqual(ofTheUser(s), before);
		}
	}
});

test("a third agent on the folder gets an item only with the part that supplies the skill", async () => {
	const s = sandbox({
		parts: "real",
		targets: ["claude", "codex", "antigravity"],
	});
	linkCodex(s);
	symlinkSync("../../.claude/skills", s.path(FOLDERS.antigravity));
	await install(s, GENERAL, ["codex"]);
	await install(s, WHISPER, ["claude", "antigravity"]);
	const owners = () => itemsOf(s, WIP).map((i) => `${i.target} ${i.part}`);
	assert.deepEqual(owners(), [`antigravity ${WHISPER}`, `claude ${WHISPER}`]);
	await removePart(s, WHISPER);
	assert.deepEqual(owners(), [`codex ${GENERAL}`]);
	assert.equal(s.read(skillFile("antigravity", WIP)), corpusSkill(s, WIP));
	await removePart(s, GENERAL);
	assert.deepEqual(s.skillFolders(), []);
});

test("a part alone keeps its skills when it moves to the other agent", async () => {
	const names = ["diagnosing-bugs", SPECS];
	for (const [from, to] of [both, both.toReversed()]) {
		const s = sandbox();
		linkCodex(s);
		const before = ofTheUser(s);
		await runOk(s, ["--parts", "fx-skills", "--targets", from, "--yes"]);
		const held = s.snapshot(names);

		const run = await runOk(s, [], { targets: [to] });
		const { shown } = run.asked.find(({ type }) => type === "confirm");
		for (const name of names) {
			assert.match(
				shown,
				new RegExp(`${to}/skills/${name}: .*nothing is copied`),
			);
			assert.match(
				run.out,
				new RegExp(`kept the skill .*${to}/skills/${name}`),
			);
		}
		// The very same files: nothing was deleted and copied again.
		assert.deepEqual(s.snapshot(names), held);
		const found = items(s, "skill").map((item) => [
			basename(item.location),
			item.target,
			item.status,
		]);
		assert.deepEqual(
			found.sort(),
			names.map((name) => [name, to, "done"]),
		);
		assert.deepEqual(s.json(STATE).parts["fx-skills"].targets, [to]);
		const again = await runOk(s, [], { targets: [to] });
		assert.deepEqual(again.plan.changes, []);
		await runOk(s, ["remove", "--yes"]);
		assert.deepEqual(ofTheUser(s), before);
	}
});

test("an extra part gives a skill back to the part of the other agent", async () => {
	for (const text of [undefined, "of the extra part\n"]) {
		for (const isExtraFirst of [true, false]) {
			for (const [own, on] of UNEVEN.slice(0, 3)) {
				const s = sandbox();
				linkCodex(s);
				const part = { id: "my-extra", name: SPECS, text, isExtra: true };
				const folder = addSkillPart(s, part);
				const steps = [
					["--parts", "fx-skills", "--targets", own.join(), "--yes"],
					[...folder, "--parts", "my-extra", "--targets", on.join(), "--yes"],
				];
				for (const argv of isExtraFirst ? steps.reverse() : steps) {
					await runOk(s, argv);
				}
				const owners = () =>
					itemsOf(s, SPECS).map((i) => `${i.target} ${i.part}`);
				assert.deepEqual(
					owners(),
					on.map((agent) => `${agent} my-extra`),
				);
				const file = skillFile("claude", SPECS);
				assert.equal(s.read(file), text ?? corpusSkill(s, SPECS));
				await removePart(s, "my-extra");
				assert.deepEqual(
					owners(),
					own.map((agent) => `${agent} fx-skills`),
				);
				assert.equal(s.read(file), corpusSkill(s, SPECS));
			}
		}
	}
});

test("a skill that no part can give back offline is named with what brings it back", async () => {
	const part = { id: "my-extra", name: WIP, text: "own\n", isExtra: true };
	const installExtra = (s) =>
		runOk(s, [
			...addSkillPart(s, part),
			...["--parts", "my-extra", "--targets", "claude", "--yes"],
		]);
	for (const isLinked of [true, false]) {
		const s = sandbox({ parts: "real" });
		if (isLinked) linkCodex(s);
		await install(s, WHISPER, ["claude"]);
		await installExtra(s);
		assert.equal(s.read(WIP_FILE), "own\n");
		const { out } = await removePart(s, "my-extra");
		assert.ok(!s.exists(WIP_FILE));
		assert.match(
			out,
			new RegExp(`deleted the skill .*${WIP}; .*the next \\./install\\.sh`),
		);
		await runOk(s, ["--yes"]);
		assert.match(s.read(WIP_FILE), /bundled with ai-whisper/);
	}

	// With nothing else installed that could have it, there is nothing to say.
	const alone = sandbox({ parts: "real" });
	await installExtra(alone);
	const { out } = await removePart(alone, "my-extra");
	assert.match(out, new RegExp(`deleted the skill .*${WIP}`));
	assert.doesNotMatch(out, /the next \.\/install\.sh/);
});

test("a part that is skipped names no skill that the folder has from the other agent's part", async () => {
	const s = sandbox();
	linkCodex(s);
	for (const id of ["early", "late"]) addSkillPart(s, { id, name: SPECS });
	await installOn(s, "early", ["claude"], SPECS);
	await installOn(s, "late", ["codex"], SPECS);
	s.editPart("early", (part) => {
		part.needs = [{ command: "no-such-command", hint: "there is none" }];
		part.skills.push({ from: "corpus", name: "diagnosing-bugs" });
	});
	const argv = ["--parts", "early", "--targets", "claude", "--yes"];
	const { out } = await s.run(argv);
	assert.match(out, /skills not installed: diagnosing-bugs$/m);
});

test("an edited copy stays, whichever agent's part comes or goes", async () => {
	for (const [general, whisper] of UNEVEN) {
		const s = linkedBox();
		await install(s, GENERAL, general);
		s.write(WIP_FILE, "edited\n");
		const before = itemsOf(s, WIP);
		const run = await runOk(s, [
			...["--parts", WHISPER, "--targets", whisper.join(), "--yes"],
		]);
		assert.match(run.out, new RegExp(`${WIP}: you edited it`));
		assert.equal(s.read(WIP_FILE), "edited\n");
		assert.deepEqual(itemsOf(s, WIP), before);

		await install(s, WHISPER, whisper);
		assertDue(s, { general, whisper });
		s.write(WIP_FILE, "edited\n");
		const gone = await removePart(s, WHISPER);
		assert.match(gone.out, new RegExp(`${WIP}: you edited it`));
		assert.equal(s.read(WIP_FILE), "edited\n");
		assert.deepEqual(itemsOf(s, WIP), []);
	}
});

test("a skill on no record is asked about before a part of either agent replaces it", async () => {
	const skip = { [skillId(WIP)]: "skip", [skillId(WIP, "codex")]: "skip" };
	for (const [general, whisper] of UNEVEN.slice(0, 2)) {
		const s = linkedBox();
		s.write(WIP_FILE, "mine\n");
		for (const [id, on] of [
			[GENERAL, general],
			[WHISPER, whisper],
		]) {
			const argv = ["--parts", id, "--targets", on.join()];
			await runOk(s, [...argv, "--yes"]);
			const run = await runOk(s, argv, skip);
			assert.ok(run.asked.some(({ type }) => type === "skill"));
			assert.equal(s.read(WIP_FILE), "mine\n");
			assert.deepEqual(itemsOf(s, WIP), []);
		}
		await removePart(s, WHISPER);
		assert.equal(s.read(WIP_FILE), "mine\n");
	}
});

test("a record with an item for an agent without the part is read as it is", async () => {
	for (const had of [undefined, "mine\n"]) {
		const s = linkedBox();
		if (had) s.write(WIP_FILE, had);
		const before = ofTheUser(s);
		await install(s, GENERAL, ["claude"]);
		await install(s, WHISPER, ["codex"]);
		// As an install wrote it before.
		editState(s, (record) => {
			const item = record.items.find(({ location }) => location.endsWith(WIP));
			const location = `${FOLDERS.claude}/${WIP}`;
			record.items.push({ ...item, target: "claude", location });
		});
		const count = items(s).length;
		for (const [id, agent] of [
			[WHISPER, "codex"],
			[GENERAL, "claude"],
		]) {
			const { plan } = await install(s, id, [agent]);
			assert.deepEqual(plan.changes, []);
			assert.equal(items(s).length, count);
		}
		await removePart(s, WHISPER);
		assertDue(s, { general: ["claude"] });
		await runOk(s, ["remove", "--yes"]);
		assert.deepEqual(ofTheUser(s), before);
	}
});
