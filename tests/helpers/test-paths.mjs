import { join, resolve } from "node:path";

export const repoRoot = resolve(import.meta.dirname, "..", "..");

export function scriptPath(name) {
	return join(repoRoot, "scripts", name);
}

export function repoFilePath(name) {
	return join(repoRoot, name);
}
