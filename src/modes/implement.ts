import type { Mode } from "../types.js";
import { debugConfig } from "./debug.js";
import { deployConfig } from "./deploy.js";
import { designConfig } from "./design.js";
import { researchConfig } from "./research.js";
import { reviewConfig } from "./review.js";
import { summarizeConfig } from "./summarize.js";
import { testConfig } from "./test.js";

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
	design: designConfig,
	test: testConfig,
	review: reviewConfig,
	deploy: deployConfig,
	debug: debugConfig,
	summarize: summarizeConfig,
	research: researchConfig,
};

export function getModeConfig(mode: Mode): ModeConfig {
	return MODE_CONFIGS[mode];
}

export function getModeDescriptions(): string {
	return Object.values(MODE_CONFIGS)
		.map((m) => `  ${m.name.padEnd(12)} ${m.description}`)
		.join("\n");
}
