import { versionOnly } from "./box.mjs";

export default function aiCortex(args, root) {
	versionOnly("ai-cortex", args, root, (version) => `ai-cortex ${version}`);
}
