// A skill that three parts have is due from the last of them in the list that is installed. While that one
// cannot give its copy, no earlier part takes its place, and the report says what brings the skill back.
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
	removePart,
	skillFile,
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
const EXTRA = "my-extra";
const CLAUDE = ["claude"];
const CODEX = ["codex"];
const FILE = skillFile("claude", WIP);

const at = (s, agent, name = WIP) => {
	const file = skillFile(agent, name);
	return s.exists(file) ? s.read(file) : undefined;
};
const owners = (s, name = WIP) =>
	s.exists(STATE)
		? itemsOf(s, name).map(
				({ target, part, status }) => `${target} ${part} ${status}`,
			)
		: [];
const answering = (answers) =>
	new Proxy(answers, { get: (own, id) => own[id] ?? OURS_EVERYWHERE[id] });

// general-skills, ai-whisper on Claude Code, and over them an extra part there.
const threeParts = ({ isLinked, general, had, text }) => {
	let folder;
	const home = sharedHome(
		() => sandbox({ parts: "real" }),
		async (s) => {
			if (isLinked) linkCodex(s);
			if (had) s.write(FILE, had);
			const before = ofTheUser(s);
			folder = addSkillPart(s, { id: EXTRA, name: WIP, text, isExtra: true });
			await installOn(s, GENERAL, general, WIP);
			await installOn(s, WHISPER, CLAUDE, WIP);
			await runOk(
				s,
				[...folder, "--parts", EXTRA, "--targets", "claude"],
				OURS_EVERYWHERE,
			);
			assert.deepEqual(
				owners(s).filter((owner) => owner.startsWith("claude")),
				[`claude ${EXTRA} done`],
			);
			return before;
		},
	);
	return async () => ({ ...(await home()), folder });
};

const LAYOUTS = {
	"linked folders, general-skills on Codex": { isLinked: true, general: CODEX },
	"linked folders, both on Claude Code": { isLinked: true, general: CLAUDE },
	"separate folders, both on Claude Code": { isLinked: false, general: CLAUDE },
};

for (const [how, layout] of Object.entries(LAYOUTS)) {
	test(`general-skills never takes over while ai-whisper is due: ${how}`, async () => {
		for (const [text, had] of [
			["own\n", undefined],
			[undefined, "mine\n"],
		]) {
			const box = threeParts({ ...layout, text, had });
			const { s, before } = await box();
			const isLeft = () => {
				assert.equal(at(s, "claude"), had);
				assert.deepEqual(owners(s), []);
			};
			const comes = had ? "asks before it replaces your skill with" : "brings";
			const hint = `the next \\./install\\.sh ${comes} the copy of ${WHISPER}`;
			const { out } = await removePart(s, EXTRA);
			isLeft();
			assert.match(out, new RegExp(`skill \\S*${WIP}; ${hint}`));

			// Nor in a run without ai-whisper, or in one in which its command fails.
			const argv = ["--targets", layout.general.join(), "--yes", "--parts"];
			const alone = await runOk(s, [...argv, GENERAL]);
			isLeft();
			assert.match(
				alone.out,
				new RegExp(`${WIP}: it is left to ${WHISPER}, .*${hint}`),
			);
			s.whisper.failAfterWrite = true;
			const { code } = await s.run(["--yes"]);
			assert.equal(code, 1);
			isLeft();

			s.whisper.failAfterWrite = false;
			await runOk(s, ["--yes"]);
			if (had) isLeft();
			else assert.match(at(s, "claude"), /bundled with ai-whisper/);
			await runOk(s, ["remove", "--yes"]);
			assert.deepEqual(ofTheUser(s), before);
		}
	});
}

test("a skill left to an extra part is named with what that needs", async () => {
	for (const text of [undefined, "own\n"]) {
		const s = sandbox();
		addSkillPart(s, { id: "first", name: SPECS });
		const extra = { id: EXTRA, name: SPECS, text, isExtra: true };
		const folder = addSkillPart(s, extra);
		s.write(skillFile("claude", SPECS), "mine\n");
		const argv = ["--targets", "claude", "--yes", "--parts"];
		await runOk(s, [...folder, ...argv, EXTRA]);
		const { out } = await runOk(s, [...argv, "first"]);
		assert.equal(at(s, "claude", SPECS), "mine\n");
		assert.match(
			out,
			new RegExp(
				`${SPECS}: it is left to ${EXTRA}, .* asks before .*--extra-parts again`,
			),
		);
	}
});

test("the bundle's copy comes at once where the extra part is unticked in an install", async () => {
	const box = threeParts({ ...Object.values(LAYOUTS)[0], text: "own\n" });
	const untick = ({ s, folder }) =>
		s.run(
			[...folder, "--targets", "claude"],
			answering({ parts: [GENERAL, WHISPER] }),
		);
	const whole = await box();
	assert.equal((await untick(whole)).code, 0);
	assert.match(at(whole.s, "claude"), /bundled with ai-whisper/);
	assert.deepEqual(owners(whole.s), [`claude ${WHISPER} done`]);

	const failing = await box();
	failing.s.whisper.failAfterWrite = true;
	assert.equal((await untick(failing)).code, 1);
	assert.equal(at(failing.s, "claude"), undefined);
	assert.deepEqual(owners(failing.s), []);
});

