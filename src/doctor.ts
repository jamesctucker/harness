import { createOpencodeClient } from "@opencode-ai/sdk";
import type { ModelCall } from "./providers/base.js";
import type { DeepseekAdapter } from "./providers/deepseek.js";
import type { OpenCodeGoAdapter } from "./providers/opencode-go.js";
import type { ModelConfig, ProviderConfig } from "./types.js";

export interface DoctorCheck {
	name: string;
	status: "ok" | "warn" | "fail";
	message: string;
}

export async function runDoctorChecks(
	models: Map<string, ModelConfig>,
	providers: Map<string, ProviderConfig>,
	adapters: Map<string, ModelCall>,
): Promise<DoctorCheck[]> {
	const checks: DoctorCheck[] = [];

	// Check OpenCode SDK connectivity
	try {
		const baseUrl = providers.get("opencode-go")?.baseUrl ?? "http://localhost:4096";
		const client = createOpencodeClient({ baseUrl });
		await client.session.list();
		checks.push({ name: "OpenCode SDK", status: "ok", message: `connected (${baseUrl})` });
	} catch (error) {
		checks.push({
			name: "OpenCode SDK",
			status: "fail",
			message: `cannot connect to OpenCode server: ${error instanceof Error ? error.message : error}`,
		});
	}

	// Check Deepseek API
	const deepseekAdapter = adapters.get("deepseek") as DeepseekAdapter | undefined;
	if (deepseekAdapter) {
		const healthy = await deepseekAdapter.healthCheck();
		checks.push({
			name: "Deepseek API",
			status: healthy ? "ok" : "fail",
			message: healthy ? "OK" : "API key missing or unreachable",
		});
	} else {
		checks.push({
			name: "Deepseek API",
			status: "warn",
			message: "no Deepseek adapter registered",
		});
	}

	// Check OpenCode Go adapter
	const opencodeAdapter = adapters.get("opencode-go") as OpenCodeGoAdapter | undefined;
	if (opencodeAdapter) {
		const healthy = await opencodeAdapter.healthCheck();
		checks.push({
			name: "OpenCode Go",
			status: healthy ? "ok" : "fail",
			message: healthy ? "OK" : "OpenCode server unreachable",
		});
	} else {
		checks.push({
			name: "OpenCode Go",
			status: "warn",
			message: "no OpenCode Go adapter registered",
		});
	}

	// Check model registry
	const modelCount = models.size;
	const modelErrors: string[] = [];
	for (const [id, config] of models) {
		if (!adapters.has(config.transport) && !adapters.has(id)) {
			modelErrors.push(`${id}: no adapter for transport "${config.transport}"`);
		}
	}
	if (modelErrors.length > 0) {
		checks.push({
			name: "Models registry",
			status: "fail",
			message: `${modelCount} models, ${modelErrors.length} errors: ${modelErrors.join("; ")}`,
		});
	} else {
		checks.push({
			name: "Models registry",
			status: "ok",
			message: `${modelCount} models, 0 errors`,
		});
	}

	// Check API keys
	const apiKeyIssues: string[] = [];
	for (const [provider, config] of providers) {
		if (!config.apiKey && provider !== "opencode-go") {
			apiKeyIssues.push(`${provider}: API key not set`);
		}
	}
	if (apiKeyIssues.length > 0) {
		checks.push({
			name: "API keys",
			status: "warn",
			message: apiKeyIssues.join("; "),
		});
	} else {
		checks.push({ name: "API keys", status: "ok", message: "all keys present" });
	}

	return checks;
}
