import { readFileSync } from "node:fs";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { resolveConfigPath } from "./paths.js";
import type {
	Classification,
	Mode,
	ModelConfig,
	ModelPick,
	RoutingRule,
	TaskContext,
} from "./types.js";

const RoutingConditionSchema = z.object({
	when: z.record(z.string(), z.number()),
	model: z.string(),
});

const RoutingRuleSchema = z.object({
	id: z.string(),
	mode: z.string(),
	model: z.string(),
	fallback: z.string().optional(),
	conditions: z.array(RoutingConditionSchema).optional(),
});

const RoutingConfigSchema = z.object({
	version: z.literal(1),
	defaults: z.object({
		fallback_chain: z.array(z.string()),
		classifier_min_confidence: z.number(),
		below_confidence_action: z.string(),
	}),
	rules: z.array(RoutingRuleSchema),
});

type ValidatedRoutingConfig = z.infer<typeof RoutingConfigSchema>;

export class Router {
	private config: ValidatedRoutingConfig;
	private models: Map<string, ModelConfig>;
	private rulesMap: Map<string, RoutingRule>;

	constructor(configPath?: string, modelsMap?: Map<string, ModelConfig>) {
		const path = configPath ?? resolveConfigPath("routing-rules.yml");
		const raw = readFileSync(path, "utf-8");
		const parsed = parseYaml(raw);
		const result = RoutingConfigSchema.safeParse(parsed);
		if (!result.success) {
			const errors = result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
			throw new Error(`Invalid routing rules config: ${errors}`);
		}
		this.config = result.data;
		this.models = modelsMap ?? new Map();
		this.rulesMap = new Map();
		for (const rule of this.config.rules) {
			this.rulesMap.set(rule.mode as string, {
				...rule,
				mode: rule.mode as Mode,
			});
		}
		if (this.models.size > 0) {
			this.validateReferences();
		}
	}

	setModels(models: Map<string, ModelConfig>) {
		this.models = models;
		this.validateReferences();
	}

	private validateReferences(): void {
		const validOperators = new Set([
			"estimated_diff_lines_less_than",
			"estimated_diff_lines_greater_than",
			"file_count_greater_than",
			"file_count_less_than",
			"estimated_tokens_greater_than",
			"estimated_tokens_less_than",
			"reasoning_less_than",
			"reasoning_greater_than",
		]);

		const errors: string[] = [];

		for (const rule of this.config.rules) {
			if (!this.models.has(rule.model)) {
				errors.push(`rule "${rule.id}": model "${rule.model}" not in models registry`);
			}
			if (rule.fallback && !this.models.has(rule.fallback)) {
				errors.push(`rule "${rule.id}": fallback "${rule.fallback}" not in models registry`);
			}
			if (rule.conditions) {
				for (let ci = 0; ci < rule.conditions.length; ci++) {
					const condition = rule.conditions[ci];
					if (!condition) continue;
					if (!this.models.has(condition.model)) {
						errors.push(
							`rule "${rule.id}", condition ${ci}: model "${condition.model}" not in models registry`,
						);
					}
					for (const key of Object.keys(condition.when)) {
						if (!validOperators.has(key)) {
							errors.push(
								`rule "${rule.id}", condition ${ci}: unknown operator "${key}". Valid: ${[...validOperators].join(", ")}`,
							);
						}
					}
				}
			}
		}

		for (const model of this.config.defaults.fallback_chain) {
			if (!this.models.has(model)) {
				errors.push(`defaults.fallback_chain: model "${model}" not in models registry`);
			}
		}

		if (errors.length > 0) {
			throw new Error(`Routing rules validation failed:\n  - ${errors.join("\n  - ")}`);
		}
	}

