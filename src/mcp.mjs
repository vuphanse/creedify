// Reads, writes and puts back the one MCP server entry that goes by a given name, for each agent.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { containersOf, forgetContainersIn } from "./containers.mjs";
import {
	containersFor,
	fileOnRecord,
	homeRelative,
	ownFolder,
	readClaudeFile,
	readManaged,
	writeManaged,
} from "./files.mjs";
import {
	deleteAt,
	getAt,
	isEmptyJson,
	parseJson,
	printJson,
	setAt,
	SettingsError,
} from "./json-settings.mjs";
import {
	isEmptyToml,
	putBackTables,
	rewriteTables,
	spliceTables,
	tablesUnder,
} from "./toml-settings.mjs";

// The only names that every agent takes and that no command can read as an option.
const NAME = /^\w[\w-]*$/;
const SHOWN_STATE = "~/.creedify/state.json";
// Also what a version manager's shim gives once the command behind it is uninstalled.
const COMMAND_NOT_FOUND = 127;

export class McpError extends Error {
	name = "McpError";
	// Whether it is because there is no `claude` to run, which no other terminal would change.
	commandMissing = false;
}

const isObject = (value) =>
	value !== null && typeof value === "object" && !Array.isArray(value);

const ABSENT = { present: false };
const present = (value) => ({ present: true, value });

// Two names for one transport; Claude Code stores the second.
const canonicalType = (type) => (type === "streamable-http" ? "http" : type);

// A `{ entry, text }` pair, as read from Codex, stands for its entry.
function comparable(given) {
	const entry =
		Object.keys(given).sort().join() === "entry,text" ? given.entry : given;
	const { serverUrl, ...rest } = entry;
	const named =
		serverUrl === undefined || rest.url !== undefined
			? entry
			: { type: "http", ...rest, url: serverUrl };
	const type = canonicalType(named.type ?? "stdio");
	return {
		args: [],
		env: {},
		...(type === "http" && { headers: {} }),
		...named,
		type,
	};
}

export function differingFields(a, b) {
	const [left, right] = [comparable(a), comparable(b)];
	return Object.keys({ ...left, ...right })
		.filter((field) => !isDeepStrictEqual(left[field], right[field]))
		.sort();
}

export const sameEntry = (a, b) => differingFields(a, b).length === 0;

// The user's entry from before creedify, where creedify's has become the same. It is written in place of
// creedify's own spelling: a removal finds nothing to put back then, and would leave that one.
export const ownAgain = (prior, entry) =>
	prior?.present && sameEntry(prior.value, entry) ? prior.value : null;

// Runs `work`, naming the file in whatever it finds wrong with the text.
function inFile(ctx, path, work) {
	try {
		return work();
	} catch (error) {
		if (!(error instanceof SettingsError)) throw error;
		throw new McpError(`${ctx.tilde(path)}: ${error.message}`);
	}
}

// --- Claude Code ---

const REMOTE = ["type", "url", "headers", "timeout"];
// What `claude mcp add-json` stores for each type (checked with 2.1.354); it drops every other field.
const CLAUDE_KEEPS = {
	stdio: ["type", "command", "args", "env", "timeout", "alwaysLoad"],
	http: [...REMOTE, "headersHelper", "oauth", "alwaysLoad", "discoveryCache"],
	sse: REMOTE,
	ws: REMOTE,
};
const CLAUDE_KEEPS_IN_OAUTH = [
	"clientId",
	"callbackPort",
	"authServerMetadataUrl",
	"scopes",
];

const inOauth = (key) => `oauth.${key}`;

