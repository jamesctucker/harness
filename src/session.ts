import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getProjectRoot } from "./paths.js";
import type { Classification, ModelPick, TaskContext } from "./types.js";

export interface SessionState {
	sessionId: string;
	pick: ModelPick;
	classification: Classification;
	context: TaskContext;
	createdAt: string;
	updatedAt: string;
	messageCount: number;
}

export class SessionManager {
	private sessions: Map<string, SessionState> = new Map();
	private sessionsDir: string;

	constructor(sessionsDir?: string) {
		this.sessionsDir = sessionsDir ?? join(getProjectRoot(), "memory", "sessions", "harness");
		mkdirSync(this.sessionsDir, { recursive: true });
		this.loadFromDisk();
	}

	pin(
		sessionId: string,
		pick: ModelPick,
		classification: Classification,
		context: TaskContext,
	): SessionState {
		const now = new Date().toISOString();
		const existing = this.sessions.get(sessionId);
		const state: SessionState = {
			sessionId,
			pick,
			classification,
			context,
			createdAt: existing?.createdAt ?? now,
			updatedAt: now,
			messageCount: (existing?.messageCount ?? 0) + 1,
		};
		this.sessions.set(sessionId, state);
		this.saveToDisk(sessionId, state);
		return state;
	}

	get(sessionId: string): SessionState | undefined {
		return this.sessions.get(sessionId);
	}

	unpin(sessionId: string): void {
		this.sessions.delete(sessionId);
		const path = this.sessionPath(sessionId);
		try {
			const { unlinkSync } = require("node:fs") as typeof import("node:fs");
			unlinkSync(path);
		} catch {
			// file may not exist
		}
	}

	list(): SessionState[] {
		return [...this.sessions.values()].sort(
			(a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
		);
	}

	private sessionPath(sessionId: string): string {
		return join(this.sessionsDir, `${sessionId}.json`);
	}

	private saveToDisk(sessionId: string, state: SessionState): void {
		writeFileSync(this.sessionPath(sessionId), JSON.stringify(state, null, 2));
	}

	private loadFromDisk(): void {
		try {
			const { readdirSync } = require("node:fs") as typeof import("node:fs");
			const files = readdirSync(this.sessionsDir);
			for (const file of files) {
				if (!file.endsWith(".json")) continue;
				const sessionId = file.replace(".json", "");
				const raw = readFileSync(join(this.sessionsDir, file), "utf-8");
				const state = JSON.parse(raw) as SessionState;
				this.sessions.set(sessionId, state);
			}
		} catch {
			// directory may not exist or be empty
		}
	}
}
