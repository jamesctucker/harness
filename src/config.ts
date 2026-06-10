import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { resolveConfigPath } from "./paths.js";
import type { ModelCall } from "./providers/base.js";
import { DeepseekAdapter } from "./providers/deepseek.js";
import { OpenCodeGoAdapter } from "./providers/opencode-go.js";
import { OpenRouterAdapter } from "./providers/openrouter.js";
import type { ModelConfig, ProviderConfig, RoutingConfig } from "./types.js";

const ModelConfigSchema = z.object({
	id: z.string(),
	transport: z.string(),
	model: z.string(),
	capabilities: z.array(z.string()),
	cost_per_1m_input: z.number().optional(),
	cost_per_1m_output: z.number().optional(),
});

const ModelsConfigSchema = z.object({
	version: z.literal(1),
	models: z.array(ModelConfigSchema),
});

const ProviderEntrySchema = z.object({
	api_key: z.string().optional(),
	base_url: z.string().optional(),
});

const ProvidersConfigSchema = z.record(z.string(), ProviderEntrySchema);

function resolveApiKey(key: string | undefined): string {
	if (!key) return "";
	if (key.startsWith("${") && key.endsWith("}")) {
		const envVar = key.slice(2, -1);
		return process.env[envVar] ?? "";
	}
	return key;
}

export interface AppConfig {
	models: Map<string, ModelConfig>;
	providers: Map<string, ProviderConfig>;
	adapters: Map<string, ModelCall>;
	routingConfig: RoutingConfig;
}

export function loadConfig(configDir?: string): AppConfig {
	const configPath = configDir ?? resolveConfigPath();

	// Load models
	const modelsRaw = loadYamlFile(join(configPath, "models.yml"));
	const modelsParsed = ModelsConfigSchema.parse(modelsRaw);
	const models = new Map<string, ModelConfig>();
	for (const m of modelsParsed.models) {
		models.set(m.id, {
			id: m.id,
			transport: m.transport,
			model: m.model,
			capabilities: m.capabilities,
			costPer1mInput: m.cost_per_1m_input,
			costPer1mOutput: m.cost_per_1m_output,
		});
	}

	// Load providers (prefer .local.yml)
	const localProvidersPath = join(configPath, "providers.local.yml");
	const providersPath = join(configPath, "providers.yml");
	const providersFile = existsSync(localProvidersPath) ? localProvidersPath : providersPath;

	if (!existsSync(providersFile)) {
		throw new Error(
			`No providers config found. Create providers.local.yml from providers.local.yml.example`,
		);
	}
	const providersRaw = loadYamlFile(providersFile);
	const providersParsed = ProvidersConfigSchema.parse(providersRaw);
	const providers = new Map<string, ProviderConfig>();
	for (const [key, val] of Object.entries(providersParsed)) {
		providers.set(key, {
			apiKey: resolveApiKey(val.api_key),
			baseUrl: val.base_url,
		});
	}

	// Create adapters
	const adapters = new Map<string, ModelCall>();
	for (const [id, modelConfig] of models) {
		const rawProvider = providersParsed[modelConfig.transport] ?? {
			api_key: undefined,
			base_url: undefined,
		};
		const providerConfig: ProviderConfig = {
			apiKey: resolveApiKey(rawProvider.api_key),
			baseUrl: rawProvider.base_url,
		};

		let adapter: ModelCall;
		switch (modelConfig.transport) {
			case "deepseek":
				adapter = new DeepseekAdapter(modelConfig, providerConfig);
				break;
			case "opencode-go":
				adapter = new OpenCodeGoAdapter(modelConfig, providerConfig);
				break;
			case "openrouter":
				adapter = new OpenRouterAdapter(modelConfig, providerConfig);
				break;
			default:
				throw new Error(`Unknown transport: ${modelConfig.transport} for model ${id}`);
		}
		adapters.set(id, adapter);
		// Also register by transport name for lookup
		if (!adapters.has(modelConfig.transport)) {
			adapters.set(modelConfig.transport, adapter);
		}
	}

	// Load routing rules
	const routingRaw = loadYamlFile(join(configPath, "routing-rules.yml")) as Record<string, unknown>;

	const routingConfig: RoutingConfig = {
		version: routingRaw.version as number,
		defaults: {
			fallbackChain: (routingRaw.defaults as Record<string, unknown>).fallback_chain as string[],
			classifierMinConfidence: (routingRaw.defaults as Record<string, unknown>)
				.classifier_min_confidence as number,
			belowConfidenceAction: (routingRaw.defaults as Record<string, unknown>)
				.below_confidence_action as RoutingConfig["defaults"]["belowConfidenceAction"],
		},
		rules: routingRaw.rules as RoutingConfig["rules"],
	};

	return { models, providers, adapters, routingConfig };
}

function loadYamlFile(path: string): unknown {
	if (!existsSync(path)) {
		throw new Error(`Config file not found: ${path}`);
	}
	return parseYaml(readFileSync(path, "utf-8"));
}