// The fields of an entry that the command could not put back: `type` when it takes no such entry,
// and `oauth.<key>` for one inside an `oauth` that it does keep.
export function claudeWouldDrop(entry) {
	const type = canonicalType(entry.type ?? "stdio");
	if (!Object.hasOwn(CLAUDE_KEEPS, type)) return ["type"];
	const keeps = CLAUDE_KEEPS[type];
	const without = (object, kept) =>
		Object.keys(object).filter((field) => !kept.includes(field));
	const nested =
		keeps.includes("oauth") && isObject(entry.oauth)
			? without(entry.oauth, CLAUDE_KEEPS_IN_OAUTH).map(inOauth)
			: [];
	return [...without(entry, keeps), ...nested].sort();
}

// The file also holds account data: nothing from it but the named entry may leave this function,
// an error message included, and it is never copied.
function readClaude(ctx, name) {
	const fail = (problem) => {
		throw new McpError(`~/.claude.json: ${problem}`);
	};
	const text = readClaudeFile(ctx);
	if (text === null) return ABSENT;
	let data;
	try {
		data = JSON.parse(text.replace(/^\uFEFF/, ""));
	} catch {
		// The parser's message quotes the file.
		fail("is not valid JSON");
	}
	if (!isObject(data)) fail("does not hold an object at its top level");
	if (!Object.hasOwn(data, "mcpServers")) return ABSENT;
	const servers = data.mcpServers;
	if (!isObject(servers)) fail("mcpServers is not an object");
	if (!Object.hasOwn(servers, name)) return ABSENT;
	if (!isObject(servers[name])) fail(`mcpServers.${name} is not an object`);
	return present(servers[name]);
}

const removeByHand = (name) => `\`claude mcp remove -s user ${name}\``;
const addByHand = (name) => `\`claude mcp add-json -s user ${name} -\``;

// The only lines of the command's that may stand beside an entry that is not ours. Each is matched
// whole, so that a value on the same line keeps it out.
const knownLines = (name) => [
	"Reading the JSON from stdin is refused inside a Claude Code session, because its permission prompt would not show the server. Run the command outside the session.",
	`MCP server ${name} already exists in user config`,
	`No MCP server named "${name}" in user scope`,
];

// Why the command failed, for an error message. The command may repeat a value of the entry in any
// spelling or in part, so with `guarded` only known lines are given, and how to see the others.
function reasonOf(name, action, { code, said, problem }, guarded) {
	if (problem) {
		const rest = said && reasonOf(name, action, { code, said }, guarded);
		return [problem, rest].filter(Boolean).join("\n");
	}
	if (!guarded || !said) return said || `exit code ${code}`;
	const lines = said
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
	const known = knownLines(name).filter((line) => lines.includes(line));
	if (lines.every((line) => known.includes(line))) return known.join("\n");
	const what = known.length
		? "The rest of the command's own message"
		: "The command's own message";
	const toSeeIt =
		action === "remove"
			? `${removeByHand(name)} outside the agent session`
			: `${addByHand(name)} outside the agent session with the entry as input`;
	return [
		...known,
		`exit code ${code}. ${what} was left out, because it may repeat the entry. To see it, run ${toSeeIt}`,
	].join("\n");
}

// `failed` is null when the command did its work, else its exit code and what it said.
function runClaude(ctx, io, args, input) {
	const argv = ["claude", "mcp", ...args];
	const { code, stdout, stderr, problem } = ctx.run(argv, { input });
	if (code === 0) {
		io.store.command(io.part, argv);
		return { argv, failed: null };
	}
	return { argv, failed: { code, said: (stderr || stdout).trim(), problem } };
}

const removeClaude = (ctx, io, name) =>
	runClaude(ctx, io, ["remove", "-s", "user", name]);

// Our own entry goes as an argument, which a Claude Code session accepts. Any other may hold a
// token, which an argument would show in the process list.
function addClaude(ctx, io, name, { value, ours }) {
	const json = JSON.stringify(value);
	return runClaude(
		ctx,
		io,
		["add-json", "-s", "user", name, ours ? json : "-"],
		ours ? undefined : json,
	);
}

