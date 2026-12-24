// Loaded into a script before it starts, by startHeld. A script sleeps only after it found a lock
// held by a live run, so there it says so, and tries again when the test tells it to. Neither
// depends on how fast either process is.
import { syncBuiltinESMExports } from "node:module";
import timers from "node:timers/promises";

timers.setTimeout = () =>
	new Promise((goOn) => {
		process.once("message", goOn);
		process.send("waits");
	});
syncBuiltinESMExports();
