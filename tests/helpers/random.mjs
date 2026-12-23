// A seeded generator, so that a failing round can be run again.
export function random(seed) {
	let state = seed >>> 0;
	const next = () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
	};
	const int = (below) => Math.floor(next() * below);
	const pick = (items) => items[int(items.length)];
	const chance = (odds) => next() < odds;
	return { int, pick, chance };
}
