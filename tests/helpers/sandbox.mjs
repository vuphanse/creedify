import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, sep } from "node:path";
import { main } from "../../src/cli.mjs";
import { createContext } from "../../src/context.mjs";
import { TARGETS } from "../../src/targets.mjs";
import { copyCorpus } from "./corpus.mjs";
import {
	addCommand,
	boxPaths,
	changeSettings,
	makeStubs,
	readCalls,
	RELEASES,
	STAND_INS,
	stateCopy,
	versionOf,
} from "./stubs/box.mjs";
import { BUNDLE } from "./stubs/whisper.mjs";
import { repoFilePath, repoRoot } from "./test-paths.mjs";

const PARTS = {
	fixture: "tests/fixtures/builtin",
	"fixture-cli": "tests/fixtures/builtin-cli",
	real: "parts",
};

// Looked up before any sandbox narrows PATH. Apple's /usr/bin/git only finds the real one, which
// it does again, slowly, for every new TMPDIR.
function findGit() {
	const found = (process.env.PATH ?? "")
		.split(delimiter)
		.map((dir) => join(dir, "git"))
		.find((file) => existsSync(file));
	const execPath = execFileSync(found, ["--exec-path"], { encoding: "utf8" });
	const direct = join(execPath.trim(), "..", "..", "bin", "git");
	return existsSync(direct) ? direct : found;
}

let stubs;
const sharedStubs = () =>
	(stubs ??= makeStubs(mkdtempSync(join(tmpdir(), "b-")), findGit()));

const boxes = new Set();

// A stand-in can only exit its own process, so what it flags fails the test file here.
process.on("exit", () => {
	for (const box of boxes) {
		if (!existsSync(box.violation)) continue;
		console.error(readFileSync(box.violation, "utf8"));
		process.exitCode = 1;
	}
});

function entryState(path) {
	const stat = lstatSync(path, { bigint: true });
	const kind = stat.isDirectory()
		? "folder"
		: stat.isSymbolicLink()
			? "link"
			: "file";
	let content = "-";
	try {
		if (kind === "link") content = readlinkSync(path);
		if (kind === "file") {
			content = createHash("sha256").update(readFileSync(path)).digest("hex");
		}
	} catch (error) {
		if (error.code !== "EACCES") throw error;
		content = "unreadable";
	}
	const { mode, ino, ctimeNs, mtimeNs } = stat;
	return `${kind} ${mode.toString(8)} ${ino} ${ctimeNs} ${mtimeNs} ${content}`;
}

// Every path under `folder`. A link is one of them and is not followed: the one to the clone would
// lead through whatever lies there, and round in circles if that holds another such link.
export function walk(folder) {
	let names;
	try {
		names = readdirSync(folder);
	} catch (error) {
		if (error.code === "EACCES") return [];
		throw error;
	}
	return names.sort().flatMap((name) => {
		const path = join(folder, name);
		return lstatSync(path).isDirectory() ? [path, ...walk(path)] : [path];
	});
}

