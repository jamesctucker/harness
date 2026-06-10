import { createOpencodeClient, type OpencodeClient } from "@opencode-ai/sdk";
import type { CallOptions, CallResult, ModelConfig, ProviderConfig } from "../types.js";
import type { ModelCall } from "./base.js";

export class OpenCodeGoAdapter implements ModelCall {
	id: string;
	provider = "opencode-go";
	transport = "opencode-go";

	private config: ModelConfig;
	private providerConfig: ProviderConfig;
	private client: OpencodeClient;

	constructor(config: ModelConfig, providerConfig: ProviderConfig) {
		this.config = config;
		this.providerConfig = providerConfig;
		this.id = config.id;

		const baseUrl = providerConfig.baseUrl ?? "http://localhost:4096";
		this.client = createOpencodeClient({ baseUrl });
	}

	async complete(prompt: string, opts?: CallOptions): Promise<CallResult> {
		const start = performance.now();

		const sessionResult = await this.client.session.create({
			body: { title: `harness-classify: ${prompt.slice(0, 60)}` },
		});

		if (!sessionResult.data) {
			throw new Error(
				`Failed to create session for OpenCode Go: ${JSON.stringify(sessionResult.error)}`,
			);
		}

		const sessionId = sessionResult.data.id;

		const parts: Array<{ type: "text"; text: string }> = [];
		if (opts?.system) {
			parts.push({ type: "text", text: opts.system });
		}
		parts.push({ type: "text", text: prompt });

		const providerID = "opencode";
		const modelID = this.config.model;

		const promptResult = await this.client.session.prompt({
			path: { id: sessionId },
			body: {
				model: { providerID, modelID },
				parts,
				...(opts?.system ? { system: opts.system } : {}),
			},
		});

		const latencyMs = Math.round(performance.now() - start);

		if (!promptResult.data) {
			throw new Error(`OpenCode Go prompt failed: ${JSON.stringify(promptResult.error)}`);
		}

		const text = promptResult.data.parts?.map((p: any) => p.text ?? "").join("\n") ?? "";
		const inputTokens = promptResult.data.info?.tokens?.input ?? 0;
		const outputTokens = promptResult.data.info?.tokens?.output ?? 0;

		return {
			text,
			inputTokens,
			outputTokens,
			latencyMs,
			raw: promptResult.data,
		};
	}

	estimateCost(_inputTokens: number, _outputTokens: number): number {
		return 0;
	}

	async healthCheck(): Promise<boolean> {
		try {
			const baseUrl = this.providerConfig.baseUrl ?? "http://localhost:4096";
			const response = await fetch(`${baseUrl}/health`, {
				signal: AbortSignal.timeout(3000),
			});
			return response.ok;
		} catch {
			return false;
		}
	}
}