	route(
		classification: Classification,
		context: TaskContext,
		modelOverride?: string,
		modeOverride?: Mode,
	): ModelPick {
		const mode = modeOverride ?? classification.mode;
		const classifierSaid = classification.mode;
		const reasoning = context.reasoningLevel ?? classification.reasoningLevel;

		const enrichedContext: TaskContext = {
			...context,
			reasoningLevel: reasoning,
		};

		if (modelOverride) {
			const model = this.models.get(modelOverride);
			if (!model) {
				throw new Error(`Model "${modelOverride}" not found in models registry`);
			}
			return {
				model: modelOverride,
				transport: model.transport,
				reason: `override: --model ${modelOverride} (classifier said ${classifierSaid}@${classification.confidence.toFixed(2)}, reasoning=${reasoning})`,
				estimatedCostUsd: 0,
				fallback: null,
			};
		}

		const rule = this.rulesMap.get(mode as string);
		if (!rule) {
			const defaultModel = this.config.defaults.fallback_chain[0] ?? "deepseek-v4-flash";
			const fallbackModel = this.models.get(defaultModel);
			return {
				model: defaultModel,
				transport: fallbackModel?.transport ?? "deepseek",
				reason: `no rule for mode=${mode}, using default fallback (classifier said ${classifierSaid}@${classification.confidence.toFixed(2)}, reasoning=${reasoning})`,
				estimatedCostUsd: 0,
				fallback: this.config.defaults.fallback_chain[1] ?? null,
			};
		}

		let chosenModel = rule.model;
		let reason = `matched rule: ${rule.id}`;

		if (rule.conditions && rule.conditions.length > 0) {
			for (const condition of rule.conditions) {
				if (this.evaluateCondition(condition.when, enrichedContext)) {
					chosenModel = condition.model;
					reason = `matched rule: ${rule.id} + condition ${JSON.stringify(condition.when)}`;
					break;
				}
			}
		}

		const modelConfig = this.models.get(chosenModel);
		const estimatedCost = this.estimateCost(modelConfig, enrichedContext);

		return {
			model: chosenModel,
			transport: modelConfig?.transport ?? "deepseek",
			reason: `${reason} (classifier said ${classifierSaid}@${classification.confidence.toFixed(2)}, reasoning=${reasoning})`,
			estimatedCostUsd: estimatedCost,
			fallback: rule.fallback ?? this.config.defaults.fallback_chain[1] ?? null,
		};
	}

	private evaluateCondition(when: Record<string, number>, context: TaskContext): boolean {
		let allMatch = true;
		for (const [predicate, threshold] of Object.entries(when)) {
			let matched = false;
			switch (predicate) {
				case "estimated_diff_lines_less_than":
					matched = (context.estimatedDiffLines ?? Infinity) < threshold;
					break;
				case "estimated_diff_lines_greater_than":
					matched = (context.estimatedDiffLines ?? 0) > threshold;
					break;
				case "file_count_greater_than":
					matched = context.fileCount > threshold;
					break;
				case "file_count_less_than":
					matched = context.fileCount < threshold;
					break;
				case "estimated_tokens_greater_than":
					matched = context.estimatedTokens > threshold;
					break;
				case "estimated_tokens_less_than":
					matched = context.estimatedTokens < threshold;
					break;
				case "reasoning_less_than":
					matched = (context.reasoningLevel ?? 2) < threshold;
					break;
				case "reasoning_greater_than":
					matched = (context.reasoningLevel ?? 2) > threshold;
					break;
			}
			if (!matched) allMatch = false;
		}
		return allMatch;
	}

	private estimateCost(model: ModelConfig | undefined, context: TaskContext): number {
		if (!model?.costPer1mInput || !model.costPer1mOutput) return 0;
		const inputCost = model.costPer1mInput * (context.estimatedTokens / 1_000_000);
		const estimatedOutputTokens = context.estimatedTokens * 2;
		const outputCost = model.costPer1mOutput * (estimatedOutputTokens / 1_000_000);
		return inputCost + outputCost;
	}

	getConfig(): ValidatedRoutingConfig {
		return this.config;
	}
}
