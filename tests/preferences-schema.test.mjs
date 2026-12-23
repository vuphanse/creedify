import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { repoFilePath } from "./helpers/test-paths.mjs";

const EXPECTED_HARD = [
	"describe-approach-before-coding",
	"ask-when-unsure",
	"stop-after-spec-or-plan",
	"break-large-tasks",
	"ask-time-budget-for-long-plans",
	"design-discussions-full-options",
	"tdd-for-features-and-bugs",
	"list-edge-cases-after-code",
	"tests-use-one-temp-root-per-run",
	"run-ci-checks-before-push",
	"verify-user-facing-fix-live",
	"releases-need-explicit-approval",
	"comments-explain-why",
	"reflect-on-corrections",
	"keep-engineering-caches-in-cleanup",
	"remind-required-env-vars",
	"subagent-model-default",
	"no-coauthored-by-in-commits",
	"compact-review-handoff-format",
];

function readJson(relativePath) {
	return JSON.parse(readFileSync(repoFilePath(relativePath), "utf8"));
}

test("shared config files expose the expected top-level structure", () => {
	for (const relativePath of [
		"preferences/base.json",
		"preferences/profiles/minimal.json",
		"preferences/profiles/personal.json",
		"preferences/local.example.json",
	]) {
		const data = readJson(relativePath);
		assert.ok(data.preferences);
		assert.ok(Array.isArray(data.preferences.hard));
		assert.ok(Array.isArray(data.preferences.conditional));
		assert.ok(Array.isArray(data.preferences.repeatableActions));
		assert.ok(Array.isArray(data.preferences.conflictResolutions));
	}
});

test("personal profile carries the expected rules", () => {
	const personal = readJson("preferences/profiles/personal.json");
	const { hard, conditional } = personal.preferences;

	assert.deepEqual(
		hard.map((r) => r.id),
		EXPECTED_HARD,
	);
	assert.equal(hard.length, 19);
	assert.deepEqual(
		conditional.map((r) => r.id),
		[
			"extract-repeated-review-code",
			"refine-tests-with-existing-helpers",
			"local-docs-default-root",
		],
	);
	assert.ok(!JSON.stringify(personal).includes("ai-pref-nsync"));
	for (const moved of hard.slice(-2)) {
		assert.equal(moved.source, "shared-profile");
	}
});
