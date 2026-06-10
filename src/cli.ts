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
  harness --help                  Show this help

Modes:
${getModeDescriptions()}

Options:
  --model <model>       Override the model selection (skips router)
  --mode <mode>         Override the classifier mode (skips classifier)
  --dry-run             Show the decision chain without executing
  --verbose             Show the decision chain before executing
  --config <path>       Path to config directory (default: ./config)
  --help                Show this help

Examples:
  harness implement "rename UserService to AccountService"
  harness implement --dry-run "add auth to the API"
  harness implement --model deepseek-v4-pro "refactor the database layer"
  harness doctor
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
		});

		if (!parsed.values["dry-run"] && result.output) {
			console.log(result.output);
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