const spreadOauth = ({ oauth, ...entry }) => ({
	...entry,
	...Object.fromEntries(
		Object.entries(oauth).map(([key, value]) => [inOauth(key), value]),
	),
});

// The fields the live entry lacks when it is otherwise `wanted`, else null. They are named as
// `claudeWouldDrop` names them.
function missingFrom(live, wanted) {
	const [has, needs] =
		isObject(live.oauth) && isObject(wanted.oauth)
			? [live, wanted].map(spreadOauth)
			: [live, wanted];
	const differs = differingFields(has, needs);
	return differs.every((field) => !Object.hasOwn(has, field)) ? differs : null;
}

// Null unless what is live is `side`, but for fields that no command could store.
function reached(live, side) {
	if (!side.present) return live.present ? null : [];
	const missing = live.present ? missingFrom(live.value, side.value) : null;
	const dropped = claudeWouldDrop(side.value);
	return missing?.every((field) => dropped.includes(field)) ? missing : null;
}

// Whether Claude Code's live entry is `prior` as far as the command could ever make it.
export const cameBack = (live, prior) => reached(live, prior) !== null;

// What the user can run when the entry to go back to is not in place.
function byHand(name, entry, occupied) {
	const dropped = claudeWouldDrop(entry);
	if (dropped.includes("type")) {
		return "claude mcp add-json cannot store it, so copy it into mcpServers in ~/.claude.json by hand";
	}
	const first = occupied ? `${removeByHand(name)} and then ` : "";
	const without = dropped.length
		? `, which stores it without ${dropped.join(", ")}`
		: "";
	return `outside the agent session, run ${first}${addByHand(name)} and give it that entry as input${without}`;
}

// How a removal can end once Claude Code is uninstalled. An entry from before creedify has to be
// there again, because the next run would otherwise still have it to put back.
function withoutClaude(name, to) {
	const step = to.present
		? `put that entry back as \`${name}\` in`
		: `delete \`${name}\` from`;
	return `If Claude Code is no longer on this machine, ${step} \`mcpServers\` in ~/.claude.json by hand and run this again.`;
}

function look(ctx, name) {
	try {
		return readClaude(ctx, name);
	} catch (error) {
		return { error };
	}
}

// Takes the entry from `from` to `to`, each `{ present, value, ours }`, and returns the fields of
// `to` that could not be stored. `earlier` is what the user would want back and `kept` the field of
// the recorded item that holds it. After a failure, what is in the file decides what happens.
function changeClaude(ctx, io, name, { from, to, earlier, kept }) {
	const guarded = [from, to].some((side) => side.present && !side.ours);
	const place = earlier.present
		? `the entry from before ${kept === "before" ? "this change" : "creedify"} is kept in ${SHOWN_STATE} (this item's "${kept}")`
		: null;
	let action = "remove";
	let ran = from.present ? removeClaude(ctx, io, name) : null;
	if (!ran?.failed && to.present) {
		action = "add-json";
		ran = addClaude(ctx, io, name, to);
	}
	const commandMissing = ran.failed?.code === COMMAND_NOT_FOUND;
	const wayOut = commandMissing && kept === "prior" && withoutClaude(name, to);
	const fail = (...lines) => {
		const error = new McpError(lines.filter(Boolean).join("\n"));
		throw Object.assign(error, { commandMissing });
	};
	let now = look(ctx, name);
	let problem = ran.failed
		? `claude mcp ${action} failed for ${name}: ${reasonOf(name, action, ran.failed, guarded)}`
		: null;
	if (now.error) fail(problem, now.error.message, place);

	const lost = reached(now, to);
	if (lost) {
		if (!problem) return lost;
		if (action === "add-json" || !now.present) {
			io.store.command(io.part, ran.argv);
		}
		if (kept === "prior") return lost;
		fail(problem, "~/.claude.json holds creedify's entry all the same");
	}
	if (!problem) {
		if (!now.present) problem = `after the change, ${name} is missing`;
		else if (!to.present) problem = `after the change, ${name} is still there`;
		else {
			problem = `after the change, ${name} differs in: ${differingFields(now.value, to.value).join(", ")}`;
		}
	}

	const stillThere = action === "remove" && now.present;
	let notBack = "putting the earlier entry back failed too";
	if (from.present && !now.present) {
		const { failed } = addClaude(ctx, io, name, from);
		if (failed) {
			notBack += `: ${reasonOf(name, "add-json", failed, guarded)}`;
		}
		now = look(ctx, name);
		if (now.error) {
			fail(problem, failed && notBack, now.error.message, place);
		}
	}

	const back =
		from.present && now.present ? missingFrom(now.value, from.value) : null;
	if (back) {
		const without = back.length ? ` without ${back.join(", ")}` : "";
		fail(
			problem,
			`what was there before ${stillThere ? "is still there" : "was put back"}${without}`,
			place,
			wayOut,
		);
	}
	fail(
		problem,
		from.present && !now.present && notBack,
		place,
		wayOut || (place && byHand(name, earlier.value, now.present)),
	);
}

