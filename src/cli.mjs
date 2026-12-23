import { parseArgs } from "node:util";
import { install } from "./install.mjs";

export const USAGE = `Usage: ./install.sh [--parts <ids>] [--targets <ids>] [--extra-parts <dir>] [--yes] [--install-clis] [--dry-run]
       ./install.sh remove [<part ids>] [--yes] [--dry-run]`;

export class UsageError extends Error {
	name = "UsageError";
}

const OPTIONS = {
	parts: { type: "string", multiple: true },
	targets: { type: "string", multiple: true },
	"extra-parts": { type: "string", multiple: true },
	yes: { type: "boolean", default: false },
	"dry-run": { type: "boolean", default: false },
	"install-clis": { type: "boolean", default: false },
};
const INSTALL_ONLY = ["parts", "targets", "extra-parts", "install-clis"];

// Null when nothing was named, which a later step reads differently from a list.
function idList(values, name) {
	if (!values.length) return null;
	const ids = values
		.flatMap((value) => value.split(","))
		.map((id) => id.trim())
		.filter(Boolean);
	if (!ids.length) throw new UsageError(`${name} names nothing`);
	return [...new Set(ids)];
}

function readArgs(argv) {
	try {
		return parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
	} catch (error) {
		if (!error.code?.startsWith("ERR_PARSE_ARGS_")) throw error;
		throw new UsageError(error.message);
	}
}

export function parseCommand(argv) {
	const { values, positionals } = readArgs(argv);
	const [first, ...named] = positionals;
	const remove = first === "remove";
	if (first !== undefined && !remove) {
		throw new UsageError(`unknown argument '${first}'`);
	}
	if (remove) {
		const extra = INSTALL_ONLY.find((name) => values[name]);
		if (extra) throw new UsageError(`remove does not take --${extra}`);
	}
	const extraParts = values["extra-parts"] ?? [];
	if (extraParts.includes("")) {
		throw new UsageError("--extra-parts names nothing");
	}
	return {
		action: remove ? "remove" : "install",
		parts: remove
			? idList(named, "remove")
			: idList(values.parts ?? [], "--parts"),
		targets: idList(values.targets ?? [], "--targets"),
		extraParts,
		yes: values.yes,
		dryRun: values["dry-run"],
		installClis: values["install-clis"],
	};
}

export async function main(argv, ctx) {
	let command;
	try {
		command = parseCommand(argv);
	} catch (error) {
		if (!(error instanceof UsageError)) throw error;
		ctx.out(`creedify: ${error.message}\n${USAGE}`);
		return 2;
	}
	if (command.action === "install") return install(command, ctx);
	ctx.out(`creedify: ${command.action} is not available yet.`);
	return 2;
}
