import type { CallOptions, CallResult } from "../types.js";

export interface ModelCall {
	id: string;
	provider: string;
	transport: string;
	complete(prompt: string, opts?: CallOptions): Promise<CallResult>;
	estimateCost(inputTokens: number, outputTokens: number): number;
	healthCheck(): Promise<boolean>;
}

export interface AdapterRegistry {
	get(transport: string): ModelCall | undefined;
	register(adapter: ModelCall): void;
}
