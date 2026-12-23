import { mkdirSync } from "node:fs";
import { boxPaths, globalPrefix, installStandIn, unsupported } from "./box.mjs";

export default function npm(args, root) {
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