// --- Codex ---

const codexFile = (ctx) => ctx.expand("~/.codex/config.toml");
// Its tables that are part of the entry. Any other table under the server is left alone.
const SIDE_TABLES = ["env", "http_headers", "env_http_headers"];

const isEntryTable = ({ path }) =>
	path.length === 0 || (path.length === 1 && SIDE_TABLES.includes(path[0]));

// The server's entry as `{ entry, text }`, and where it stands.
function parseCodex(text, name) {
	const fail = (reason) => {
		throw new McpError(
			`~/.codex/config.toml: MCP server ${name} cannot be read or changed safely: ${reason}`,
		);
	};
	let found;
	try {
		found = tablesUnder(text, ["mcp_servers", name]);
	} catch (error) {
		if (!(error instanceof SettingsError)) throw error;
		fail(error.message);
	}
	const { eol, tables } = found;
	const owned = tables.filter(isEntryTable);
	if (owned.some((table) => table.array)) fail("it has an array of tables");
	const nested = tables.find(
		({ path }) => path.length > 1 && SIDE_TABLES.includes(path[0]),
	);
	if (nested) fail(`${nested.path[0]} holds a table of its own`);

	const strings = (field, pairs) =>
		Object.fromEntries(
			pairs.map(([key, value]) => {
				if (key.length > 1) fail(`${field} has dotted keys`);
				if (typeof value !== "string") fail(`${field} must hold only strings`);
				return [key[0], value];
			}),
		);
	const fields = [];
	for (const table of owned) {
		const [side] = table.path;
		if (side) {
			const pairs = table.entries.map(({ key, value }) => [key, value]);
			fields.push([side, strings(side, pairs)]);
			continue;
		}
		for (const { key, value, pairs, raw } of table.entries) {
			if (key.length > 1) fail("it has dotted keys");
			const [field] = key;
			if (field === "tools") {
				fail("tools is not written as tables of its own");
			}
			if (SIDE_TABLES.includes(field)) {
				if (!pairs) fail(`${field} is not a table`);
				fields.push([field, strings(field, pairs)]);
			} else fields.push([field, value ?? { tomlRaw: raw }]);
		}
	}

	const entry = Object.fromEntries(
		fields.filter(
			([field, value]) =>
				!SIDE_TABLES.includes(field) || Object.keys(value).length > 0,
		),
	);
	if (entry.url !== undefined) entry.type ??= "http";

	const together = owned.every(
		(table, i) => table.index === owned[0].index + i,
	);
	const slice = ({ start, end }) => text.slice(start, end);
	const raw = !owned.length
		? ""
		: together
			? text.slice(owned[0].start, owned.at(-1).end)
			: owned
					.map(slice)
					.map((part) => (part.endsWith("\n") ? part : part + eol))
					.join(eol);
	return {
		current: owned.length ? present({ entry, text: raw }) : ABSENT,
		tables,
		owned,
	};
}

