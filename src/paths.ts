import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

let _projectRoot: string | undefined;

export function getProjectRoot(): string {
	if (_projectRoot) return _projectRoot;

	const envRoot = process.env.HARNESS_ROOT;
	if (envRoot) {
		_projectRoot = envRoot;
		return _projectRoot;
	}

	const sourceConfig = join(import.meta.dir, "..", "config");
	if (existsSync(join(sourceConfig, "models.yml"))) {
		_projectRoot = join(import.meta.dir, "..");
		return _projectRoot;
	}

	const binDir = dirname(process.execPath);
	const binParentConfig = join(binDir, "..", "config");
	if (existsSync(join(binParentConfig, "models.yml"))) {
		_projectRoot = join(binDir, "..");
		return _projectRoot;
	}

	const cwdConfig = join(process.cwd(), "config");
	if (existsSync(join(cwdConfig, "models.yml"))) {
		_projectRoot = process.cwd();
		return _projectRoot;
	}

	throw new Error(
		"Cannot find harness config directory. Run from the project root, set HARNESS_ROOT, or pass --config.",
	);
}

export function resolveConfigPath(filename?: string): string {
	const root = getProjectRoot();
	return filename ? join(root, "config", filename) : join(root, "config");
}

export function resolveSkillsDir(): string {
	return join(getProjectRoot(), "skills");
}

export function resolvePromptsDir(): string {
	return join(getProjectRoot(), "src", "prompts");
}

export function resolveDbPath(): string {
	return join(getProjectRoot(), "memory", "audit", "harness.db");
}
