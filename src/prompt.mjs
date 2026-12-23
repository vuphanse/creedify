import { emitKeypressEvents } from "node:readline";
import { onProcessEnd } from "./context.mjs";

const HIDE_CURSOR = "\x1b[?25l";
const SHOW_CURSOR = "\x1b[?25h";
// The options that change nothing, where a question's cursor starts.
const SAFE_OPTIONS = ["skip", "theirs", "no"];

// A line wider than the terminal takes several rows, and a redraw has to move up over each.
function rowCount(lines, columns) {
	return lines.reduce(
		(sum, line) => sum + Math.max(1, Math.ceil(line.length / columns)),
		0,
	);
}

const move = (cursor, step, length) => (cursor + step + length) % length;

const arrow = (key) => ({ up: -1, k: -1, down: 1, j: 1 })[key.name] ?? 0;

const pointer = (here) => (here ? ">" : " ");

// Draws `view()` and hands each key to `press` until it returns an answer, leaving the terminal as it was.
function ask(input, output, view, press) {
	return new Promise((resolve, reject) => {
		let rows = 0;
		let done = false;

		const draw = () => {
			const lines = view();
			const back = rows ? `\x1b[${rows}A\r\x1b[J` : "";
			output.write(`${back}${lines.join("\n")}\n`);
			rows = rowCount(lines, output.columns || 80);
		};
		const restore = () => {
			input.setRawMode(false);
			output.write(SHOW_CURSOR);
		};
		const end = (settle, value) => {
			if (done) return;
			done = true;
			withdraw();
			input.removeListener("keypress", onKey);
			input.removeListener("end", onClose);
			input.removeListener("error", onError);
			input.pause();
			try {
				restore();
			} catch (error) {
				return reject(settle === reject ? value : error);
			}
			settle(value);
		};
		const onKey = (text, key = {}) => {
			try {
				if (key.ctrl && key.name === "c") {
					// Exiting runs the restore below and whatever else waits for the end.
					process.exit(130);
				}
				const answer = press(key, text);
				draw();
				if (answer) end(resolve, answer.value);
			} catch (error) {
				end(reject, error);
			}
		};
		const onError = (error) => end(reject, error);
		const onClose = () => onError(new Error("the terminal was closed"));

		const withdraw = onProcessEnd(restore);
		try {
			emitKeypressEvents(input);
			input.setRawMode(true);
			output.write(HIDE_CURSOR);
			input.on("keypress", onKey);
			input.on("end", onClose);
			input.on("error", onError);
			input.resume();
			draw();
		} catch (error) {
			end(reject, error);
		}
	});
}

const accepts = (key) => key.name === "return" || key.name === "enter";

export function createTerminalPrompter(input, output) {
	return {
		checklist({ title, items }) {
			const ticks = items.map((item) => item.ticked);
			let cursor = 0;
			const view = () => [
				title,
				...items.map(
					(item, i) =>
						`${pointer(i === cursor)} [${ticks[i] ? "x" : " "}] ${item.label}`,
				),
				"(arrows move, space ticks, enter accepts)",
			];
			return ask(input, output, view, (key) => {
				if (accepts(key)) {
					const picked = items.filter((item, i) => ticks[i]);
					return { value: picked.map((item) => item.id) };
				}
				if (!items.length) return;
				if (key.name === "space") ticks[cursor] = !ticks[cursor];
				cursor = move(cursor, arrow(key), items.length);
			});
		},
		choose({ text, options }) {
			let cursor = Math.max(
				0,
				options.findIndex((option) => SAFE_OPTIONS.includes(option.id)),
			);
			const view = () => [
				text,
				...options.map(
					(option, i) => `${pointer(i === cursor)} ${option.label}`,
				),
				"(arrows move, enter accepts)",
			];
			return ask(input, output, view, (key) => {
				if (accepts(key)) return { value: options[cursor].id };
				cursor = move(cursor, arrow(key), options.length);
			});
		},
		confirm(text) {
			let answer = "";
			const view = () => [`${text} [y/N]${answer}`];
			return ask(input, output, view, (key, typed) => {
				const yes = typed === "y" || typed === "Y";
				const no =
					typed === "n" ||
					typed === "N" ||
					key.name === "escape" ||
					accepts(key);
				if (!yes && !no) return;
				answer = yes ? " yes" : " no";
				return { value: yes };
			});
		},
	};
}
