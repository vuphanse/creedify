import { join } from "node:path";
import { globalPrefix, installStandIn, unsupported } from "./box.mjs";

export default function bun(args, root) {
	const given = args.join(" ");
	if (given === "pm bin -g") {
		process.stdout.write(`${join(globalPrefix(root), "bin")}\n`);
	} else if (given.startsWith("add -g ")) {
		installStandIn("bun", args, root, { shakespii: "shakespii" });
	} else unsupported("bun", args);
}
