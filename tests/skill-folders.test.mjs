// An agent's path can lead to another skills folder later. What the user had in a folder goes back into that
// one only, and where it is not put back the report names its backup.
import assert from "node:assert/strict";
import {
	cpSync,
	mkdirSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
} from "node:fs";
import { dirname } from "node:path";
import { test } from "node:test";
import { afterEachCut } from "./helpers/cut-off.mjs";
import { corpusSkill, items, STATE } from "./helpers/install.mjs";
import {
	addSkillPart,
	both,
	FOLDERS,
	installOn,
	linkLater,
	otherOf,
	skillFile,
} from "./helpers/linked-skills.mjs";
import { editState, runOk } from "./helpers/remove.mjs";
import { sandbox } from "./helpers/sandbox.mjs";

const SPECS = "shaping-specs";
const SHARED = "shared/skills";
const PART = "early";
const CLAUDE = ["claude"];
const mineOf = (agent) => `mine, for ${agent}\n`;
const inFolder = (s, folder) => {
	const file = `${folder}/${SPECS}/SKILL.md`;
	return s.exists(file) ? s.read(file) : undefined;
};
const removeAll = (s) => runOk(s, ["remove", "--yes"]);

// One part on these agents, each with another skill of the user's in the place of its own.
async function installedOn(agents, textOf = mineOf) {
	const s = sandbox();
	addSkillPart(s, { id: PART, name: SPECS });
	for (const agent of agents) {
		const text = textOf(agent);
		if (text !== undefined) s.write(skillFile(agent, SPECS), text);
	}
	await installOn(s, PART, agents, SPECS);
	return s;
}

function lead(s, agent, to) {
	rmSync(s.path(FOLDERS[agent]), { recursive: true, force: true });
	symlinkSync(s.path(to), s.path(FOLDERS[agent]));
}

function moveTo(s, from, to) {
	mkdirSync(dirname(s.path(to)), { recursive: true });
	renameSync(s.path(from), s.path(to));
}

function swap(s) {
	moveTo(s, FOLDERS.claude, "swapped");
	moveTo(s, FOLDERS.codex, FOLDERS.claude);
	moveTo(s, "swapped", FOLDERS.codex);
}

// The same files in a new folder, so that nothing but the path can tell it.
function copyTo(s, from, to) {
	cpSync(s.path(from), s.path(to), { recursive: true });
	rmSync(s.path(from), { recursive: true });
}

const forget = (s) =>
	editState(s, (state) => {
		for (const item of state.items) delete item.folder;
	});

const backupOf = (s, agent) => {
	const { prior } = items(s, "skill").find(({ target }) => target === agent);
	return `~/${prior.backup}`;
};

test("a folder that was moved is known by what it is, and one from a backup by its path", async () => {
	for (const kept of both) {
		const moved = await installedOn(both);
		moveTo(moved, FOLDERS[kept], SHARED);
		for (const agent of both) lead(moved, agent, SHARED);
		await removeAll(moved);
		assert.equal(inFolder(moved, SHARED), mineOf(kept));

		const restored = await installedOn(both);
		copyTo(restored, FOLDERS[kept], "backup");
		copyTo(restored, "backup", FOLDERS[kept]);
		linkLater(restored, kept);
		await removeAll(restored);
		assert.equal(inFolder(restored, FOLDERS[kept]), mineOf(kept));
	}
});

test("each agent's skill goes back into its own folder after the two were swapped", async () => {
	for (const way of [[], ["--yes"]]) {
		const s = await installedOn(both);
		for (const agent of both) moveTo(s, FOLDERS[agent], `shared/${agent}`);
		for (const agent of both) lead(s, agent, `shared/${otherOf(agent)}`);
		if (way.length) await runOk(s, way);
		const { out } = await removeAll(s);
		for (const agent of both) {
			assert.equal(inFolder(s, `shared/${agent}`), mineOf(agent));
		}
		assert.doesNotMatch(out, /not put back/);
	}
});

