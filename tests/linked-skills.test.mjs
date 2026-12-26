// Agents whose skills folders are one by a link and that do not have the same parts. The copy there is that
// of the latest part in the list that any of them has, and only the agents with that part have an item.
import assert from "node:assert/strict";
import { readFileSync, symlinkSync } from "node:fs";
import { basename, dirname, relative } from "node:path";
import { test } from "node:test";
import { ofTheUser } from "./helpers/cut-off.mjs";
import { corpusSkill, items, skillId, STATE } from "./helpers/install.mjs";
import {
	addSkillPart,
	BEHIND,
	both,
	FOLDERS,
	installOn,
	itemsOf,
	linkCodex,
	linkLater,
	LINKS,
	otherOf,
	removePart,
	skillFile,
	UNEVEN,
} from "./helpers/linked-skills.mjs";
import {
	editState,
	OURS_EVERYWHERE,
	runOk,
	sharedHome,
} from "./helpers/remove.mjs";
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

test("a part can be unticked after two folders became one, without a question about its skill", async () => {
	for (const [general, whisper] of [
		[both, ["codex"]],
		[both, ["claude"]],
		[["claude"], ["codex"]],
		[["codex"], ["claude"]],
	]) {
		const s = sandbox({ parts: "real" });
		await install(s, GENERAL, general);
		await install(s, WHISPER, whisper);
		linkLater(s, whisper[0]);
		assert.match(s.read(WIP_FILE), /bundled with ai-whisper/);

		// Its other skills can have gone with the folder that became a link, which is asked about.
		const untick = new Proxy(
			{ parts: [GENERAL], targets: both },
			{ get: (answers, id) => answers[id] ?? OURS_EVERYWHERE[id] },
		);
		const run = await runOk(s, [], untick);
		const about = run.asked.filter(({ id }) => id?.endsWith(WIP));
		assert.deepEqual(about, []);
		assert.doesNotMatch(run.out, /you edited|Failed/);
		assertDue(s, { general: both });
		assert.ok(s.exists(skillFile("claude", "mobile-design")));
		const again = await runOk(s, [], untick);
		assert.deepEqual(again.plan.changes, []);
		await runOk(s, ["remove", "--yes"]);
		assert.deepEqual(s.skillFolders(), []);
	}
});

// Two small parts with one skill, of which the late one has a copy of its own. The user had another skill
// of that name in the folder of each of these agents.
const LATE_COPY = "of the late part\n";
const mineOf = (agent) => `mine, for ${agent}\n`;
const SPECS_FILE = skillFile("claude", SPECS);

// `behind` says of an agent how its skills folder is behind a link from the start.
async function linkedLater({ early, late, kept, had, behind = {} }) {
	const s = sandbox();
	for (const [agent, how] of Object.entries(behind)) BEHIND[how](s, agent);
	addSkillPart(s, { id: "early", name: SPECS });
	addSkillPart(s, { id: "late", name: SPECS, text: LATE_COPY });
	for (const agent of had) s.write(skillFile(agent, SPECS), mineOf(agent));
	await installOn(s, "early", early, SPECS);
	await installOn(s, "late", late, SPECS);
	linkLater(s, kept);
	return s;
}

const specsAt = (s) => (s.exists(SPECS_FILE) ? s.read(SPECS_FILE) : undefined);

test("a skill edited after two folders became one is replaced only after a yes", async () => {
	const untick = { parts: ["early"], targets: both };
	const id = `skill:claude:${FOLDERS.claude}/${SPECS}`;
	for (const early of [["claude"], both]) {
		for (const answers of [["skip", "replace"], ["replace"]]) {
			const how = { early, late: ["codex"], kept: "codex", had: ["codex"] };
			const s = await linkedLater(how);
			s.write(SPECS_FILE, "edited\n");
			for (const answer of answers) {
				const run = await runOk(s, [], { ...untick, [id]: answer });
				assert.ok(run.asked.some((question) => question.id === id));
				const due = answer === "skip" ? "edited\n" : corpusSkill(s, SPECS);
				assert.equal(specsAt(s), due);
			}
			await runOk(s, ["remove", "--yes"]);
			assert.equal(specsAt(s), mineOf("codex"), JSON.stringify(how));
		}
	}
});

