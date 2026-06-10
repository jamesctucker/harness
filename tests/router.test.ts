import { beforeEach, describe, expect, it } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Router } from "../src/router.js";
import type { Classification, ModelConfig, TaskContext } from "../src/types.js";

const testRoutingRules = `
version: 1

defaults:
  fallback_chain: [deepseek-v4-flash, deepseek-v4-pro]
  classifier_min_confidence: 0.6
  below_confidence_action: implement

rules:
  - id: implement-default
    mode: implement
    model: deepseek-v4-pro
    fallback: glm-5.1
    conditions:
      - when: {reasoning_greater_than: 2}
        model: deepseek-v4-pro
      - when: {estimated_diff_lines_less_than: 50, reasoning_less_than: 2}
        model: deepseek-v4-flash
      - when: {estimated_diff_lines_less_than: 50}
        model: deepseek-v4-flash
      - when: {estimated_diff_lines_less_than: 200}
        model: deepseek-v4-pro

  - id: test-default
    mode: test
    model: deepseek-v4-flash
    fallback: deepseek-v4-pro
`;

const testModels = new Map<string, ModelConfig>([
	[
		"deepseek-v4-pro",
		{
			id: "deepseek-v4-pro",
			transport: "deepseek",
			model: "deepseek-chat-v4-pro",
			capabilities: ["tool_use", "json_mode", "streaming", "reasoning"],
			costPer1mInput: 0.5,
			costPer1mOutput: 2.0,
		},
	],
	[
		"deepseek-v4-flash",
		{
			id: "deepseek-v4-flash",
			transport: "deepseek",
			model: "deepseek-chat-v4-flash",
			capabilities: ["json_mode", "streaming"],
			costPer1mInput: 0.1,
			costPer1mOutput: 0.5,
		},
	],
	[
		"glm-5.1",
		{
			id: "glm-5.1",
			transport: "opencode-go",
			model: "glm-5.1",
			capabilities: ["tool_use", "streaming"],
		},
	],
]);

let tempDir: string;

beforeEach(() => {
	tempDir = join(tmpdir(), `harness-test-${Date.now()}`);
	mkdirSync(tempDir, { recursive: true });
	writeFileSync(join(tempDir, "routing-rules.yml"), testRoutingRules);
});

