import { describe, expect, it } from "bun:test";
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
  - id: design-default
    mode: design
    model: glm-5.1
    fallback: kimi-k2.6
    conditions:
      - when:
          file_count_greater_than: 50
        model: kimi-k2.6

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

  - id: review-default
    mode: review
    model: kimi-k2.6
    fallback: glm-5.1
    conditions:
      - when:
          file_count_greater_than: 50
        model: kimi-k2.6

  - id: deploy-default
    mode: deploy
    model: glm-5.1
    fallback: kimi-k2.6

  - id: debug-default
    mode: debug
    model: deepseek-v4-pro
    fallback: kimi-k2.6
    conditions:
      - when:
          reasoning_greater_than: 2
        model: deepseek-v4-pro

  - id: summarize-default
    mode: summarize
    model: deepseek-v4-flash
    fallback: deepseek-v4-pro
    conditions:
      - when:
          estimated_tokens_greater_than: 10000
        model: deepseek-v4-pro

  - id: research-default
    mode: research
    model: glm-5.1
    fallback: kimi-k2.6
    conditions:
      - when:
          file_count_greater_than: 50
        model: kimi-k2.6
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
	[
		"kimi-k2.6",
		{
			id: "kimi-k2.6",
			transport: "opencode-go",
			model: "kimi-k2.6",
			capabilities: ["tool_use", "streaming", "long_context"],
		},
	],
]);

let tempDir: string;

function makeRouter(): Router {
	tempDir = join(tmpdir(), `harness-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	mkdirSync(tempDir, { recursive: true });
	writeFileSync(join(tempDir, "routing-rules.yml"), testRoutingRules);
	const router = new Router(join(tempDir, "routing-rules.yml"), testModels);
	router.setModels(testModels);
	return router;
}

function classif(mode: string, confidence = 0.9, reasoningLevel = 2): Classification {
	return {
		mode: mode as Classification["mode"],
		confidence,
		reasoning: `${mode} task`,
		reasoningLevel: reasoningLevel as Classification["reasoningLevel"],
	};
}

function ctx(overrides: Partial<TaskContext> = {}): TaskContext {
	return {
		fileCount: 20,
		hasImage: false,
		estimatedTokens: 500,
		estimatedDiffLines: 100,
		reasoningLevel: 2,
		...overrides,
	};
}

describe("Router — all 8 modes", () => {
	it("routes design mode to glm-5.1 by default", () => {
		const router = makeRouter();
		const pick = router.route(classif("design"), ctx({ fileCount: 5 }));
		expect(pick.model).toBe("glm-5.1");
		expect(pick.fallback).toBe("kimi-k2.6");
	});

	it("routes design with large file count to kimi-k2.6", () => {
		const router = makeRouter();
		const pick = router.route(classif("design"), ctx({ fileCount: 80 }));
		expect(pick.model).toBe("kimi-k2.6");
	});

	it("routes implement mode to deepseek-v4-pro by default", () => {
		const router = makeRouter();
		const pick = router.route(classif("implement", 0.92), ctx({ estimatedDiffLines: 200 }));
		expect(pick.model).toBe("deepseek-v4-pro");
		expect(pick.fallback).toBe("glm-5.1");
	});

	it("routes simple implement tasks to deepseek-v4-flash", () => {
		const router = makeRouter();
		const pick = router.route(
			classif("implement", 0.85, 1),
			ctx({ estimatedDiffLines: 30, reasoningLevel: 1 }),
		);
		expect(pick.model).toBe("deepseek-v4-flash");
	});

	it("routes high-reasoning implement to deepseek-v4-pro", () => {
		const router = makeRouter();
		const pick = router.route(classif("implement", 0.9, 3), ctx({ reasoningLevel: 3 }));
		expect(pick.model).toBe("deepseek-v4-pro");
		expect(pick.reason).toContain("reasoning_greater_than");
	});

	it("routes test mode to deepseek-v4-flash", () => {
		const router = makeRouter();
		const pick = router.route(classif("test"), ctx());
		expect(pick.model).toBe("deepseek-v4-flash");
		expect(pick.fallback).toBe("deepseek-v4-pro");
	});

	it("routes review mode to kimi-k2.6", () => {
		const router = makeRouter();
		const pick = router.route(classif("review"), ctx());
		expect(pick.model).toBe("kimi-k2.6");
		expect(pick.fallback).toBe("glm-5.1");
	});

	it("routes deploy mode to glm-5.1", () => {
		const router = makeRouter();
		const pick = router.route(classif("deploy"), ctx());
		expect(pick.model).toBe("glm-5.1");
		expect(pick.fallback).toBe("kimi-k2.6");
	});

	it("routes debug mode to deepseek-v4-pro", () => {
		const router = makeRouter();
		const pick = router.route(classif("debug"), ctx());
		expect(pick.model).toBe("deepseek-v4-pro");
		expect(pick.fallback).toBe("kimi-k2.6");
	});

	it("routes summarize mode to deepseek-v4-flash", () => {
		const router = makeRouter();
		const pick = router.route(classif("summarize"), ctx());
		expect(pick.model).toBe("deepseek-v4-flash");
		expect(pick.fallback).toBe("deepseek-v4-pro");
	});

	it("routes summarize with large tokens to deepseek-v4-pro", () => {
		const router = makeRouter();
		const pick = router.route(classif("summarize"), ctx({ estimatedTokens: 15000 }));
		expect(pick.model).toBe("deepseek-v4-pro");
	});

	it("routes research mode to glm-5.1", () => {
		const router = makeRouter();
		const pick = router.route(classif("research"), ctx());
		expect(pick.model).toBe("glm-5.1");
		expect(pick.fallback).toBe("kimi-k2.6");
	});

	it("routes research with large file count to kimi-k2.6", () => {
		const router = makeRouter();
		const pick = router.route(classif("research"), ctx({ fileCount: 80 }));
		expect(pick.model).toBe("kimi-k2.6");
	});

	it("respects --model override regardless of mode", () => {
		const router = makeRouter();
		const pick = router.route(classif("debug", 0.9), ctx(), "glm-5.1");
		expect(pick.model).toBe("glm-5.1");
		expect(pick.reason).toContain("override");
	});

	it("rejects unknown condition operators at startup", () => {
		const badRules = testRoutingRules.replace("file_count_greater_than: 50", "bogus_operator: 50");
		writeFileSync(join(tempDir, "routing-rules.yml"), badRules);
		expect(() => new Router(join(tempDir, "routing-rules.yml"), testModels)).toThrow(
			"unknown operator",
		);
	});

	it("rejects missing model references at startup", () => {
		const badRules = testRoutingRules.replace("model: glm-5.1", "model: nonexistent-model");
		writeFileSync(join(tempDir, "routing-rules.yml"), badRules);
		expect(() => new Router(join(tempDir, "routing-rules.yml"), testModels)).toThrow(
			"models registry",
		);
	});

	it("includes estimated cost for models with pricing", () => {
		const router = makeRouter();
		const pick = router.route(
			classif("implement", 0.9),
			ctx({ estimatedTokens: 1000, estimatedDiffLines: 150 }),
		);
		expect(pick.estimatedCostUsd).toBeGreaterThan(0);
	});
});