// A table that is not known to fit both transports must not be left beside the other one.
function refuseMisfit(name, { current, tables }, next) {
	if (!current.present) return;
	const isHttp = (entry) => entry.url !== undefined;
	if (isHttp(current.value.entry) === isHttp(next)) return;
	const other = tables.find(
		(table) => !isEntryTable(table) && table.path[0] !== "tools",
	);
	if (other) {
		throw new McpError(
			`~/.codex/config.toml: MCP server ${name} cannot be changed safely: its ${other.path.join(".")} table may not fit the other kind of server`,
		);
	}
}

function codexTables(name, entry) {
	const table = ["mcp_servers", name];
	if (entry.type === "http") {
		return [{ path: table, pairs: [["url", entry.url]] }];
	}
	const { command, args, env = {} } = entry;
	const main = [["command", command], ...(args ? [["args", args]] : [])];
	const pairs = Object.entries(env);
	return [
		{ path: table, pairs: main },
		...(pairs.length ? [{ path: [...table, "env"], pairs }] : []),
	];
}

// Whether two states of a Codex entry are written in the same way. Another change to the file can take
// the final newline.
export const sameText = (a, b) =>
	a.present && b.present && a.value.text.trimEnd() === b.value.text.trimEnd();

// --- Antigravity ---

const agyFile = (ctx) => ctx.expand("~/.gemini/config/mcp_config.json");

function parseAgy(ctx, name) {
	const path = agyFile(ctx);
	return inFile(ctx, path, () => {
		const text = readManaged(ctx, path);
		const doc = parseJson(text);
		const servers = getAt(doc, ["mcpServers"]);
		if (servers.present && !isObject(servers.value)) {
			throw new SettingsError("mcpServers is not an object");
		}
		const current = getAt(doc, ["mcpServers", name]);
		if (current.present && !isObject(current.value)) {
			throw new SettingsError(`mcpServers.${name} is not an object`);
		}
		return { path, text, doc, current };
	});
}

const agyEntry = (entry) =>
	entry.type === "http" ? { serverUrl: entry.url } : entry;

// --- All agents ---

export function readEntry(ctx, target, name) {
	if (target === "claude") return readClaude(ctx, name);
	if (target === "antigravity") return parseAgy(ctx, name).current;
	if (target === "codex") {
		const text = readManaged(ctx, codexFile(ctx)) ?? "";
		return parseCodex(text, name).current;
	}
	throw new McpError(`no such target: ${target}`);
}

const namesBeside = ({ tables }) =>
	tables
		.filter((table) => !isEntryTable(table))
		.map(({ path }) => path.join("."));

// The tables under a server that are no part of its entry, such as the approval of a tool.
// Creedify writes none, so they are the user's.
export function tablesBeside(ctx, target, name) {
	if (target !== "codex") return [];
	const text = readManaged(ctx, codexFile(ctx)) ?? "";
	return namesBeside(parseCodex(text, name));
}

function checkName(name) {
	if (!NAME.test(name)) {
		throw new McpError(
			`${JSON.stringify(name)} cannot name an MCP server: only letters, digits, _ and hyphens, and no leading hyphen`,
		);
	}
}

const itemKey = (target, name) => ({ kind: "mcp", target, location: name });

const recordedItem = (store, target, name) =>
	store.data.items.find(
		(item) =>
			item.kind === "mcp" && item.target === target && item.location === name,
	);

function beginItem({ store, part }, target, name, entry, current, makes) {
	const recorded = recordedItem(store, target, name);
	// A change that lost the entry and was never finished still holds the only record of it.
	const lost =
		!current.present &&
		recorded?.status === "pending" &&
		recorded.before?.present;
	store.begin({
		...itemKey(target, name),
		part,
		value: entry,
		origin: "added",
		prior: current,
		before: lost ? recorded.before : current,
		makes,
		// What an earlier restore could not bring back is no longer news after a new change.
		missing: undefined,
	});
}

