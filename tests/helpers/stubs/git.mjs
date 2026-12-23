import { spawnSync } from "node:child_process";
import { readSettings } from "./box.mjs";

export default function git(args, root) {
	const { realGit } = readSettings(root);
	const result = spawnSync(realGit, args, { stdio: "inherit" });
	process.exitCode = result.status ?? 1;
}
