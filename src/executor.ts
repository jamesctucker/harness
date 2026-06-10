import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { OpencodeClient } from "@opencode-ai/sdk";
import { analyze } from "./analyzer.js";
import type { Classifier } from "./classifier.js";
import { resolveSkillsDir } from "./paths.js";
import type { Router } from "./router.js";
import { SessionManager } from "./session.js";
import type { Classification, Mode, ModelConfig, ModelPick, TaskContext } from "./types.js";
import { REASONING_LEVEL_LABELS } from "./types.js";

export interface ExecutorResult {
	pick: ModelPick;
	classification: Classification;
	context: TaskContext;
	output?: string;
	sessionId?: string;
	inputTokens?: number;
	outputTokens?: number;
	latencyMs?: number;
}

export interface ExecutorOptions {
	dryRun?: boolean;
	verbose?: boolean;
	modelOverride?: string;
	modeOverride?: string;
	sessionId?: string;
	reclassify?: boolean;
	skillDir?: string;
}

export class Executor {
	private client: OpencodeClient;
	private classifier: Classifier;
	private router: Router;
	private models: Map<string, ModelConfig>;
	private skillsDir: string;
	private sessionManager: SessionManager;

	constructor(
		client: OpencodeClient,
		classifier: Classifier,
		router: Router,
		models: Map<string, ModelConfig>,
		skillsDir?: string,
		sessionManager?: SessionManager,
	) {
		this.client = client;
		this.classifier = classifier;
		this.router = router;
		this.models = models;
		this.skillsDir = skillsDir ?? resolveSkillsDir();
		this.sessionManager = sessionManager ?? new SessionManager();
	}

	async execute(task: string, mode: string, opts: ExecutorOptions): Promise<ExecutorResult> {
		const context = analyze(task, process.cwd());

		// Check for existing session continuation
		const existingSession = opts.sessionId ? this.sessionManager.get(opts.sessionId) : undefined;

		let classification: Classification;
		let pick: ModelPick;

		if (existingSession && !opts.reclassify) {
			// Reuse pinned model — skip classifier and router
			classification = existingSession.classification;
			pick = existingSession.pick;

			if (opts.dryRun) {
				console.log(
					this.formatDecisionChain(classification, pick, context) +
						`, session_pinned=${existingSession.sessionId}`,
				);
				return { pick, classification, context };
			}

			if (opts.verbose) {
				console.log(
					this.formatDecisionChain(classification, pick, context) +
						`, session_pinned=${existingSession.sessionId}`,
				);
			}
		} else {
			// Fresh classification + routing
			classification = await this.classifier.classify(task, context, {
				modeHint: mode as Mode,
				modeOverride: opts.modeOverride as Mode | undefined,
			});

			const enrichedContext: TaskContext = {
				...context,
				reasoningLevel: context.reasoningLevel ?? classification.reasoningLevel,
			};

			pick = this.router.route(
				classification,
				enrichedContext,
				opts.modelOverride,
				opts.modeOverride as Classification["mode"],
			);

			if (opts.dryRun) {
				console.log(this.formatDecisionChain(classification, pick, enrichedContext));
				return { pick, classification, context: enrichedContext };
			}

			if (opts.verbose) {
				console.log(this.formatDecisionChain(classification, pick, enrichedContext));
			}
		}

		const systemPrompt = this.loadSkillPrompt(mode);
		const modelConfig = this.models.get(pick.model);

		// Reuse existing session or create new one
		let sessionId: string;
		if (existingSession && opts.reclassify) {
			sessionId = existingSession.sessionId;
		} else if (existingSession) {
			sessionId = existingSession.sessionId;
		} else if (opts.sessionId) {
			sessionId = opts.sessionId;
		} else {
			const sessionResult = await this.client.session.create({
				body: { title: `harness: ${task.slice(0, 80)}` },
			});
			if (!sessionResult.data) {
				throw new Error(`Failed to create session: ${JSON.stringify(sessionResult.error)}`);
			}
			sessionId = sessionResult.data.id;
		}

		const providerID =
			modelConfig?.transport === "opencode-go"
				? "opencode"
				: (modelConfig?.transport ?? "deepseek");
		const modelID = modelConfig?.model ?? pick.model;

		const parts: Array<{ type: "text"; text: string }> = [];
		if (systemPrompt) {
			parts.push({ type: "text", text: systemPrompt });
		}
		parts.push({ type: "text", text: task });

		const promptResult = await this.client.session.prompt({
			path: { id: sessionId },
			body: {
				model: { providerID, modelID },
				parts,
			},
		});

		if (!promptResult.data) {
			throw new Error(`Failed to send prompt: ${JSON.stringify(promptResult.error)}`);
		}

		// Pin session for future continuation
		const enrichedContext: TaskContext = {
			...context,
			reasoningLevel: context.reasoningLevel ?? classification.reasoningLevel,
		};
		this.sessionManager.pin(sessionId, pick, classification, enrichedContext);

		const outputParts = promptResult.data.parts ?? [];
		const output = outputParts
			.map((p: Record<string, unknown>) => (p.text as string) ?? "")
			.join("\n");
		const inputTokens = promptResult.data.info?.tokens?.input ?? 0;
		const outputTokens = promptResult.data.info?.tokens?.output ?? 0;
		const createdMs = promptResult.data.info?.time?.created ?? 0;
		const completedMs = promptResult.data.info?.time?.completed ?? 0;
		const latencyMs = completedMs && createdMs ? completedMs - createdMs : 0;

		return {
			pick,
			classification,
			context,
			output,
			sessionId,
			inputTokens,
			outputTokens,
			latencyMs,
		};
	}

	private loadSkillPrompt(mode: string): string {
		try {
			const skillPath = join(this.skillsDir, mode, "SKILL.md");
			return readFileSync(skillPath, "utf-8");
		} catch {
			console.warn(`No SKILL.md found for mode "${mode}", using no system prompt`);
			return "";
		}
	}

	private formatDecisionChain(
		classification: Classification,
		pick: ModelPick,
		context: TaskContext,
	): string {
		const rl = context.reasoningLevel ?? classification.reasoningLevel;
		const rlLabel = REASONING_LEVEL_LABELS[rl] ?? "medium";
		const classifLabel =
			classification.originalMode && classification.originalMode !== classification.mode
				? `${classification.originalMode}→${classification.mode}`
				: classification.mode;
		return [
			`mode=${classifLabel}`,
			`classifier=${classification.mode}@${classification.confidence.toFixed(2)}`,
			`reasoning=${rl}(${rlLabel})`,
			`rule=${pick.reason}`,
			`model=${pick.model}`,
			`transport=${pick.transport}`,
			`estimated_cost=$${pick.estimatedCostUsd.toFixed(4)}`,
			`fallback=${pick.fallback ?? "none"}`,
			`context(files=${context.fileCount}, tokens≈${context.estimatedTokens}, diff_lines≈${context.estimatedDiffLines ?? "?"})`,
		].join(", ");
	}
}
