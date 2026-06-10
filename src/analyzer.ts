import { execSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { basename, join } from "node:path";
import type { ReasoningLevel, TaskContext } from "./types.js";

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp"]);

export function analyze(task: string, cwd: string): TaskContext {
	const fileCount = countFiles(cwd);
	const hasImage = detectImage(task) || hasImageFiles(cwd);
	const estimatedTokens = estimateTokens(task);
	const repoName = getRepoName(cwd);
	const estimatedDiffLines = guessDiffLines(task);
	const reasoningLevel = guessReasoningLevel(task);

	return {
		fileCount,
		hasImage,
		estimatedTokens,
		repoName,
		estimatedDiffLines,
		reasoningLevel,
	};
}

function countFiles(dir: string): number {
	let count = 0;
	try {
		const gitFiles = execSync("git ls-files", {
			cwd: dir,
			encoding: "utf-8",
			stdio: ["pipe", "pipe", "pipe"],
		}).trim();
		if (gitFiles) {
			return gitFiles.split("\n").length;
		}
	} catch {
		// not a git repo, fall back to directory walk
	}

	try {
		const entries = readdirSync(dir, { withFileTypes: true });
		for (const entry of entries) {
			if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
			if (entry.isDirectory()) {
				count += countFiles(join(dir, entry.name));
			} else {
				count++;
			}
		}
	} catch {
		// directory might not be readable
	}
	return count;
}

function detectImage(task: string): boolean {
	return IMAGE_EXTENSIONS.has("") ? false : /\.(png|jpe?g|gif|webp|svg|bmp)/i.test(task);
}

function hasImageFiles(dir: string): boolean {
	try {
		const gitFiles = execSync("git ls-files", {
			cwd: dir,
			encoding: "utf-8",
			stdio: ["pipe", "pipe", "pipe"],
		}).trim();
		if (gitFiles) {
			return gitFiles
				.split("\n")
				.some((f) => IMAGE_EXTENSIONS.has(`.${f.split(".").pop() ?? ""}`.toLowerCase()));
		}
	} catch {
		// not a git repo
	}
	return false;
}

function estimateTokens(task: string): number {
	return Math.ceil(task.split(/\s+/).length / 0.75);
}

function getRepoName(cwd: string): string | undefined {
	try {
		const remote = execSync("git remote get-url origin", {
			cwd,
			encoding: "utf-8",
			stdio: ["pipe", "pipe", "pipe"],
		}).trim();
		const match = remote.match(/([^/]+?)(?:\.git)?$/);
		return match?.[1];
	} catch {
		return basename(cwd);
	}
}

function guessDiffLines(task: string): number {
	const lower = task.toLowerCase();
	if (
		/\b(find|search|list|show|where|grep|look up|lookup|locate|which|check|verify)\b/i.test(lower)
	)
		return 5;
	if (
		/\b(cleanup|clean up|organize|organise|tidy|sort|dedupe|deduplicate|merge|consolidate|update|bump|sync|format)\b/i.test(
			lower,
		)
	)
		return 15;
	if (/\b(rename|move|delete|remove)\b/i.test(lower)) return 20;
	if (/\b(fix|patch|hotfix|minor|tweak|adjust)\b/i.test(lower)) return 30;
	if (/\b(add|implement|create|build|new|write)\b/i.test(lower)) return 80;
	if (/\b(refactor|restructure|reorganize|migrate)\b/i.test(lower)) return 150;
	if (/\b(rewrite|rebuild|rearchitect|overhaul|replace)\b/i.test(lower)) return 300;
	return 100;
}

export function guessReasoningLevel(task: string): ReasoningLevel {
	const lower = task.toLowerCase();
	if (
		/\b(review|audit|security|architect|design|diagnose|investigate|analyze|optimise|optimize|debug|trace|figure out|understand|explain)\b/i.test(
			lower,
		)
	)
		return 3;
	if (
		/\b(add|implement|build|create|write|refactor|migrate|restructure|rearchitect|rewrite|overhaul|replace)\b/i.test(
			lower,
		)
	)
		return 2;
	return 1;
}
