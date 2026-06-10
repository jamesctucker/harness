#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { createOpencodeClient } from "@opencode-ai/sdk";
import { DeepseekFlashClassifier } from "./classifier.js";
import { loadConfig } from "./config.js";
import { runDoctorChecks } from "./doctor.js";
import { Executor } from "./executor.js";
import { getModeDescriptions } from "./modes/implement.js";
import { Router } from "./router.js";
import { Telemetry } from "./telemetry.js";
import { MODES } from "./types.js";

function usage(): never {
	console.log(`harness — intelligent LLM orchestrator

Usage:
  harness <mode> <task>           Run a task in the given mode
  harness doctor                  Check all provider and model health
  harness stats                   Show routing statistics
  harness --help                  Show this help

Modes:
${getModeDescriptions()}

Options:
  --model <id>          Force a specific model (bypasses router + classifier)
  --mode <mode>         Force a specific mode (bypasses classifier only)
  --session <id>        Continue an existing session (pinned model)
  --reclassify          Re-classify and re-route for a continued session
  --dry-run             Show the decision chain without executing
  --verbose             Show the decision chain before executing
  --config <path>       Path to config directory (default: ./config)
  --help                Show this help

Examples:
  harness implement "rename UserService to AccountService"
  harness implement --dry-run "add auth to the API"
  harness implement --model deepseek-v4-pro "refactor the database layer"
  harness implement --session abc123 "continue the previous task"
  harness doctor
  harness stats
`);
	process.exit(0);
}

