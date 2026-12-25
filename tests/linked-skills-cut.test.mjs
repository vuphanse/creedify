// A skill that goes from one part to another, or from one agent to the other, in a skills folder that two
// agents share by a link: cut off after any write, it is finished by the same command and undone by others.
import assert from "node:assert/strict";
import { test } from "node:test";
import { afterEachCut, ofTheUser } from "./helpers/cut-off.mjs";
import { corpusSkill, STATE } from "./helpers/install.mjs";
import {
	addSkillPart,
	both,
	installOn,
	itemsOf,
	linkCodex,
	linkLater,
	removePart,
	skillFile,
} from "./helpers/linked-skills.mjs";
import { runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

const SPECS = "shaping-specs";
const FILE = skillFile("claude", SPECS);
const OWN = "of the late part\n";
const CLAUDE = ["claude"];
const CODEX = ["codex"];

const install = (s, part, agents) => installOn(s, part, agents, SPECS);
// Takes an agent off a part, which goes to the others that are named.
const move = (s, part, agents) =>
	runOk(s, ["--parts", part], {
		targets: agents,
		[`skill:${agents[0]}:.${agents[0]}/skills/${SPECS}`]: "replace",
	});

// What the user had in the folder under the name of the skill.
const HAD = {
	nothing: () => undefined,
	"a skill of the user's": () => "mine\n",
	"the late part's copy": () => OWN,
	"the corpus copy": (s) => corpusSkill(s, SPECS),
};

// Two parts with the same skill: the early one has it from the corpus, the late one a copy of its own.
// With `isSame` the late one has the corpus copy too.
function boxWith(had, isSame) {
	const s = sandbox();
	linkCodex(s);
	addSkillPart(s, { id: "early", name: SPECS });
	addSkillPart(s, { id: "late", name: SPECS, text: isSame ? undefined : OWN });
	const text = HAD[had](s);
	if (text !== undefined) s.write(FILE, text);
	return { s, before: ofTheUser(s) };
}

const owners = (s) =>
	s.exists(STATE)
		? itemsOf(s, SPECS).map(
				({ target, part, status }) => `${target} ${part} ${status}`,
			)
		: [];

function assertDue(s, { late = [], early = [], isSame }) {
	const [part, agents] = late.length ? ["late", late] : ["early", early];
	const isOwn = part === "late" && !isSame;
	assert.equal(s.read(FILE), isOwn ? OWN : corpusSkill(s, SPECS));
	assert.deepEqual(
		owners(s),
		agents.map((agent) => `${agent} ${part} done`),
	);
}

const removeAll = (s) => runOk(s, ["remove", "--yes"]);

// By what was installed in turn, what is cut off, and who has the parts once that is done.
const CHANGES = [
	{
		how: "the late part goes from the agent without the early one",
		steps: [
			["late", CODEX],
			["early", CLAUDE],
		],
		act: (s) => removePart(s, "late"),
		has: { early: CLAUDE },
	},
	{
		how: "the late part goes from both agents, of which one has the early one",
		steps: [
			["early", CLAUDE],
			["late", both],
		],
		act: (s) => removePart(s, "late"),
		has: { early: CLAUDE },
	},
	{
		how: "the late part goes from one agent, and both have the early one",
		steps: [
			["early", both],
			["late", CODEX],
		],
		act: (s) => removePart(s, "late"),
		has: { early: both },
	},
	{
		how: "the late part moves to the agent with the early one",
		steps: [
			["early", CLAUDE],
			["late", CODEX],
		],
		act: (s) => move(s, "late", CLAUDE),
		has: { late: CLAUDE, early: CLAUDE },
	},
	{
		how: "the late part comes to the agent without the early one",
		steps: [["early", CLAUDE]],
		act: (s) => install(s, "late", CODEX),
		has: { late: CODEX, early: CLAUDE },
	},
	{
		how: "the late part comes to one of the agents with the early one",
		steps: [["early", both]],
		act: (s) => install(s, "late", CLAUDE),
		has: { late: CLAUDE, early: both },
	},
	{
		how: "the late part comes to the other agent with the same copy",
		steps: [["early", CLAUDE]],
		act: (s) => install(s, "late", CODEX),
		has: { late: CODEX, early: CLAUDE, isSame: true },
	},
	{
		how: "the early part moves alone, with a newer copy",
		steps: [["early", CLAUDE]],
		act: (s) => move(s, "early", CODEX),
		has: { early: CODEX },
		isNewer: true,
	},
];

for (const { how, steps, act, has, isNewer } of CHANGES) {
	test(`where ${how}`, async (t) => {
		for (const had of Object.keys(HAD)) {
			const start = async () => {
				const { s, before } = boxWith(had, has.isSame);
				for (const [id, on] of steps) await install(s, id, on);
				const priors = itemsOf(s, SPECS).map(({ prior }) => prior.present);
				assert.ok(priors.every((present) => present === (had !== "nothing")));
				if (isNewer) s.corpus.commit(SPECS, { "SKILL.md": "newer\n" });
				return { s, before };
			};
			await t.test(`the same command finishes it, from ${had}`, async () => {
				const { s, before } = await start();
				const states = await afterEachCut(
					s,
					() => act(s),
					async () => {
						await act(s);
						assertDue(s, has);
						await removeAll(s);
						assert.deepEqual(ofTheUser(s), before);
					},
				);
				assert.ok(states > 5, `only ${states} states`);
			});
			await t.test(`a full remove undoes it, from ${had}`, async () => {
				const { s, before } = await start();
				await afterEachCut(
					s,
					() => act(s),
					async () => {
						await removeAll(s);
						assert.deepEqual(ofTheUser(s), before);
					},
				);
			});
			if (!["nothing", "a skill of the user's"].includes(had)) continue;
			await t.test(`an edit since then stays, from ${had}`, async () => {
				const { s } = await start();
				await afterEachCut(
					s,
					() => act(s),
					async () => {
						s.write(FILE, "edited\n");
						await s.run(["--parts", "early,late", "--yes"]);
						assert.equal(s.read(FILE), "edited\n");
						await removeAll(s);
						assert.equal(s.read(FILE), "edited\n");
					},
				);
			});
		}
	});
}

test("a part that was cut off while it took the skill over gives it back when it is removed", async () => {
	for (const had of Object.keys(HAD)) {
		for (const [early, late] of [
			[CLAUDE, CODEX],
			[both, CLAUDE],
		]) {
			const { s, before } = boxWith(had);
			await install(s, "early", early);
			await afterEachCut(
				s,
				() => install(s, "late", late),
				async () => {
					// Cut off between the old cached skills and the new ones, there is no copy to give back offline.
					const hasCopies = s.exists(".creedify/cache/ai-skills/skills");
					await s.run(["remove", "late", "--yes"]);
					if (!hasCopies) await install(s, "early", early);
					assertDue(s, { early });
					await removeAll(s);
					assert.deepEqual(ofTheUser(s), before);
				},
			);
		}
	}
});

test("a part whose install was cut off can be unticked, without a question", async () => {
	for (const had of Object.keys(HAD)) {
		for (const [early, late] of [
			[CLAUDE, CODEX],
			[both, CODEX],
			[CODEX, both],
		]) {
			const { s, before } = boxWith(had);
			await install(s, "early", early);
			await afterEachCut(
				s,
				() => install(s, "late", late),
				async () => {
					await runOk(s, [], { parts: ["early"], targets: both });
					assertDue(s, { early: both });
					await removeAll(s);
					assert.deepEqual(ofTheUser(s), before);
				},
			);
		}
	}
});

// The folders become one only after the installs. What the user had in the one that stays comes back.
for (const { how, act, has } of [
	{
		how: "the late part goes",
		act: (s) => removePart(s, "late"),
		has: { early: CLAUDE },
	},
	{
		how: "the late part is unticked",
		act: (s) => runOk(s, [], { parts: ["early"], targets: both }),
		has: { early: both },
	},
	{
		how: "the late part is installed again",
		act: (s) => runOk(s, ["--parts", "late", "--targets", "codex"], {}),
		has: { late: CODEX },
	},
]) {
	for (const kept of both) {
		test(`after a later link, where ${how} and the folder of ${kept} stays`, async () => {
			for (const isRepeated of [true, false]) {
				const s = sandbox();
				addSkillPart(s, { id: "early", name: SPECS });
				addSkillPart(s, { id: "late", name: SPECS, text: OWN });
				for (const agent of both) s.write(skillFile(agent, SPECS), agent);
				await install(s, "early", CLAUDE);
				await install(s, "late", CODEX);
				linkLater(s, kept);
				await afterEachCut(
					s,
					() => act(s),
					async () => {
						if (isRepeated) {
							await act(s);
							assertDue(s, has);
						}
						await removeAll(s);
						assert.equal(s.read(FILE), kept);
					},
				);
			}
		});
	}
}

test("the part that was to give the skill up can go while that is cut off", async () => {
	for (const had of Object.keys(HAD)) {
		const { s, before } = boxWith(had);
		await install(s, "early", CLAUDE);
		await afterEachCut(
			s,
			() => install(s, "late", CODEX),
			async () => {
				await removePart(s, "early");
				await install(s, "late", CODEX);
				assertDue(s, { late: CODEX });
				await removeAll(s);
				assert.deepEqual(ofTheUser(s), before);
			},
		);
	}
});
