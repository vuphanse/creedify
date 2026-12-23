import { appendFileSync } from "node:fs";
import { boxPaths, callRecord } from "./box.mjs";

// What the file in a sandbox's bin does: log the call, then act as that command.
export async function run(cmd, root) {
	const args = process.argv.slice(2);
	const call = { cmd, args, home: process.env.HOME };
	appendFileSync(boxPaths(root).calls, callRecord(call));
	const stand = await import(`./${cmd}.mjs`);
	stand.default(args, root);
}
