import js from "@eslint/js";
import globals from "globals";

export default [
	{
		ignores: [
			".ai-whisper/",
			".worktrees/",
			"docs/specs/",
			"docs/superpowers/",
			"parts/*/skills/",
		],
	},
	js.configs.recommended,
	{
		languageOptions: {
			ecmaVersion: 2024,
			sourceType: "module",
			globals: globals.node,
		},
	},
];
