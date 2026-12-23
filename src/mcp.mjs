// Reads, writes and puts back the one MCP server entry that goes by a given name, for each agent.
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { attempt, homeRelative, readManaged, writeManaged } from "./files.mjs";
import {
	deleteAt,
	getAt,
	parseJson,
	printJson,
	setAt,
	SettingsError,
} from "./json-settings.mjs";
import { spliceTables, tableBlock, tablesUnder } from "./toml-settings.mjs";

// The only names that every agent takes and that no command can read as an option.
const NAME = /^\w[\w-]*$/;
const SHOWN_STATE = "~/.creedify/state.json";

export class McpError extends Error {
	name = "McpError";
}

const isObject = (value) =>
	value !== null && typeof value === "object" && !Array.isArray(value);

const ABSENT = { present: false };
const present = (value) => ({ present: true, value });

// A `{ entry, text }` pair, as read from Codex, stands for its entry.
function comparable(given) {
	const entry =
		Object.keys(given).sort().join() === "entry,text" ? given.entry : given;
	const { serverUrl, ...rest } = entry;
	const named =
		serverUrl === undefined || rest.url !== undefined
			? entry
			: { type: "http", ...rest, url: serverUrl };
	return {
		type: "stdio",
		args: [],
		env: {},
		...(named.type === "http" && { headers: {} }),
		...named,
	};
}

export function differingFields(a, b) {
	const [left, right] = [comparable(a), comparable(b)];
	return Object.keys({ ...left, ...right })
		.filter((field) => !isDeepStrictEqual(left[field], right[field]))
		.sort();
}

export const sameEntry = (a, b) => differingFields(a, b).length === 0;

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

// The file also holds account data: nothing from it but the named entry may leave this function,
// an error message included, and it is never copied.
function readClaude(ctx, name) {
	const path = ctx.expand("~/.claude.json");
	const fail = (problem) => {
		throw new McpError(`${ctx.tilde(path)}: ${problem}`);
	};
	const text = attempt(ctx, "read", path, () => {
		try {
			return readFileSync(path, "utf8");
		} catch (error) {
			if (error.code === "ENOENT") return null;
			throw error;
		}
	});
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

const stringsIn = (value) =>
	typeof value === "string"
		? [value]
		: Object.values(value ?? {}).flatMap(stringsIn);

// Takes every value of an earlier entry out of a command's message, which may repeat what it was given.
function withoutValues(message, entries) {
	const values = entries
		.flatMap((entry) =>
			Object.entries(entry)
				.filter(([field]) => field !== "type" && field !== "command")
				.flatMap(([, value]) => stringsIn(value)),
		)
		.filter(Boolean)
		.flatMap((value) => [value, JSON.stringify(value).slice(1, -1)])
		.sort((a, b) => b.length - a.length);
	let out = message;
	for (const value of values) {
		// A very short value is hidden only where it stands alone, or the message would be unreadable.
		const pattern =
			value.length < 4
				? new RegExp(
						`(?<!\\w)${value.replace(/[$()*+.?[\\\]^{|}]/g, "\\$&")}(?!\\w)`,
						"g",
					)
				: value;
		out = out.replaceAll(pattern, "…");
	}
	return out;
}

// Null when the command did its work, else what it said.
function runClaude(ctx, io, args, input) {
	const argv = ["claude", "mcp", ...args];
	const { code, stdout, stderr } = ctx.run(argv, { input });
	if (code !== 0) return (stderr || stdout).trim() || `exit code ${code}`;
	io.store.command(io.part, argv);
	return null;
}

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

// Takes the entry from `from` to `to`, each `{ present, value, ours }`. `kept` is the field of the
// recorded item that holds what the user would want back.
function changeClaude(ctx, io, name, { from, to, kept }) {
	const theirs = [from, to]
		.filter((side) => side.present && !side.ours)
		.map((side) => side.value);
	const said = (action, message) =>
		`claude mcp ${action} failed for ${name}: ${withoutValues(message, theirs)}`;

	if (from.present) {
		const failed = runClaude(ctx, io, ["remove", "-s", "user", name]);
		if (failed) throw new McpError(said("remove", failed));
	}
	if (to.present) {
		const failed = addClaude(ctx, io, name, to);
		if (failed) {
			let message = said("add-json", failed);
			const byHand = `\nit is kept in ${SHOWN_STATE} (this item's "${kept}"); outside the agent session, run \`claude mcp add-json -s user ${name} -\` and give it that entry as input`;
			if (from.present) {
				const again = addClaude(ctx, io, name, from);
				const now = readClaude(ctx, name);
				if (!again && now.present && sameEntry(now.value, from.value)) {
					message += `\nwhat was there before was put back; the entry from before creedify's change is kept in ${SHOWN_STATE}`;
				} else {
					const why = again ? `: ${withoutValues(again, theirs)}` : "";
					message += `\nputting the earlier entry back failed too${why}${byHand}`;
				}
			} else if (kept === "prior") message += byHand;
			throw new McpError(message);
		}
	}

	const now = readClaude(ctx, name);
	if (now.present !== to.present) {
		throw new McpError(
			`after the change, ${name} is ${now.present ? "still there" : "missing"}`,
		);
	}
	if (now.present && !sameEntry(now.value, to.value)) {
		throw new McpError(
			`after the change, ${name} differs in: ${differingFields(now.value, to.value).join(", ")}`,
		);
	}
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
		eol,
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

function codexBlock(name, entry, eol) {
	const table = ["mcp_servers", name];
	if (entry.type === "http") {
		return tableBlock([{ path: table, pairs: [["url", entry.url]] }], eol);
	}
	const { command, args, env = {} } = entry;
	const main = [["command", command], ...(args ? [["args", args]] : [])];
	const pairs = Object.entries(env);
	return tableBlock(
		[
			{ path: table, pairs: main },
			...(pairs.length ? [{ path: [...table, "env"], pairs }] : []),
		],
		eol,
	);
}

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

function beginItem({ store, part }, target, name, entry, current) {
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
		prior: current,
		before: lost ? recorded.before : current,
	});
	return recorded?.value;
}

