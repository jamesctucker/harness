import type { CallOptions, CallResult, ModelConfig, ProviderConfig } from "../types.js";
import type { ModelCall } from "./base.js";

interface OpenRouterMessage {
	role: "system" | "user" | "assistant";
	content: string;
}

interface OpenRouterResponse {
	id: string;
	choices: Array<{
		message: { content: string };
		finish_reason: string;
	}>;
	usage: {
		prompt_tokens: number;
		completion_tokens: number;
		total_tokens: number;
	};
}

export class OpenRouterAdapter implements ModelCall {
	id: string;
	provider = "openrouter";
	transport = "openrouter";

	private config: ModelConfig;
	private providerConfig: ProviderConfig;
	private modelAlias: string;

	constructor(config: ModelConfig, providerConfig: ProviderConfig) {
		this.config = config;
		this.providerConfig = providerConfig;
		this.modelAlias = config.model;
		this.id = config.id;
	}

	async complete(prompt: string, opts?: CallOptions): Promise<CallResult> {
		const apiKey = this.resolveApiKey();
		const baseUrl = this.providerConfig.baseUrl ?? "https://openrouter.ai/api/v1";

		const messages: OpenRouterMessage[] = [];
		if (opts?.system) {
			messages.push({ role: "system", content: opts.system });
		}
		messages.push({ role: "user", content: prompt });

		const start = performance.now();

		const response = await fetch(`${baseUrl}/chat/completions`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${apiKey}`,
				"HTTP-Referer": "https://github.com/anomalyco/harness",
				"X-Title": "Harness Orchestrator",
			},
			body: JSON.stringify({
				model: this.modelAlias,
				messages,
				max_tokens: opts?.maxTokens ?? 4096,
				temperature: opts?.temperature ?? 0.3,
				...(opts?.jsonMode ? { response_format: { type: "json_object" } } : {}),
			}),
			signal: opts?.signal,
		});

		if (!response.ok) {
			const body = await response.text();
			throw new Error(`OpenRouter API error ${response.status}: ${body}`);
		}

		const data = (await response.json()) as OpenRouterResponse;
		const latencyMs = Math.round(performance.now() - start);
		const choice = data.choices[0];

		return {
			text: choice?.message?.content ?? "",
			inputTokens: data.usage?.prompt_tokens ?? 0,
			outputTokens: data.usage?.completion_tokens ?? 0,
			latencyMs,
			raw: data,
		};
	}

	estimateCost(inputTokens: number, outputTokens: number): number {
		const inputCost = this.config.costPer1mInput ?? 0;
		const outputCost = this.config.costPer1mOutput ?? 0;
		return (inputCost * inputTokens + outputCost * outputTokens) / 1_000_000;
	}

	async healthCheck(): Promise<boolean> {
		const apiKey = this.resolveApiKey();
		if (!apiKey) return false;

		try {
			const baseUrl = this.providerConfig.baseUrl ?? "https://openrouter.ai/api/v1";
			const response = await fetch(`${baseUrl}/auth/key`, {
				headers: { Authorization: `Bearer ${apiKey}` },
				signal: AbortSignal.timeout(5000),
			});
			return response.ok;
		} catch {
			return false;
		}
	}

	private resolveApiKey(): string {
		return this.providerConfig.apiKey ?? "";
	}
}