test("each agent's skill goes back into its own folder after the two changed places by name", async () => {
	const between = {
		nothing: () => {},
		"a run with nothing new": (s) => runOk(s, ["--yes"]),
		"a run with a newer copy"(s) {
			s.corpus.commit(SPECS, { "SKILL.md": "newer\n" });
			return runOk(s, ["--yes"]);
		},
		// It saves the record and does not write this skill.
		"a run with another part": (s) =>
			runOk(s, ["--parts", "fx-rules", "--targets", "claude", "--yes"]),
	};
	for (const [way, run] of Object.entries(between)) {
		const s = await installedOn(both);
		swap(s);
		await run(s);
		const { out } = await removeAll(s);
		for (const agent of both) {
			assert.equal(inFolder(s, FOLDERS[agent]), mineOf(otherOf(agent)), way);
		}
		assert.doesNotMatch(out, /not put back/, way);
	}
});

test("a folder at another agent's path is still the one it was, and what takes its place is the user's", async () => {
	const moves = {
		swapped: swap,
		"moved, with a new one in its place"(s, one) {
			rmSync(s.path(FOLDERS[otherOf(one)]), { recursive: true });
			moveTo(s, FOLDERS[one], FOLDERS[otherOf(one)]);
			s.write(skillFile(one, SPECS), mineOf(otherOf(one)));
		},
	};
	for (const [way, move] of Object.entries(moves)) {
		for (const one of both) {
			for (const agents of [[one], both]) {
				const other = otherOf(one);
				const s = await installedOn([one]);
				const backup = backupOf(s, one);
				s.write(skillFile(other, SPECS), mineOf(other));
				move(s, one);
				await installOn(s, PART, agents, SPECS);
				assert.equal(inFolder(s, FOLDERS[one]), corpusSkill(s, SPECS));
				const { out } = await removeAll(s);
				const what = `${way}, for ${agents}`;
				assert.equal(inFolder(s, FOLDERS[one]), mineOf(other), what);
				const isBack = inFolder(s, FOLDERS[other]) === mineOf(one);
				assert.equal(isBack, agents.includes(other), what);
				assert.ok(isBack || out.includes(backup), out);
			}
		}
	}
});

test("a folder from a backup that then moved gets no other agent's skill", async () => {
	const s = await installedOn(both);
	const backup = backupOf(s, "claude");
	copyTo(s, FOLDERS.claude, "backup");
	copyTo(s, "backup", FOLDERS.claude);
	for (const agent of both) moveTo(s, FOLDERS[agent], `shared/${agent}`);
	for (const agent of both) lead(s, agent, `shared/${otherOf(agent)}`);
	const { out } = await removeAll(s);
	assert.equal(inFolder(s, "shared/codex"), mineOf("codex"));
	assert.notEqual(inFolder(s, "shared/claude"), mineOf("codex"));
	assert.ok(out.includes(backup), out);
});

test("nothing is put back into a folder that can be either agent's, and both backups are named", async () => {
	const ways = {
		copied(s) {
			copyTo(s, FOLDERS.claude, "copied");
			for (const agent of both) lead(s, agent, "copied");
			return "copied";
		},
		"moved into the other's place"(s) {
			rmSync(s.path(FOLDERS.codex), { recursive: true });
			moveTo(s, FOLDERS.claude, FOLDERS.codex);
			lead(s, "claude", FOLDERS.codex);
			return FOLDERS.codex;
		},
	};
	for (const [way, change] of Object.entries(ways)) {
		const s = await installedOn(both);
		const backups = both.map((agent) => backupOf(s, agent));
		const folder = change(s);
		const { out } = await removeAll(s);
		assert.equal(inFolder(s, folder), undefined, way);
		for (const backup of backups) assert.ok(out.includes(backup), out);
		assert.ok(!s.exists(STATE));

		// Where both had the same, it does not matter whose it is.
		const same = await installedOn(both, () => "the same\n");
		change(same);
		await removeAll(same);
		assert.equal(inFolder(same, folder), "the same\n", way);
	}
});

