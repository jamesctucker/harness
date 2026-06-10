/**
 * Harness Router Plugin
 *
 * Intercepts every TUI message, classifies the task, picks the best model,
 * and re-routes via client.session.prompt().
 */

import { parse as parseYaml } from "yaml";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { analyze, guessReasoningLevel } from "./src/analyzer.js";
import { Router } from "./src/router.js";
import type { ModelConfig } from "./src/types.js";

// ---- model config loader ----

function loadModels(): Map<string, ModelConfig> {
	const dir = join(import.meta.dir, "config");
	const raw = parseYaml(readFileSync(join(dir, "models.yml"), "utf-8")) as {
		models: Array<{
			id: string; transport: string; model: string; capabilities: string[];
			cost_per_1m_input?: number; cost_per_1m_output?: number;
		}>;
	};
	const map = new Map<string, ModelConfig>();
	for (const m of raw.models) {
		map.set(m.id, {
			id: m.id, transport: m.transport, model: m.model,
			capabilities: m.capabilities, costPer1mInput: m.cost_per_1m_input,
			costPer1mOutput: m.cost_per_1m_output,
		});
	}
	return map;
}

let router: Router | null = null;
function getRouter(): Router {
	if (router) return router;
	const models = loadModels();
	const dir = join(import.meta.dir, "config");
	router = new Router(join(dir, "routing-rules.yml"), models);
	router.setModels(models);
	return router;
}

// ---- heuristic classifier ----

const MODE_KEYWORDS: Record<string, string> = {
	design: "design", plan: "design", architect: "design", architecture: "design",
	scope: "design", spec: "design",
	implement: "implement", build: "implement", code: "implement", write: "implement",
	create: "implement", add: "implement", refactor: "implement", fix: "implement", patch: "implement",
	test: "test", tests: "test", specs: "test",
	review: "review", audit: "review", critique: "review", check: "review",
	deploy: "deploy", ship: "deploy", release: "deploy", publish: "deploy",
	debug: "debug", diagnose: "debug", trace: "debug", investigate: "debug",
	summarize: "summarize", summary: "summarize", recap: "summarize", compress: "summarize", tldr: "summarize",
	research: "research", explore: "research", learn: "research", find: "research", search: "research",
};

function classify(task: string) {
	const lower = task.toLowerCase();
	const scores = new Map<string, number>();
	for (const [keyword, mode] of Object.entries(MODE_KEYWORDS)) {
		if (lower.includes(keyword)) scores.set(mode, (scores.get(mode) ?? 0) + 1);
	}
	const firstWord = lower.split(/\s+/)[0] ?? "";
	if (MODE_KEYWORDS[firstWord]) {
		scores.set(MODE_KEYWORDS[firstWord]!, (scores.get(MODE_KEYWORDS[firstWord]!) ?? 0) + 2);
	}
	let bestMode = "implement", bestScore = 0;
	for (const [mode, score] of scores) {
		if (score > bestScore) { bestScore = score; bestMode = mode; }
	}
	return {
		mode: bestMode as "design" | "implement" | "test" | "review" | "deploy" | "debug" | "summarize" | "research",
		confidence: bestScore > 0 ? Math.min(0.6 + bestScore * 0.1, 0.95) : 0.5,
		reasoning: `heuristic: keyword match on "${bestMode}" (score=${bestScore})`,
		reasoningLevel: guessReasoningLevel(task),
	};
}

function shouldSkip(task: string): boolean {
	if (task.length < 8) return true;
	return /^(yes|no|ok|okay|sure|thanks|ty|please|continue|go on|next|done|good|great|nice|fine)$/i.test(task);
}

function extractText(parts: Array<{ type?: string; text?: string }>): string {
	let result = "";
	for (const p of parts) {
		if (p.type === "text" && p.text) result += p.text + " ";
	}
	return result.trim();
}

// ---- plugin ----

// Guard against re-entrant calls: our session.prompt() call would trigger
// chat.message again, causing infinite recursion.
const routingSessions = new Set<string>();

export default async (ctx: any) => {
	const { client, directory } = ctx;

	try {
		getRouter();
		client?.app?.log?.({ body: { service: "harness-router", level: "info", message: "initialized" } });
	} catch (err: any) {
		client?.app?.log?.({ body: { service: "harness-router", level: "error", message: `init: ${err}` } });
	}

	return {
		"chat.message": async (input: any, output: any) => {
			const sessionID: string = input.sessionID;

			// Don't re-intercept our own re-routed prompt() call
			if (routingSessions.has(sessionID)) return;

			try {
				const parts: Array<{ type?: string; text?: string }> = output.parts ?? [];
				const task = extractText(parts);

				// Also skip empty-parts messages (our suppressed re-sends)
				if (!task || shouldSkip(task)) return;

				const classification = classify(task);
				const r = getRouter();

				let context;
				try {
					context = analyze(task, directory || process.cwd());
				} catch {
					context = {
						fileCount: 0,
						hasImage: false,
						estimatedTokens: Math.ceil(task.split(/\s+/).length / 0.75),
					};
				}
				context.reasoningLevel = classification.reasoningLevel;

				const pick = r.route(classification, context);

				const providerID =
					pick.transport === "opencode-go"
						? "opencode"
						: pick.transport === "openrouter"
							? "openrouter"
							: "deepseek";

				const toast = `${classification.mode} → ${pick.model}`;

				client.tui?.showToast?.({
					body: {
						message: `harness: ${toast}`,
						variant: "info",
						duration: 3000,
					},
				});

				// Capture original parts, suppress, then re-route
				const originalParts = [...output.parts];
				output.parts = [];

				// Mark this session as being routed to prevent re-entrant loop
				routingSessions.add(sessionID);
				try {
					await client.session.prompt({
						path: { id: sessionID },
						body: {
							model: { providerID, modelID: pick.model },
							parts: originalParts,
						},
					});
				} finally {
					routingSessions.delete(sessionID);
				}
			} catch (err: any) {
				client?.app?.log?.({
					body: { service: "harness-router", level: "error", message: `fail: ${err}` },
				});
			}
		},
	};
};