// Writes a changed file, or deletes one that creedify made and that holds nothing again.
function writeFile(ctx, io, path, text, empty) {
	const created = io.store.data.files[homeRelative(ctx, path)]?.created;
	writeManaged(ctx, io.store, io.backup, path, created && empty ? null : text);
}

export function writeEntry(ctx, io, target, name, entry) {
	checkName(name);
	const finish = () => io.store.finish(itemKey(target, name));

	if (target === "claude") {
		const current = readClaude(ctx, name);
		const earlier = beginItem(io, target, name, entry, current);
		const ours =
			current.present &&
			earlier !== undefined &&
			sameEntry(current.value, earlier);
		changeClaude(ctx, io, name, {
			from: { ...current, ours },
			to: { present: true, value: entry, ours: true },
			kept: "before",
		});
		return finish();
	}

	if (target === "codex") {
		const path = codexFile(ctx);
		const text = readManaged(ctx, path) ?? "";
		const found = parseCodex(text, name);
		refuseMisfit(name, found, entry);
		const next = inFile(ctx, path, () =>
			spliceTables(text, found.owned, codexBlock(name, entry, found.eol)),
		);
		beginItem(io, target, name, entry, found.current);
		writeFile(ctx, io, path, next, false);
		return finish();
	}

	if (target === "antigravity") {
		const { path, doc, current } = parseAgy(ctx, name);
		const made = setAt(doc, ["mcpServers", name], agyEntry(entry));
		beginItem(io, target, name, entry, current);
		writeFile(ctx, io, path, printJson(doc), false);
		if (made.length) {
			io.store.data.files[homeRelative(ctx, path)].containers.push(...made);
			io.store.save();
		}
		return finish();
	}

	throw new McpError(`no such target: ${target}`);
}

export function restoreEntry(ctx, io, target, name, prior) {
	checkName(name);
	const key = itemKey(target, name);

	if (target === "claude") {
		const current = readClaude(ctx, name);
		io.store.startRemoval(key);
		const { value } = recordedItem(io.store, target, name);
		const done =
			current.present === prior.present &&
			(!current.present || sameEntry(current.value, prior.value));
		if (!done) {
			changeClaude(ctx, io, name, {
				from: {
					...current,
					ours: current.present && sameEntry(current.value, value),
				},
				to: { ...prior, ours: false },
				kept: "prior",
			});
		}
	} else if (target === "codex") {
		const path = codexFile(ctx);
		const text = readManaged(ctx, path) ?? "";
		const found = parseCodex(text, name);
		if (prior.present) refuseMisfit(name, found, prior.value.entry);
		// With nothing to go back to, every table goes: one left without its server stops Codex.
		const next = inFile(ctx, path, () =>
			prior.present
				? spliceTables(text, found.owned, prior.value.text, {
						verbatim: true,
					})
				: spliceTables(text, found.tables, null),
		);
		io.store.startRemoval(key);
		if (next !== text) {
			writeFile(ctx, io, path, next, !next.replace(/^\uFEFF/, "").trim());
		}
	} else if (target === "antigravity") {
		const { path, doc, current } = parseAgy(ctx, name);
		io.store.startRemoval(key);
		if (prior.present) setAt(doc, ["mcpServers", name], prior.value);
		else if (current.present) {
			const made = io.store.data.files[homeRelative(ctx, path)]?.containers;
			deleteAt(
				doc,
				["mcpServers", name],
				(made ?? []).filter((at) => at.join(".") === "mcpServers"),
			);
		}
		if (prior.present || current.present) {
			const empty = Object.keys(doc.data).length === 0;
			writeFile(ctx, io, path, printJson(doc), empty);
		}
	} else {
		throw new McpError(`no such target: ${target}`);
	}

	io.store.drop(key);
}