test("a copy of a folder gets nothing back where the agents had different skills", async () => {
	const copyOf = (s, agent, to) =>
		cpSync(s.path(FOLDERS[agent]), s.path(to), { recursive: true });
	for (const kept of both) {
		const gone = otherOf(kept);
		const isAside = kept === "codex";
		for (const textOf of [mineOf, () => "the same\n"]) {
			const s = await installedOn(both, textOf);
			const backup = backupOf(s, gone);
			if (isAside) {
				// Its copy is not the one that the copied folder has.
				addSkillPart(s, { id: "late", name: SPECS, text: "late's own\n" });
				await installOn(s, "late", [gone], SPECS);
			}
			copyOf(s, kept, "copied");
			if (isAside) moveTo(s, FOLDERS[gone], "aside");
			lead(s, gone, "copied");
			const { out } = await removeAll(s);
			assert.equal(inFolder(s, FOLDERS[kept]), textOf(kept));
			const isSame = textOf !== mineOf;
			assert.equal(inFolder(s, "copied"), isSame ? "the same\n" : undefined);
			assert.ok(isSame || out.includes(backup), out);
		}
	}

	// Nothing tells that each of these is a copy of the agent's own.
	const s = await installedOn(both);
	const backups = both.map((agent) => backupOf(s, agent));
	for (const agent of both) {
		copyOf(s, agent, `copies/${agent}`);
		lead(s, agent, `copies/${agent}`);
	}
	const { out } = await removeAll(s);
	for (const agent of both) {
		assert.equal(inFolder(s, `copies/${agent}`), undefined);
	}
	for (const backup of backups) assert.ok(out.includes(backup), out);
});

test("one skill on record comes back in a folder that was copied to another place", async () => {
	const s = await installedOn(CLAUDE);
	copyTo(s, FOLDERS.claude, "copied");
	lead(s, "claude", "copied");
	await removeAll(s);
	assert.equal(inFolder(s, "copied"), mineOf("claude"));
});

test("a skill in a folder that creedify never installed in is on no record", async () => {
	const ID = `skill:claude:${FOLDERS.claude}/${SPECS}`;
	for (const answer of [undefined, "skip", "replace"]) {
		const s = await installedOn(CLAUDE);
		const backup = backupOf(s, "claude");
		moveTo(s, FOLDERS.claude, "unread");
		s.write(`theirs/${SPECS}/SKILL.md`, "theirs\n");
		lead(s, "claude", "theirs");
		if (answer) {
			const argv = ["--parts", PART, "--targets", "claude"];
			const run = await runOk(s, argv, { [ID]: answer });
			const { shown, message } = run.asked.find(({ id }) => id === ID);
			assert.doesNotMatch(`${message}${shown}`, /edited/);
			const due = answer === "replace" ? corpusSkill(s, SPECS) : "theirs\n";
			assert.equal(inFolder(s, "theirs"), due);
		}
		const { out } = await removeAll(s);
		assert.equal(inFolder(s, "theirs"), "theirs\n");
		assert.ok(out.includes(backup), out);
		assert.ok(!s.exists(STATE));
	}
});

test("a folder that no agent reads any more is left as it is and named", async () => {
	const s = await installedOn(CLAUDE);
	const backup = backupOf(s, "claude");
	moveTo(s, FOLDERS.claude, "first");
	lead(s, "claude", "first");
	// Only a run with a change writes down where the folder is by now.
	s.corpus.commit(SPECS, { "SKILL.md": "newer\n" });
	await runOk(s, ["--parts", PART, "--targets", "claude", "--yes"]);
	mkdirSync(s.path("second"));
	lead(s, "claude", "second");
	const { out } = await removeAll(s);
	assert.equal(inFolder(s, "first"), "newer\n");
	assert.equal(inFolder(s, "second"), undefined);
	assert.ok(out.includes(`~/first/${SPECS}`), out);
	assert.match(out, /no agent reads that folder any more/);
	assert.ok(out.includes(backup), out);
	assert.ok(!s.exists(STATE));
});

