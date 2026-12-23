// Antigravity reads a session-start hook's answer in a shape of its own, so this puts what Claude
// Code's two ai-cortex session-start hooks say into that shape.
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";

const ORIENTATION =
	"RULE: Before any codebase exploration with a shell command, call the rehydrate_project tool of the ai-cortex MCP server for project orientation. Its suggest_files, suggest_files_deep, suggest_files_semantic, blast_radius, index_project, recall_memory, get_memory, record_memory, deprecate_memory and confirm_memory tools find files and keep project memory. Only fall back to ls/grep/rg after ai-cortex or when ai-cortex is insufficient.";
// The hook gets 15 seconds for all of it.
const INPUT_WAIT = 1_000;
const AI_CORTEX_WAIT = 10_000;

function readInput() {
	return new Promise((done) => {
		let text = "";
		const finish = () => {
			clearTimeout(timer);
			process.stdin.destroy();
			done(text);
		};
		const timer = setTimeout(finish, INPUT_WAIT);
		process.stdin.setEncoding("utf8");
		process.stdin.on("data", (chunk) => (text += chunk));
		process.stdin.on("end", finish);
		process.stdin.on("error", finish);
	});
}

// Workflow rules are kept per repo, so ai-cortex has to run in the session's one.
function projectFolder(input) {
	try {
		const { workspacePaths, cwd } = JSON.parse(input);
		const folder = workspacePaths?.[0] ?? cwd;
		return statSync(folder).isDirectory() ? folder : undefined;
	} catch {
		return undefined;
	}
}

function workflowRules(cwd) {
	try {
		const { status, stdout } = spawnSync(
			"ai-cortex",
			// Two arguments: ai-cortex does not read the "--format=hook" spelling.
			["memory", "list-workflow-rules", "--format", "hook"],
			{
				cwd,
				encoding: "utf8",
				timeout: AI_CORTEX_WAIT,
				killSignal: "SIGKILL",
				stdio: ["ignore", "pipe", "ignore"],
			},
		);
		return status === 0 ? rulesIn(stdout) : "";
	} catch {
		return "";
	}
}

function rulesIn(output) {
	let answer;
	try {
		answer = JSON.parse(output);
	} catch {
		// Were ai-cortex to answer in plain text, the rules would be lost without a word.
		return output.trim();
	}
	const said = answer?.hookSpecificOutput?.additionalContext;
	return typeof said === "string" ? said : "";
}

const rules = workflowRules(projectFolder(await readInput()));
const systemMessage = [ORIENTATION, rules].filter(Boolean).join("\n\n");
// Antigravity may stop reading before the answer is out.
process.stdout.on("error", () => {});
process.stdout.write(
	`${JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage } }] })}\n`,
);