async function main() {
	const args = process.argv.slice(2);

	if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
		usage();
	}

	if (args[0] === "doctor") {
		const configDir = args.includes("--config") ? args[args.indexOf("--config") + 1] : undefined;
		const appConfig = loadConfig(configDir);
		const checks = await runDoctorChecks(appConfig.models, appConfig.providers, appConfig.adapters);

		for (const check of checks) {
			const icon = check.status === "ok" ? "✓" : check.status === "warn" ? "⚠" : "✗";
			console.log(`  ${icon} ${check.name}: ${check.message}`);
		}

		const hasFailures = checks.some((c) => c.status === "fail");
		process.exit(hasFailures ? 1 : 0);
		return;
	}

	if (args[0] === "stats") {
		const telemetry = new Telemetry();

		const modeStats = telemetry.query(`
			SELECT mode, COUNT(*) as count, SUM(cost_usd) as total_cost,
			       AVG(latency_ms) as avg_latency,
			       SUM(CASE WHEN fallback_used IS NOT NULL AND fallback_used != '' THEN 1 ELSE 0 END) as fallbacks
			FROM calls GROUP BY mode ORDER BY count DESC
		`);

		const summary = telemetry.query(`
			SELECT COUNT(*) as total_calls, SUM(cost_usd) as total_cost,
			       AVG(latency_ms) as avg_latency,
			       SUM(CASE WHEN fallback_used IS NOT NULL AND fallback_used != '' THEN 1 ELSE 0 END) as total_fallbacks,
			       SUM(CASE WHEN user_override = 1 THEN 1 ELSE 0 END) as overrides
			FROM calls
		`);

		console.log("harness stats");
		console.log("=============\n");

		if (modeStats.length === 0) {
			console.log("No calls recorded yet. Run some tasks to populate stats.");
		} else {
			console.log("By mode:");
			console.log(
				`${"Mode".padEnd(12)} ${"Calls".padStart(6)} ${"Cost".padStart(10)} ${"Avg Lat".padStart(8)} ${"Fallbacks".padStart(10)}`,
			);
			console.log("-".repeat(50));
			for (const row of modeStats as Record<string, unknown>[]) {
				const mode = String(row.mode ?? "").padEnd(12);
				const count = String(row.count ?? 0).padStart(6);
				const cost = `$${Number(row.total_cost ?? 0).toFixed(4)}`.padStart(10);
				const latency = `${Math.round(Number(row.avg_latency ?? 0))}ms`.padStart(8);
				const fallbacks = String(row.fallbacks ?? 0).padStart(10);
				console.log(`${mode} ${count} ${cost} ${latency} ${fallbacks}`);
			}

			const s = summary[0] as Record<string, unknown> | undefined;
			if (s) {
				console.log(`\nSummary:`);
				console.log(`  Total calls:    ${s.total_calls}`);
				console.log(`  Total cost:     $${Number(s.total_cost ?? 0).toFixed(4)}`);
				console.log(`  Avg latency:    ${Math.round(Number(s.avg_latency ?? 0))}ms`);
				console.log(`  Fallbacks:      ${s.total_fallbacks}`);
				console.log(`  Overrides:      ${s.overrides}`);
			}
		}

		telemetry.close();
		return;
	}

	const mode = args[0];
	if (!mode || !MODES.includes(mode as (typeof MODES)[number])) {
		console.error(`Unknown mode: ${mode}`);
		console.error(`Valid modes: ${MODES.join(", ")}`);
		process.exit(1);
	}

	const taskArgs = args.slice(1);
	let task = taskArgs.filter((a) => !a.startsWith("--")).join(" ");

	const parsed = parseArgs({
		args: taskArgs,
		options: {
			model: { type: "string" },
			mode: { type: "string" },
			"dry-run": { type: "boolean" },
			verbose: { type: "boolean" },
			config: { type: "string" },
			file: { type: "string" },
			session: { type: "string" },
			reclassify: { type: "boolean" },
		},
		strict: false,
		allowPositionals: true,
	});

	if (parsed.values.file) {
		const filePath = parsed.values.file as string;
		if (filePath === "-") {
			task = await readStdin();
		} else {
			const { readFileSync: readFile } = await import("node:fs");
			task = readFile(filePath, "utf-8");
		}
	}

	if (!task || task.trim().length === 0) {
		// Auto-detect piped stdin when no task provided positionally
		if (!process.stdin.isTTY) {
			task = await readStdin();
		}
	}

	if (!task || task.trim().length === 0) {
		console.error("Error: no task description provided");
		console.error('Usage: harness <mode> "task description"');
		process.exit(1);
	}

	const configDir = (parsed.values.config as string | undefined) ?? undefined;
	const appConfig = loadConfig(configDir);

	const baseUrl = appConfig.providers.get("opencode-go")?.baseUrl ?? "http://localhost:4096";
	const client = createOpencodeClient({ baseUrl: baseUrl as `${string}://${string}` });

	const classifierAdapter =
		appConfig.adapters.get("deepseek-v4-flash") ?? [...appConfig.adapters.values()][0];
	const classifier = new DeepseekFlashClassifier(classifierAdapter as any);

	const router = new Router(
		configDir ? `${configDir}/routing-rules.yml` : undefined,
		appConfig.models,
	);
	router.setModels(appConfig.models);

	const telemetry = new Telemetry();

	const executor = new Executor(
		client,
		classifier,
		router,
		appConfig.models,
		configDir ? `${configDir}/../skills` : undefined,
	);

	try {
		const result = await executor.execute(task, mode, {
			dryRun: parsed.values["dry-run"] as boolean,
			verbose: parsed.values.verbose as boolean,
			modelOverride: parsed.values.model as string | undefined,
			modeOverride: parsed.values.mode as string | undefined,
			sessionId: parsed.values.session as string | undefined,
			reclassify: parsed.values.reclassify as boolean | undefined,
		});

		if (!parsed.values["dry-run"] && result.output) {
			console.log(result.output);
			if (result.sessionId) {
				console.log(`\n[session: ${result.sessionId}]`);
			}
		}

		telemetry.log(result.classification, result.pick, result.context, {
			succeeded: !!(result.output || parsed.values["dry-run"]),
			fallbackUsed: result.pick.fallback,
			userOverride: !!(parsed.values.model || parsed.values.mode),
			inputTokens: result.inputTokens,
			outputTokens: result.outputTokens,
			latencyMs: result.latencyMs,
		});
	} catch (error) {
		console.error(`Error: ${error instanceof Error ? error.message : error}`);
		process.exit(1);
	} finally {
		telemetry.close();
	}
}

async function readStdin(): Promise<string> {
	const chunks: Buffer[] = [];
	for await (const chunk of process.stdin) {
		chunks.push(Buffer.from(chunk));
	}
	return Buffer.concat(chunks).toString("utf-8");
}

main().catch((error) => {
	console.error(`Fatal: ${error instanceof Error ? error.message : error}`);
	process.exit(1);
});