test("a copy that stays where only an agent without the part reads it is named", async () => {
	const moves = {
		[FOLDERS.codex](s) {
			moveTo(s, FOLDERS.claude, FOLDERS.codex);
		},
		[SHARED](s) {
			moveTo(s, FOLDERS.claude, SHARED);
			lead(s, "codex", SHARED);
			mkdirSync(s.path("second"));
			lead(s, "claude", "second");
		},
	};
	for (const [folder, move] of Object.entries(moves)) {
		for (const isOurs of [true, false]) {
			const s = await installedOn(CLAUDE);
			const backup = backupOf(s, "claude");
			rmSync(s.path(FOLDERS.codex), { recursive: true, force: true });
			mkdirSync(s.path(".codex"), { recursive: true });
			move(s);
			if (!isOurs) s.write(`${folder}/${SPECS}/SKILL.md`, "theirs\n");
			const { out } = await removeAll(s);
			const due = isOurs ? corpusSkill(s, SPECS) : "theirs\n";
			assert.equal(inFolder(s, folder), due);
			const isNamed = out.includes(`the copy in ~/${folder}/${SPECS} stays`);
			assert.equal(isNamed, isOurs, out);
			assert.ok(out.includes(backup), out);
			assert.ok(!s.exists(STATE));
		}
	}
});

test("what was kept aside counts again once the agent reads its folder again", async () => {
	const s = await installedOn(CLAUDE);
	moveTo(s, FOLDERS.claude, "first");
	mkdirSync(s.path("second"));
	lead(s, "claude", "second");
	const install = ["--parts", PART, "--targets", "claude", "--yes"];
	await runOk(s, install);
	assert.equal(inFolder(s, "second"), corpusSkill(s, SPECS));
	assert.equal(s.json(STATE).elsewhere.length, 1);
	lead(s, "claude", "first");
	await removeAll(s);
	assert.equal(inFolder(s, "first"), mineOf("claude"));
	assert.equal(inFolder(s, "second"), corpusSkill(s, SPECS));
});

test("a record from before folders were noted puts back only what must be of that folder", async () => {
	for (const kept of both) {
		// Without a link in its path, that is the folder of its agent.
		const s = await installedOn(both);
		forget(s);
		linkLater(s, kept);
		await removeAll(s);
		assert.equal(inFolder(s, FOLDERS[kept]), mineOf(kept));

		const behind = await installedOn(both);
		const backups = both.map((agent) => backupOf(behind, agent));
		forget(behind);
		moveTo(behind, FOLDERS[kept], SHARED);
		for (const agent of both) lead(behind, agent, SHARED);
		const { out } = await removeAll(behind);
		assert.equal(inFolder(behind, SHARED), undefined);
		for (const backup of backups) assert.ok(out.includes(backup), out);
	}
});

test("a record in which these fields are damaged changes nothing outside the skills", async () => {
	const s = await installedOn(both);
	// A folder of the corpus that is no skill, which one of the names below leads to.
	s.corpus.commit("../made", { "SKILL.md": "not a skill\n" });
	await installOn(s, "fx-skills", both, SPECS);
	s.write("../outside/SKILL.md", "theirs\n");
	s.write(".claude/plugins/thing/file", "theirs\n");
	const names = ["..", "../plugins", "../made", "../../../outside", 5, null];
	editState(s, (state) => {
		const targets = both;
		for (const part of Object.values(state.parts)) {
			part.ownSkills = names.map((name) => ({ name, targets }));
			part.corpusSkills.push(...part.ownSkills);
		}
		const [first, second] = state.items;
		state.elsewhere = [
			null,
			{ kind: "skill" },
			{ ...first, location: ".claude/skills/..", folder: { path: "" } },
			{ ...first, folder: { path: "../outside" } },
			{ ...first, folder: 5 },
		];
		first.folder = "x";
		second.folder = { path: 5, id: 5 };
	});
	const outside = () => [
		s.filesUnder(".claude/plugins"),
		s.filesUnder("../outside"),
		s.exists(".claude/made"),
	];
	const before = outside();
	const skills = () =>
		s
			.skillFolders()
			.map(([rel]) => rel)
			.filter((rel) => !rel.endsWith("/SKILL.md"));
	const held = skills();
	// The later of the two, so that the other one is due to supply what the names say.
	const { code, out } = await s.run(["remove", PART, "--yes"]);
	assert.equal(code, 0, out);
	assert.deepEqual(outside(), before);
	assert.deepEqual(skills(), held);
	await s.run(["remove", "--yes"]);
	assert.deepEqual(outside(), before);
	assert.deepEqual(
		skills(),
		both.map((agent) => `${FOLDERS[agent]}/${SPECS}`),
	);
	for (const agent of both) {
		assert.equal(inFolder(s, FOLDERS[agent]), mineOf(agent));
	}
});

