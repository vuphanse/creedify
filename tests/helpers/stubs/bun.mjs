import { installStandIn, unsupported } from "./box.mjs";

export default function bun(args, root) {
	if (!args.join(" ").startsWith("add -g ")) return unsupported("bun", args);
	installStandIn("bun", args, root, { shakespii: "shakespii" });
}