// Writes a changed file, or deletes one that creedify made and that holds nothing again.
function writeFile(ctx, io, path, text, empty) {
	const created = fileOnRecord(ctx, io.store, path)?.created;
	writeManaged(ctx, io.store, io.backup, path, created && empty ? null : text);
}

export function writeEntry(ctx, io, target, name, entry) {
	checkName(name);
	const finish = () => io.store.finish(itemKey(target, name));
	const own = ownAgain(recordedItem(io.store, target, name)?.prior, entry);

	if (target === "claude") {
		const current = readClaude(ctx, name);
		const written = recordedItem(io.store, target, name)?.value;
		const ours =
			current.present &&
			written !== undefined &&
			sameEntry(current.value, written);
		if (current.present && !ours) {
			const fields = claudeWouldDrop(current.value);
			if (fields.length) {
				throw new McpError(
					`${name} in ~/.claude.json is left as it is: claude mcp add-json could not put it back, because it does not keep: ${fields.join(", ")}`,
				);
			}
		}
		const item = recordedItem(io.store, target, name);
		const kept = keepEdited(io.backup, item, current, entry);
		beginItem(io, target, name, entry, current);
		changeClaude(ctx, io, name, {
			from: { ...current, ours },
			to: { present: true, value: own ?? entry, ours: true },
			earlier: recordedItem(io.store, target, name).before,
			kept: "before",
		});
		finish();
		return { kept };
	}

	if (target === "codex") {
		const path = codexFile(ctx);
		const text = readManaged(ctx, path) ?? "";
		const found = parseCodex(text, name);
		refuseMisfit(name, found, entry);
		const { current, owned } = found;
		const { prior = current } = recordedItem(io.store, target, name) ?? {};
		// A removal puts the user's own entry back with all that is in it.
		const returning = sameText(prior, current) ? current.value.text : "";
		const next = inFile(ctx, path, () =>
			own
				? putBackTables(text, owned, own.text)
				: rewriteTables(text, owned, codexTables(name, entry), returning),
		);
		beginItem(io, target, name, entry, current);
		writeFile(ctx, io, path, next, false);
		return finish();
	}

	if (target === "antigravity") {
		const { path, doc, current } = parseAgy(ctx, name);
		const made = setAt(doc, ["mcpServers", name], own ?? agyEntry(entry));
		const makes = containersFor(ctx, path, made);
		beginItem(io, target, name, entry, current, makes);
		writeFile(ctx, io, path, printJson(doc), false);
		return finish();
	}

	throw new McpError(`no such target: ${target}`);
}

// Saves an entry of which no copy of its file is kept: Claude Code's user-level file is never
// copied, and another agent's copy can be gone. Returns the file, which may hold a token.
export function keepEntry(backup, name, entry, target = "claude") {
	checkName(name);
	const codex = target === "codex";
	const text = codex ? entry.text : `${JSON.stringify(entry, null, 2)}\n`;
	const file = `${name}.${codex ? "toml" : "json"}`;
	return backup.write(join(`${target}-mcp`, file), text);
}

// Whether a backup still holds the Codex or Antigravity entry that `prior` describes.
export function hasCopy(ctx, target, name, { value }) {
	const file = target === "codex" ? codexFile(ctx) : agyFile(ctx);
	const backups = join(ownFolder(ctx), "backups");
	const holds = (run) => {
		try {
			const copy = join(backups, run, homeRelative(ctx, file));
			const text = readManaged(ctx, copy);
			if (target === "codex") return text.includes(value.text.trim());
			const found = getAt(parseJson(text), ["mcpServers", name]);
			return isDeepStrictEqual(found.value, value);
		} catch {
			return false;
		}
	};
	try {
		return readdirSync(backups).some(holds);
	} catch {
		return false;
	}
}

