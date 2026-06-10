import type { Mode } from "../types.js";

export interface ModeConfig {
	name: Mode;
	description: string;
	defaultSkillPath: string;
}

const MODE_CONFIGS: Record<Mode, ModeConfig> = {
	implement: {
		name: "implement",
		description: "Write code — diffs, commits, implementation",
		defaultSkillPath: "implement/SKILL.md",
	},
	design: {
		name: "design",
		description: "Plan, scope, architect — plan docs, diagrams, specs",
		defaultSkillPath: "design/SKILL.md",
	},
	test: {
		name: "test",
		description: "Write or run tests — test files, test runs",
		defaultSkillPath: "test/SKILL.md",
	},
	review: {
		name: "review",
		description: "Critique, audit — review reports",
		defaultSkillPath: "review/SKILL.md",
	},
	deploy: {
		name: "deploy",
		description: "Ship, release — deploy logs, infrastructure changes",
		defaultSkillPath: "deploy/SKILL.md",
	},
	debug: {
		name: "debug",
		description: "Find/fix a bug — diagnosis + patch",
		defaultSkillPath: "debug/SKILL.md",
	},
	summarize: {
		name: "summarize",
		description: "Compress, recap — briefs, summaries",
		defaultSkillPath: "summarize/SKILL.md",
	},
	research: {
		name: "research",
		description: "Investigate, learn — cited reports, explorations",
		defaultSkillPath: "research/SKILL.md",
	},
};

export function getModeConfig(mode: Mode): ModeConfig {
	return MODE_CONFIGS[mode];
}

export function getModeDescriptions(): string {
	return Object.values(MODE_CONFIGS)
		.map((m) => `  ${m.name.padEnd(12)} ${m.description}`)
		.join("\n");
}