test("both agents are on record for a part that comes to both after two folders became one", async () => {
	for (const [early, late] of UNEVEN) {
		for (const kept of both) {
			const how = { early, late, kept, had: [] };
			const s = await linkedLater(how);
			const update = { parts: ["early", "late"], targets: both };
			await runOk(s, [], update);
			assert.equal(specsAt(s), LATE_COPY);
			assert.deepEqual(
				itemsOf(s, SPECS).map(({ target, part }) => [target, part]),
				both.map((agent) => [agent, "late"]),
				JSON.stringify(how),
			);
			const again = await runOk(s, [], update);
			assert.deepEqual(again.plan.changes, []);
		}
	}
});

// What is done between the link and the full removal, by the agents of the two parts.
const LATER_WAYS = {
	nothing: () => undefined,
	"the late part again": ({ late }) => [
		["--parts", "late", "--targets", late.join()],
		{},
	],
	"both parts on both": () => [[], { parts: ["early", "late"], targets: both }],
	"remove the late part": () => [["remove", "late", "--yes"]],
	"remove the early part": () => [["remove", "early", "--yes"]],
	"the late part unticked": () => [[], { parts: ["early"], targets: both }],
	"one agent unticked": ({ kept }) => [
		[],
		{ parts: ["early", "late"], targets: [otherOf(kept)] },
	],
	"the other agent unticked": ({ kept }) => [
		[],
		{ parts: ["early", "late"], targets: [kept] },
	],
};

for (const kept of both) {
	test(`the user's skill in the folder of ${kept} comes back after the other folder became a link to it`, async (t) => {
		for (const [way, run] of Object.entries(LATER_WAYS)) {
			await t.test(way, async () => {
				const gone = [otherOf(kept)];
				const inBoth = UNEVEN.map((on) => [...on, both]);
				const inGone = UNEVEN.slice(0, 2).map((on) => [...on, gone]);
				for (const [early, late, had] of [...inBoth, ...inGone]) {
					const how = { early, late, kept, had };
					const s = await linkedLater(how);
					const args = run(how);
					if (args) await runOk(s, ...args);
					await runOk(s, ["remove", "--yes"]);
					const due = had.includes(kept) ? mineOf(kept) : undefined;
					assert.equal(specsAt(s), due, JSON.stringify(how));
				}
			});
		}
	});
}

// Where the path of an agent has a link in it from the start, it does not tell which of the two folders is
// the one that stayed.
for (const agent of both) {
	for (const how of Object.keys(BEHIND)) {
		test(`the user's skill comes back in the folder that stays, where from the start of ${agent} ${how}`, async () => {
			for (const kept of both) {
				const gone = [otherOf(kept)];
				for (const [[early, late], had, way] of [
					[UNEVEN[0], both, "nothing"],
					[UNEVEN[1], both, "remove the late part"],
					[UNEVEN[4], both, "the late part unticked"],
					[UNEVEN[0], gone, "remove the late part"],
				]) {
					const box = { early, late, kept, had, behind: { [agent]: how } };
					const s = await linkedLater(box);
					const args = LATER_WAYS[way](box);
					if (args) await runOk(s, ...args);
					await runOk(s, ["remove", "--yes"]);
					const due = had.includes(kept) ? mineOf(kept) : undefined;
					assert.equal(specsAt(s), due, `${way} ${JSON.stringify(box)}`);
				}
			}
		});
	}
}

test("the shipped parts give back the user's skill of the folder that stays", async () => {
	for (const [agent, how] of both.flatMap((id) =>
		Object.keys(BEHIND).map((each) => [id, each]),
	)) {
		for (const kept of both) {
			const s = sandbox({ parts: "real" });
			BEHIND[how](s, agent);
			for (const id of both) s.write(skillFile(id, SPECS), mineOf(id));
			await installOn(s, GENERAL, both, SPECS);
			linkLater(s, kept);
			const { out } = await runOk(s, ["remove", "--yes"]);
			assert.equal(specsAt(s), mineOf(kept), `${agent} ${how}, ${kept}`);
			const other = s
				.backupCopiesOf("SKILL.md")
				.find((file) => readFileSync(file, "utf8") === mineOf(otherOf(kept)));
			assert.ok(out.includes(`~/${relative(s.home, dirname(other))}`), out);
		}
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