test("damaged entries in the lists of a record end no run in an error", async () => {
	const lists = [
		5,
		[null, 5, "x"],
		[{}, { name: SPECS }, { targets: both }],
		[{ name: SPECS, targets: null }],
		[{ name: SPECS, targets: "claude" }],
	];
	const noPrior = [{ prior: undefined }, { prior: null }, { prior: 5 }];
	const damages = [
		...lists.map((list) => ({ data }) => {
			for (const part of Object.values(data.parts)) {
				Object.assign(part, { ownSkills: list, corpusSkills: list });
			}
		}),
		// Of a folder that is gone, and of the one that the agent reads.
		...noPrior.map((damage) => ({ data, item, folder }) => {
			const gone = { path: "gone", id: "1:1" };
			data.elsewhere = [folder, gone].map((at) => ({
				...item,
				...damage,
				folder: at,
			}));
			item.folder = gone;
		}),
	];
	const runs = [["--yes"], ["remove", PART, "--yes"], ["remove", "--yes"]];
	for (const damage of damages) {
		for (const argv of runs) {
			const s = await installedOn(both);
			editState(s, (data) => {
				const item = data.items.find(({ target }) => target === "claude");
				damage({ data, item, folder: item.folder });
			});
			const { code, out } = await s.run(argv);
			assert.equal(code, 0, `${damage} ${argv}\n${out}`);
		}
	}
});

test("a record from before folders were noted asks and writes nothing by itself", async () => {
	const s = await installedOn(both);
	forget(s);
	const before = s.contents();
	await runOk(s, ["--dry-run", "--yes"]);
	await runOk(s, ["remove", "--dry-run"]);
	const again = await runOk(s, ["--yes"]);
	assert.deepEqual(again.plan.changes, []);
	assert.deepEqual(s.contents(), before);
});

// The home after a cut is a copy, in which each folder is a new one. This makes its record know `folder` again.
function sameFolder(s, folder) {
	const idOf = () => {
		const { ino, birthtimeNs } = statSync(s.path(folder), { bigint: true });
		return `${ino}:${birthtimeNs}`;
	};
	const was = idOf();
	return () => {
		if (s.exists(STATE)) {
			s.write(STATE, s.read(STATE).replaceAll(was, idOf()));
		}
	};
}

test("a removal that is cut off after two folders became one ends the same when it is repeated", async () => {
	const moves = {
		moved: (s) => {
			moveTo(s, FOLDERS.codex, SHARED);
			for (const agent of both) lead(s, agent, SHARED);
			return { folder: SHARED, due: mineOf("codex") };
		},
		copied: (s) => {
			copyTo(s, FOLDERS.codex, SHARED);
			for (const agent of both) lead(s, agent, SHARED);
			return { folder: SHARED, due: undefined };
		},
	};
	for (const move of Object.values(moves)) {
		const s = await installedOn(both);
		const { folder, due } = move(s);
		const isKnown = sameFolder(s, folder);
		const states = await afterEachCut(
			s,
			() => removeAll(s),
			async () => {
				isKnown();
				await removeAll(s);
				assert.equal(inFolder(s, folder), due);
				assert.ok(!s.exists(STATE));
			},
		);
		assert.ok(states > 5, `only ${states} states`);
	}
});
