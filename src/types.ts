export type Mode =
	| "design"
	| "implement"
	| "test"
	| "review"
	| "deploy"
	| "debug"
	| "summarize"
	| "research";

export const MODES: Mode[] = [
	"design",
	"implement",
	"test",
	"review",
	"deploy",
	"debug",
	"summarize",
	"research",
];

export type ReasoningLevel = 1 | 2 | 3;

export const REASONING_LEVEL_LABELS: Record<ReasoningLevel, string> = {
	1: "low",
	2: "medium",
	3: "high",
} as const;

export interface TaskContext {
	fileCount: number;
	hasImage: boolean;
	estimatedTokens: number;
	repoName?: string;
	estimatedDiffLines?: number;
	reasoningLevel?: ReasoningLevel;
}

export interface ModelConfig {
	id: string;
	transport: string;
	model: string;
	capabilities: string[];
	costPer1mInput?: number;
	costPer1mOutput?: number;
}

export interface ProviderConfig {
	apiKey?: string;
	baseUrl?: string;
}

export interface Classification {
	mode: Mode;
	confidence: number;
	reasoning: string;
	reasoningLevel: ReasoningLevel;
	originalMode?: Mode;
}

export interface ModelPick {
	model: string;
	transport: string;
	reason: string;
	estimatedCostUsd: number;
	fallback: string | null;
}

export interface CallOptions {
	maxTokens?: number;
	temperature?: number;
	system?: string;
	jsonMode?: boolean;
	signal?: AbortSignal;
}

export interface CallResult {
	text: string;
	inputTokens: number;
	outputTokens: number;
	latencyMs: number;
	raw?: unknown;
}

export interface RoutingRule {
	id: string;
	mode: Mode;
	model: string;
	fallback?: string;
	conditions?: RoutingCondition[];
}

export interface RoutingCondition {
	when: Record<string, number>;
	model: string;
}

export interface RoutingConfig {
	version: number;
	defaults: {
		fallbackChain: string[];
		classifierMinConfidence: number;
		belowConfidenceAction: Mode;
	};
	rules: RoutingRule[];
}