export function sandbox({
	targets = ["claude", "codex"],
	parts = "fixture",
	clis = STAND_INS,
} = {}) {
	if (!PARTS[parts]) throw new Error(`no such set of parts: ${parts}`);
	const root = mkdtempSync(join(tmpdir(), "s-"));
	const paths = boxPaths(root);
	const { home, bin } = paths;
	const tmp = join(root, "t");
	for (const folder of [home, bin, tmp]) mkdirSync(folder);
	for (const target of TARGETS.filter((t) => targets.includes(t.id))) {
		mkdirSync(join(home, target.detect.slice(2)), { recursive: true });
	}

	writeFileSync(
		paths.settings,
		JSON.stringify({ releases: RELEASES, installed: {} }),
	);
	writeFileSync(paths.calls, "");
	symlinkSync(process.execPath, join(bin, "node"));
	symlinkSync("/bin/sh", join(bin, "sh"));
	symlinkSync(sharedStubs().git, join(bin, "git"));
	for (const cmd of clis) addCommand(root, cmd, sharedStubs().node);
	boxes.add(paths);

	const corpus = copyCorpus(join(root, "r"));
	const partsDir = join(root, "p");

	const s = {
		root,
		home,
		bin,
		corpus,
		partsDir,
		partsSource: repoFilePath(PARTS[parts]),
		isTTY: true,
		// What the context is given; a test may add to it before making one.
		env: {
			PATH: bin,
			HOME: home,
			TMPDIR: tmp,
			GIT_CONFIG_NOSYSTEM: "1",
			CREEDIFY_SKILLS_REPO: corpus.url,
		},

		path: (...names) => join(home, ...names),
		exists: (rel) => existsSync(join(home, rel)),
		read: (rel) => readFileSync(join(home, rel), "utf8"),
		json: (rel) => JSON.parse(s.read(rel)),
		write(rel, text, mode) {
			const file = join(home, rel);
			mkdirSync(dirname(file), { recursive: true });
			writeFileSync(file, text, { mode });
			return file;
		},
		// Keyed by path from home; `names` keeps only what lies in or under a folder of those names,
		// outside the copy of the corpus, which every confirmed run writes afresh.
		snapshot(names) {
			const named = (rel) =>
				!rel.startsWith(join(".creedify", "cache")) &&
				rel.split(sep).some((part) => names.includes(part));
			const entries = [home, ...walk(home)].map((path) => [
				relative(home, path) || ".",
				path,
			]);
			return Object.fromEntries(
				entries
					.filter(([rel]) => !names || named(rel))
					.map(([rel, path]) => [rel, entryState(path)]),
			);
		},

		// The bytes of every file under one folder of home, by path from home.
		filesUnder(folder) {
			const base = join(home, folder);
			if (!existsSync(base)) return {};
			return Object.fromEntries(
				walk(base)
					.filter((path) => lstatSync(path).isFile())
					.map((path) => [relative(home, path), readFileSync(path, "utf8")]),
			);
		},
		// What the skills folders hold, links and empty folders included.
		skillFolders() {
			return TARGETS.flatMap(({ skillsDir }) => {
				const base = join(home, skillsDir.slice(2));
				if (!existsSync(base)) return [];
				return walk(base).map((path) => {
					const stat = lstatSync(path);
					const content = stat.isFile()
						? readFileSync(path, "utf8")
						: stat.isSymbolicLink()
							? `-> ${readlinkSync(path)}`
							: "folder";
					return [relative(home, path), content];
				});
			});
		},
		// What can be read under home, to compare before an install and after its removal.
		contents() {
			const files = {};
			for (const [rel, state] of Object.entries(s.snapshot())) {
				if (!state.startsWith("file ") || state.endsWith(" unreadable")) {
					continue;
				}
				files[rel] = s.read(rel);
			}
			return {
				...files,
				skillFolders: s.skillFolders(),
				localDocs: s.filesUnder(".creedify/local-docs"),
			};
		},

		calls(cmd) {
			return readCalls(root).filter((call) => !cmd || call.cmd === cmd);
		},
		clearCalls: () => writeFileSync(paths.calls, ""),
		setVersion(cmd, version) {
			changeSettings(root, (settings) => (settings.installed[cmd] = version));
		},
		claude: {
			// `call` counts claude calls from 1, since the calls were last cleared.
			// With `applies` the call still does its work; with `breaks` it leaves ~/.claude.json unreadable;
			// `code` is its exit code, 1 when not given.
			fail(call, message, how) {
				changeSettings(root, (settings) => {
					(settings.claudeFailures ??= {})[call] = { message, ...how };
				});
			},
			// The record as it stood when that call was made; null when there was none.
			recordAt(call) {
				const copy = stateCopy(root, call);
				return existsSync(copy) ? JSON.parse(readFileSync(copy, "utf8")) : null;
			},
		},
		whisper: {
			skills: Object.keys(BUNDLE),
			get version() {
				return versionOf(root, "whisper");
			},
			release(version) {
				changeSettings(root, (settings) => {
					settings.releases.whisper = version;
					delete settings.installed.whisper;
				});
			},
			set failAfterWrite(value) {
				changeSettings(root, (settings) => (settings.failAfterWrite = value));
			},
			set emptyBundle(value) {
				changeSettings(root, (settings) => (settings.emptyBundle = value));
			},
			set linkedSkill(value) {
				changeSettings(root, (settings) => (settings.linkedSkill = value));
			},
			// What each `skill install` was given: home, cwd, what its home held, environment.
			runs() {
				const log = join(root, "skill-runs.jsonl");
				if (!existsSync(log)) return [];
				return readFileSync(log, "utf8")
					.trim()
					.split("\n")
					.map((line) => JSON.parse(line));
			},
		},
		// Makes installs of `cmd` succeed without putting it on PATH.
		installLeavesNothing(cmd) {
			changeSettings(root, (settings) => (settings.unreachable = [cmd]));
		},
		failInstalls(message) {
			changeSettings(root, (settings) => (settings.installFailure = message));
		},
		// The files that the backups hold of anything of these names.
		backupCopiesOf(...names) {
			const backups = join(home, ".creedify", "backups");
			if (!existsSync(backups)) return [];
			return walk(backups).filter((path) =>
				relative(backups, path)
					.split(sep)
					.some((part) => names.includes(part)),
			);
		},
		assertClean() {
			if (existsSync(paths.violation)) {
				throw new Error(readFileSync(paths.violation, "utf8"));
			}
		},
		forgiveViolation: () => rmSync(paths.violation, { force: true }),

		editPart(id, change) {
			copyParts();
			const file = join(partsDir, id, "part.json");
			const part = JSON.parse(readFileSync(file, "utf8"));
			change(part);
			writeFileSync(file, JSON.stringify(part, null, "\t"));
		},

		// Puts on PATH a command that the sandbox was made without.
		addCli: (cmd) => addCommand(root, cmd, sharedStubs().node),

		renamePart(id, to) {
			copyParts();
			renameSync(join(partsDir, id), join(partsDir, to));
			s.editPart(to, (part) => (part.id = to));
			const order = join(partsDir, "order.json");
			const ids = JSON.parse(readFileSync(order, "utf8"));
			writeFileSync(
				order,
				JSON.stringify(ids.map((other) => (other === id ? to : other))),
			);
		},

		// As if creedify no longer had the part.
		dropPart(id) {
			copyParts();
			rmSync(join(partsDir, id), { recursive: true });
			const order = join(partsDir, "order.json");
			const ids = JSON.parse(readFileSync(order, "utf8"));
			writeFileSync(order, JSON.stringify(ids.filter((other) => other !== id)));
		},

		// A part of creedify's own, listed last; or of an extra folder, when one is named.
		addPart(definition, folder) {
			copyParts();
			const dir = join(folder ?? partsDir, definition.id);
			mkdirSync(dir, { recursive: true });
			writeFileSync(join(dir, "part.json"), JSON.stringify(definition));
			if (folder) return;
			const order = join(partsDir, "order.json");
			const ids = JSON.parse(readFileSync(order, "utf8"));
			writeFileSync(order, JSON.stringify([...ids, definition.id]));
		},

		context(overrides) {
			return createContext({
				home,
				env: s.env,
				repoRoot,
				partsDir,
				out: () => {},
				...overrides,
			});
		},
		// An answer to `confirm` may be a function, called while the question is open.
		prompter(argv = [], answers = {}, shown = () => "") {
			const yes = argv.includes("--yes");
			const asked = [];
			// Kept, because installer code may catch what a prompt throws.
			let failure = null;
			const refuse = (problem) => {
				failure = new Error(problem);
				throw failure;
			};
			const ask = (entry, answer) => {
				asked.push(entry);
				if (yes) refuse(`prompted under --yes: ${entry.type}`);
				if (answer === undefined) {
					refuse(`no answer for the question ${entry.id}`);
				}
				return answer;
			};
			return {
				asked,
				get failure() {
					return failure;
				},
				checklist: async (list) =>
					ask(
						{ type: "checklist", ...list },
						answers[list.name] ??
							list.items.filter((item) => item.ticked).map((item) => item.id),
					),
				choose: async (question) => ask(question, answers[question.id]),
				confirm: async (text) => {
					const entry = { type: "confirm", text, shown: shown() };
					const answer = ask(entry, answers.confirm ?? true);
					return typeof answer === "function" ? answer() : answer;
				},
			};
		},
		async run(argv, answers) {
			copyParts();
			const lines = [];
			const prompter = s.prompter(argv, answers, () => lines.join("\n"));
			let plan = null;
			const ctx = s.context({
				isTTY: s.isTTY,
				prompter,
				out: (line) => lines.push(line),
				onPlan: (settled) => (plan = settled),
			});
			let code;
			try {
				code = await main(argv, ctx);
			} finally {
				ctx.cleanup();
			}
			if (prompter.failure) throw prompter.failure;
			s.assertClean();
			return { code, out: lines.join("\n"), asked: prompter.asked, plan };
		},
	};

	// A set whose source does not exist yet copies to nothing.
	function copyParts() {
		if (existsSync(partsDir)) return;
		mkdirSync(partsDir);
		if (existsSync(s.partsSource)) {
			cpSync(s.partsSource, partsDir, { recursive: true });
		}
	}

	return s;
}
