import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolvePromptsDir } from "./paths.js";
import type { ModelCall } from "./providers/base.js";
import type { Classification, Mode, ReasoningLevel, TaskContext } from "./types.js";

export interface ClassifyOptions {
	modeHint?: Mode;
	modeOverride?: Mode;
}

export interface Classifier {
	classify(task: string, context?: TaskContext, opts?: ClassifyOptions): Promise<Classification>;
}

export class DeepseekFlashClassifier implements Classifier {
	private adapter: ModelCall;
	private promptTemplate: string;

	constructor(adapter: ModelCall, templatePath?: string) {
		this.adapter = adapter;
		const tplPath = templatePath ?? join(resolvePromptsDir(), "classifier.xml");
		this.promptTemplate = readFileSync(tplPath, "utf-8");
	}

	async classify(
		task: string,
		context?: TaskContext,
		opts?: ClassifyOptions,
	): Promise<Classification> {
		const modeHint = opts?.modeHint ?? opts?.modeOverride;
		const modeOverride = opts?.modeOverride;
		const prompt = this.renderPrompt(task, context, modeHint);

		try {
			const result = await this.adapter.complete(prompt, {
				system: "You are a task classifier. Respond with valid JSON only.",
				temperature: 0.1,
				maxTokens: 200,
				jsonMode: true,
			});

			const parsed = this.parseResponse(result.text);
			if (parsed) {
				if (modeOverride) {
					return {
						...parsed,
						mode: modeOverride,
						originalMode: parsed.mode,
						reasoning: `${parsed.reasoning}; mode overridden via --mode flag`,
					};
				}
				return parsed;
			}
		} catch (error) {
			console.error(`Classifier call failed: ${error}`);
		}

		if (modeOverride) {
			return {
				mode: modeOverride,
				originalMode: undefined,
				confidence: 0.6,
				reasoning: `Classifier failed; mode forced via --mode flag`,
				reasoningLevel: 2,
			};
		}

		if (modeHint) {
			return {
				mode: modeHint,
				confidence: 0.5,
				reasoning: `Classifier failed, using mode hint "${modeHint}" as fallback`,
				reasoningLevel: 2,
			};
		}

		return {
			mode: "implement",
			confidence: 0.5,
			reasoning: "Classifier failed, falling back to implement (safest default)",
			reasoningLevel: 2,
		};
	}

	private renderPrompt(task: string, context?: TaskContext, modeHint?: Mode): string {
		return this.promptTemplate
			.replace("{task_description}", task)
			.replace("{repo_name}", context?.repoName ?? "unknown")
			.replace("{file_count}", String(context?.fileCount ?? 0))
			.replace("{estimated_tokens}", String(context?.estimatedTokens ?? 0))
			.replace("{has_image}", String(context?.hasImage ?? false))
			.replace("{mode_hint}", modeHint ?? "none");
	}

	private parseResponse(text: string): Classification | null {
		try {
			const jsonMatch = text.match(/\{[\s\S]*\}/);
			if (!jsonMatch) return null;

			const parsed = JSON.parse(jsonMatch[0]) as Record<string, unknown>;
			const mode = parsed.mode as string;
			const confidence = Number(parsed.confidence);
			const reasoning = String(parsed.reasoning ?? "");
			const rawLevel = Number(parsed.reasoning_level ?? parsed.reasoningLevel ?? 2);
			const reasoningLevel = ([1, 2, 3].includes(rawLevel) ? rawLevel : 2) as ReasoningLevel;

			const validModes: Mode[] = [
				"design",
				"implement",
				"test",
				"review",
				"deploy",
				"debug",
				"summarize",
				"research",
			];

			if (!validModes.includes(mode as Mode)) return null;
			if (Number.isNaN(confidence) || confidence < 0 || confidence > 1) return null;

			return {
				mode: mode as Mode,
				confidence,
				reasoning,
				reasoningLevel,
			};
		} catch {
			return null;
		}
	}
}