// Whether a Claude Code entry is neither creedify's recorded value nor what was there before it,
// so that the record would not hold it once a change is finished.
export const isUnrecorded = ({ value, prior }, entry) =>
	!sameEntry(entry, value) && !(prior.present && sameEntry(entry, prior.value));

// Saves what the user made of creedify's entry, and what only a cut off change still holds,
// before a change writes over either. `staying` is what the machine will hold. Returns the files.
export function keepEdited(backup, item, current, staying) {
	if (item?.kind !== "mcp" || item.target !== "claude") return [];
	const held = [];
	for (const state of [current, item.before]) {
		if (!state?.present || !isUnrecorded(item, state.value)) continue;
		// What creedify itself put back, less the fields that could not be stored.
		if (item.missing && cameBack(state, item.prior)) continue;
		if (staying !== undefined && sameEntry(state.value, staying)) continue;
		if (held.some((entry) => sameEntry(state.value, entry))) continue;
		held.push(state.value);
	}
	return held.map((entry) => keepEntry(backup, item.location, entry));
}

// Returns nothing when the item is done with. When Claude Code could not take back some fields, the
// first call returns `{ missing, note }` and keeps the item, so that the whole entry stays on record.
export function restoreEntry(ctx, io, target, name, prior) {
	checkName(name);
	const key = itemKey(target, name);
	let kept = [];

	if (target === "claude") {
		const current = readClaude(ctx, name);
		const item = recordedItem(io.store, target, name);
		const staying = prior.present ? prior.value : undefined;
		kept = keepEdited(io.backup, { ...item, prior }, current, staying);
		io.store.startRemoval(key);
		const lost =
			reached(current, prior) ??
			changeClaude(ctx, io, name, {
				from: {
					...current,
					ours: current.present && sameEntry(current.value, item.value),
				},
				to: { ...prior, ours: false },
				earlier: prior,
				kept: "prior",
			});
		if (lost.length && !item.missing) {
			item.missing = lost;
			io.store.save();
			return {
				missing: lost,
				kept,
				note: `${name}: the entry from before creedify is back without ${lost.join(", ")}, which claude mcp add-json cannot store. The whole entry stays in ${SHOWN_STATE} (this item's "prior") until it is removed once more.`,
			};
		}
	} else if (target === "codex") {
		const path = codexFile(ctx);
		const text = readManaged(ctx, path) ?? "";
		const found = parseCodex(text, name);
		const beside = namesBeside(found);
		if (prior.present) refuseMisfit(name, found, prior.value.entry);
		else if (beside.length) {
			// They are the user's, and one left without its server stops Codex.
			throw new McpError(
				`~/.codex/config.toml: MCP server ${name} is not deleted, because creedify did not write ${beside.join(", ")} under it`,
			);
		}
		const next = inFile(ctx, path, () =>
			prior.present
				? putBackTables(text, found.owned, prior.value.text)
				: spliceTables(text, found.owned, null),
		);
		io.store.startRemoval(key);
		if (next !== text) {
			writeFile(ctx, io, path, next, isEmptyToml(next));
		}
	} else if (target === "antigravity") {
		const { path, doc, current } = parseAgy(ctx, name);
		io.store.startRemoval(key);
		if (prior.present) setAt(doc, ["mcpServers", name], prior.value);
		else if (current.present) {
			deleteAt(
				doc,
				["mcpServers", name],
				containersOf(ctx, io.store, path).filter(
					(at) => at.join(".") === "mcpServers",
				),
			);
		}
		if (prior.present || current.present) {
			writeFile(ctx, io, path, printJson(doc), isEmptyJson(doc));
		}
		forgetContainersIn(ctx, io.store, path);
	} else {
		throw new McpError(`no such target: ${target}`);
	}

	io.store.drop(key);
	return kept.length ? { kept } : undefined;
}