describe("Router", () => {
	it("routes implement mode to deepseek-v4-pro by default", () => {
		const router = new Router(join(tempDir, "routing-rules.yml"), testModels);
		router.setModels(testModels);

		const classification: Classification = {
			mode: "implement",
			confidence: 0.92,
			reasoning: "Code implementation task",
			reasoningLevel: 2,
		};

		const context: TaskContext = {
			fileCount: 50,
			hasImage: false,
			estimatedTokens: 500,
			estimatedDiffLines: 200,
			reasoningLevel: 2,
		};

		const pick = router.route(classification, context);
		expect(pick.model).toBe("deepseek-v4-pro");
		expect(pick.fallback).toBe("glm-5.1");
	});

	it("routes simple implement tasks to deepseek-v4-flash", () => {
		const router = new Router(join(tempDir, "routing-rules.yml"), testModels);
		router.setModels(testModels);

		const classification: Classification = {
			mode: "implement",
			confidence: 0.85,
			reasoning: "Small rename task",
			reasoningLevel: 1,
		};

		const context: TaskContext = {
			fileCount: 10,
			hasImage: false,
			estimatedTokens: 200,
			estimatedDiffLines: 30,
			reasoningLevel: 1,
		};

		const pick = router.route(classification, context);
		expect(pick.model).toBe("deepseek-v4-flash");
	});

	it("routes review tasks to deepseek-v4-pro even with small diff lines", () => {
		const router = new Router(join(tempDir, "routing-rules.yml"), testModels);
		router.setModels(testModels);

		const classification: Classification = {
			mode: "implement",
			confidence: 0.9,
			reasoning: "Security review task",
			reasoningLevel: 3,
		};

		const context: TaskContext = {
			fileCount: 5,
			hasImage: false,
			estimatedTokens: 100,
			estimatedDiffLines: 5,
			reasoningLevel: 3,
		};

		const pick = router.route(classification, context);
		expect(pick.model).toBe("deepseek-v4-pro");
		expect(pick.reason).toContain("reasoning_greater_than");
	});

	it("routes low-reasoning cleanup to flash despite medium diff size", () => {
		const router = new Router(join(tempDir, "routing-rules.yml"), testModels);
		router.setModels(testModels);

		const classification: Classification = {
			mode: "implement",
			confidence: 0.88,
			reasoning: "Cleanup stale links",
			reasoningLevel: 1,
		};

		const context: TaskContext = {
			fileCount: 20,
			hasImage: false,
			estimatedTokens: 150,
			estimatedDiffLines: 15,
			reasoningLevel: 1,
		};

		const pick = router.route(classification, context);
		expect(pick.model).toBe("deepseek-v4-flash");
	});

	it("respects --model override", () => {
		const router = new Router(join(tempDir, "routing-rules.yml"), testModels);
		router.setModels(testModels);

		const classification: Classification = {
			mode: "implement",
			confidence: 0.9,
			reasoning: "Implementation task",
			reasoningLevel: 2,
		};

		const context: TaskContext = {
			fileCount: 50,
			hasImage: false,
			estimatedTokens: 500,
			reasoningLevel: 2,
		};

		const pick = router.route(classification, context, "glm-5.1");
		expect(pick.model).toBe("glm-5.1");
		expect(pick.reason).toContain("override");
	});

	it("uses fallback when no rule matches mode", () => {
		const router = new Router(join(tempDir, "routing-rules.yml"), testModels);
		router.setModels(testModels);

		const classification: Classification = {
			mode: "design",
			confidence: 0.8,
			reasoning: "Architecture task",
			reasoningLevel: 3,
		};

		const context: TaskContext = {
			fileCount: 20,
			hasImage: false,
			estimatedTokens: 400,
			reasoningLevel: 3,
		};

		const pick = router.route(classification, context);
		expect(pick.model).toBe("deepseek-v4-flash");
		expect(pick.reason).toContain("no rule");
	});

	it("includes estimated cost for models with pricing", () => {
		const router = new Router(join(tempDir, "routing-rules.yml"), testModels);
		router.setModels(testModels);

		const classification: Classification = {
			mode: "implement",
			confidence: 0.9,
			reasoning: "Code task",
			reasoningLevel: 2,
		};

		const context: TaskContext = {
			fileCount: 50,
			hasImage: false,
			estimatedTokens: 1000,
			estimatedDiffLines: 150,
			reasoningLevel: 2,
		};

		const pick = router.route(classification, context);
		expect(pick.estimatedCostUsd).toBeGreaterThan(0);
	});

	it("routes high-reasoning debug tasks to pro regardless of scope", () => {
		const router = new Router(join(tempDir, "routing-rules.yml"), testModels);
		router.setModels(testModels);

		const classification: Classification = {
			mode: "implement",
			confidence: 0.91,
			reasoning: "Debug subtle race condition",
			reasoningLevel: 3,
		};

		const context: TaskContext = {
			fileCount: 3,
			hasImage: false,
			estimatedTokens: 80,
			estimatedDiffLines: 5,
			reasoningLevel: 3,
		};

		const pick = router.route(classification, context);
		expect(pick.model).toBe("deepseek-v4-pro");
	});

	it("routes medium-reasoning tasks with small scope to flash", () => {
		const router = new Router(join(tempDir, "routing-rules.yml"), testModels);
		router.setModels(testModels);

		const classification: Classification = {
			mode: "implement",
			confidence: 0.87,
			reasoning: "Simple fix",
			reasoningLevel: 2,
		};

		const context: TaskContext = {
			fileCount: 10,
			hasImage: false,
			estimatedTokens: 100,
			estimatedDiffLines: 20,
			reasoningLevel: 2,
		};

		const pick = router.route(classification, context);
		expect(pick.model).toBe("deepseek-v4-flash");
	});
});
