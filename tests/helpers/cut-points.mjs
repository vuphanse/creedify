// Copies the home before every write of a run made in process, which is what a run that was cut
// off there would leave.
import { createHash } from "node:crypto";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join, relative, sep } from "node:path";
import { walk } from "./sandbox.mjs";

const WRITERS = [
	"appendFileSync",
	"chmodSync",
	"copyFileSync",
	"cpSync",
	"linkSync",
	"mkdirSync",
	"openSync",
	"renameSync",
	"rmdirSync",
	"rmSync",
	"symlinkSync",
	"unlinkSync",
	"writeFileSync",
];

function fingerprint(folder) {
	const hash = createHash("sha256");
	for (const path of walk(folder)) {
		const name = relative(folder, path);
		// Lock files, backups and what is half built do not change what the next run does.
		if (/^\.creedify[/\\](lock|backups)/.test(name)) continue;
		if (/(^|[/\\])\.creedify-[0-9a-f]{12}(\.tmp)?($|[/\\])/.test(name))
			continue;
		const stat = fs.lstatSync(path);
		hash.update(`${name}\0${stat.mode}\0`);
		if (stat.isSymbolicLink()) hash.update(fs.readlinkSync(path));
		else if (stat.isFile()) hash.update(fs.readFileSync(path));
		hash.update("\0");
	}
	return hash.digest("hex");
}

export const copyHome = (from, to) => {
	fs.rmSync(to, { recursive: true, force: true });
	fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true });
};

// Runs `run` and gives the folders, under `into`, holding each different state that `home` was in.
export async function cutPoints(home, into, run) {
	const real = Object.fromEntries(WRITERS.map((name) => [name, fs[name]]));
	const seen = new Map();
	let busy = false;
	const keep = () => {
		const state = fingerprint(home);
		if (seen.has(state)) return;
		const folder = join(into, String(seen.size));
		copyHome(home, folder);
		seen.set(state, folder);
	};
	for (const name of WRITERS) {
		fs[name] = (...args) => {
			const inHome = args.some(
				(arg) => typeof arg === "string" && arg.startsWith(home + sep),
			);
			if (inHome && !busy) {
				busy = true;
				try {
					keep();
				} finally {
					busy = false;
				}
			}
			return real[name](...args);
		};
	}
	syncBuiltinESMExports();
	try {
		await run();
	} finally {
		Object.assign(fs, real);
		syncBuiltinESMExports();
	}
	keep();
	return [...seen.values()];
}
