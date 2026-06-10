import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { resolveDbPath } from "./paths.js";
import type { Classification, ModelPick, TaskContext } from "./types.js";

function providerFromTransport(transport: string): string {
	switch (transport) {
		case "opencode-go":
			return "opencode";
		case "deepseek":
			return "deepseek";
		case "openrouter":
			return "openrouter";
		default:
			return transport;
	}
}

export interface CallRecord {
	id?: number;
	ts: string;
	mode: string;
	classifierMode: string;
	classifierConf: number;
	ruleMatched: string;
	model: string;
	provider: string;
	transport: string;
	inputTokens: number;
	outputTokens: number;
	costUsd: number;
	latencyMs: number;
	succeeded: boolean;
	fallbackUsed: string | null;
	userOverride: boolean;
	qualityFeedback: string | null;
}

const DB_PATH = resolveDbPath();

const CREATE_TABLE = `
CREATE TABLE IF NOT EXISTS calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  mode TEXT NOT NULL,
  classifier_mode TEXT NOT NULL,
  classifier_conf REAL NOT NULL,
  rule_matched TEXT NOT NULL,
  model TEXT NOT NULL,
  provider TEXT NOT NULL,
  transport TEXT NOT NULL,
  input_tokens INT NOT NULL DEFAULT 0,
  output_tokens INT NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  latency_ms INT NOT NULL DEFAULT 0,
  succeeded BOOLEAN NOT NULL DEFAULT 0,
  fallback_used TEXT,
  user_override BOOLEAN NOT NULL DEFAULT 0,
  quality_feedback TEXT
);

CREATE INDEX IF NOT EXISTS idx_calls_mode ON calls(mode);
CREATE INDEX IF NOT EXISTS idx_calls_model ON calls(model);
CREATE INDEX IF NOT EXISTS idx_calls_ts ON calls(ts);
CREATE INDEX IF NOT EXISTS idx_calls_provider ON calls(provider);
`;

export class Telemetry {
	private db: Database;

	constructor(dbPath?: string) {
		const path = dbPath ?? DB_PATH;
		mkdirSync(dirname(path), { recursive: true });
		this.db = new Database(path);
		this.db.exec(CREATE_TABLE);
	}

	log(
		classification: Classification,
		pick: ModelPick,
		context: TaskContext,
		result: {
			inputTokens?: number;
			outputTokens?: number;
			latencyMs?: number;
			succeeded: boolean;
			fallbackUsed?: string | null;
			userOverride?: boolean;
		},
	): void {
		const stmt = this.db.prepare(`
      INSERT INTO calls (ts, mode, classifier_mode, classifier_conf, rule_matched, model, provider, transport,
                         input_tokens, output_tokens, cost_usd, latency_ms, succeeded, fallback_used, user_override, quality_feedback)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

		stmt.run(
			new Date().toISOString(),
			classification.mode,
			classification.originalMode ?? classification.mode,
			classification.confidence,
			pick.reason,
			pick.model,
			providerFromTransport(pick.transport),
			pick.transport,
			result.inputTokens ?? context.estimatedTokens,
			result.outputTokens ?? 0,
			pick.estimatedCostUsd,
			result.latencyMs ?? 0,
			result.succeeded ? 1 : 0,
			result.fallbackUsed ?? null,
			result.userOverride ? 1 : 0,
			null,
		);
	}

	query(
		sql: string,
		params?: (string | number | boolean | null | bigint | Uint8Array)[],
	): Record<string, unknown>[] {
		return this.db.prepare(sql).all(...(params ?? [])) as Record<string, unknown>[];
	}

	close(): void {
		this.db.close();
	}
}
