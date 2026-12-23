import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { boxPaths, globalPrefix, installStandIn, unsupported } from "./box.mjs";

// npm takes its settings from the environment in either case.
const setting = (name) =>
	Object.entries(process.env).find(
		([key]) => key.toLowerCase() === `npm_config_${name}`,
	)?.[1];

// The real one leaves a log in its cache for every command but the one that names its version.
function writeLog(args) {
	if (["-v", "--version"].includes(args.join(" "))) return;
	const cache = setting("cache") ?? join(process.env.HOME, ".npm");
	const logs = setting("logs_dir") ?? join(cache, "_logs");
	mkdirSync(logs, { recursive: true });
	writeFileSync(
		join(logs, `${Date.now()}-${process.pid}-debug-0.log`),
		`${args.join(" ")}\n`,
	);
}

export default function npm(args, root) {
	writeLog(args);
	const given = args.join(" ");
	if (given === "root -g") {
		const { npmRoot } = boxPaths(root);
		mkdirSync(npmRoot, { recursive: true });
		process.stdout.write(`${npmRoot}\n`);
	} else if (given === "prefix -g") {
		process.stdout.write(`${globalPrefix(root)}\n`);
	} else if (given.startsWith("install -g ")) {
		installStandIn("npm", args, root, {
			"ai-whisper": "whisper",
			"ai-cortex": "ai-cortex",
		});
	} else unsupported("npm", args);
}