test("the corpus copy comes back once ai-whisper goes too, also after a cut", async () => {
	const [linked, , separate] = Object.values(LAYOUTS);
	for (const [layout, had] of [
		[linked, undefined],
		[separate, "mine\n"],
	]) {
		const { s, before } = await threeParts({ ...layout, had, text: "own\n" })();
		await removePart(s, EXTRA);
		const states = await afterEachCut(
			s,
			() => removePart(s, WHISPER),
			async () => {
				await removePart(s, WHISPER);
				assert.equal(at(s, "claude"), had ?? corpusSkill(s, WIP));
				assert.deepEqual(
					owners(s),
					had ? [] : layout.general.map((id) => `${id} ${GENERAL} done`),
				);
				await runOk(s, ["remove", "--yes"]);
				assert.deepEqual(ofTheUser(s), before);
			},
		);
		assert.ok(states > 5, `only ${states} states`);
	}
});

// Four parts with one skill, of which two have it from the corpus and two a copy of their own.
const PARTS = [
	{ id: "first", name: SPECS },
	{ id: "second", name: SPECS, text: "of the second\n" },
	{ id: "third", name: SPECS },
	{ id: "fourth", name: SPECS, text: "of the fourth\n" },
];

test("whichever part goes, the copy is that of the last one left or none", async () => {
	const copyIn = (s, { text }) => text ?? corpusSkill(s, SPECS);
	for (const isLinked of [true, false]) {
		for (const agents of [
			[CLAUDE, CLAUDE, CLAUDE, CLAUDE],
			[CODEX, CLAUDE, CODEX, CLAUDE],
			[both, CODEX, CLAUDE, both],
		]) {
			for (const order of [
				[3, 1, 2],
				[2, 3, 0],
			]) {
				const s = sandbox();
				if (isLinked) linkCodex(s);
				for (const part of PARTS) addSkillPart(s, part);
				for (const [n, { id }] of PARTS.entries()) {
					await installOn(s, id, agents[n], SPECS);
				}
				const left = new Set(PARTS.keys());
				const held = {};
				const reads = (n, agent) =>
					agents[n].some((id) => isLinked || id === agent);
				const dueAt = (agent) =>
					[...left].findLast((n) => reads(n, agent)) ?? null;
				for (const agent of both) held[agent] = dueAt(agent);
				for (const n of order) {
					const were = Object.fromEntries(both.map((id) => [id, dueAt(id)]));
					left.delete(n);
					await removePart(s, PARTS[n].id);
					for (const agent of both) {
						if (were[agent] !== n) continue;
						const due = dueAt(agent);
						// The copy of a part's own is not at hand in a removal.
						const isAtHand = due !== null && !PARTS[due].text;
						held[agent] = isAtHand ? due : null;
					}
					const shown = JSON.stringify({ isLinked, agents, order, n });
					for (const agent of both) {
						const owner = held[agent];
						const copy = owner === null ? undefined : copyIn(s, PARTS[owner]);
						assert.equal(at(s, agent, SPECS), copy, shown);
						const has = owner !== null && agents[owner].includes(agent);
						assert.deepEqual(
							owners(s, SPECS).filter((line) => line.startsWith(agent)),
							has ? [`${agent} ${PARTS[owner].id} done`] : [],
							shown,
						);
					}
				}
			}
		}
	}
});

test("an install gives a skill to a part outside the run, from that part's own folder", async () => {
	const s = sandbox();
	linkCodex(s);
	for (const part of [PARTS[0], PARTS[1], PARTS[3]]) addSkillPart(s, part);
	await installOn(s, "first", both, SPECS);
	await installOn(s, "second", CLAUDE, SPECS);
	await installOn(s, "fourth", CODEX, SPECS);
	await runOk(s, ["--targets", "codex"], { parts: ["first"] });
	assert.equal(at(s, "claude", SPECS), PARTS[1].text);
	assert.deepEqual(owners(s, SPECS), ["claude second done"]);
});

test("a record without the names of a part's own skills asks and writes nothing by itself", async () => {
	const s = sandbox({ parts: "real" });
	const argv = ["--parts", `${GENERAL},${WHISPER}`, "--targets", "claude"];
	await runOk(s, argv, {});
	const names = () => s.json(STATE).parts[WHISPER].ownSkills;
	const all = names();
	assert.ok(all.some(({ name }) => name === WIP));
	assert.equal(s.json(STATE).parts[GENERAL].ownSkills, undefined);
	editState(s, ({ parts }) => delete parts[WHISPER].ownSkills);

	const before = s.contents();
	await runOk(s, [...argv, "--dry-run"]);
	const again = await runOk(s, argv, {});
	assert.deepEqual(again.plan.changes, []);
	assert.deepEqual(
		again.asked.filter(({ type }) => type !== "multiselect"),
		[],
	);
	assert.deepEqual(s.contents(), before);

	// They come with the next change.
	s.corpus.commit("diagnosing-bugs", { "SKILL.md": "newer\n" });
	await runOk(s, [...argv, "--yes"]);
	assert.deepEqual(names(), all);
});
