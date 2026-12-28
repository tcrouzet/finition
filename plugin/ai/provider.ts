import type { FinitionSettings } from "../types";
import type { SecretStorage } from "obsidian";
import { CODEX_MODEL } from "./codex";
import { CLAUDE_CODE_MODEL } from "./claude-code";
import modelPresets from "./models.json";

export type AIProvider = "anthropic" | "openai" | "codex" | "claude-code";

export function aiModelName(connection: { provider: AIProvider; model: string }): string {
	if (connection.provider === "claude-code") return connection.model ? `Claude Code · ${connection.model}` : "Claude Code";
	return connection.provider === "codex" ? connection.model ? `Codex · ${connection.model}` : "Codex" : modelPresets.find(preset => preset.value === connection.model)?.label ?? connection.model;
}

export function detectProvider(model: string): AIProvider {
	if (model === CODEX_MODEL) return "codex";
	if (model === CLAUDE_CODE_MODEL) return "claude-code";
	const m = model.toLowerCase();
	// "gpt-...", "o1-...", "o3-...", "o4-..." : familles de modèles OpenAI.
	if (m.startsWith("gpt") || /^o\d/.test(m)) return "openai";
	return "anthropic";
}

export function getAIConnection(settings: FinitionSettings, secrets: Pick<SecretStorage, "getSecret">): { provider: AIProvider; apiKey: string; model: string; baseUrl?: string; effort?: string; executable?: string } {
	if (settings.aiModel === CLAUDE_CODE_MODEL || settings.aiModel === CODEX_MODEL) {
		const claude = settings.aiModel === CLAUDE_CODE_MODEL;
		const effort = (claude ? settings.claudeCodeEffort : settings.codexEffort).trim();
		if (!/^[a-z][a-z0-9_-]{0,31}$/u.test(effort)) throw new Error(`Choisis un effort de raisonnement ${claude ? "Claude Code" : "Codex"} dans les réglages de Finition.`);
		return { provider: claude ? "claude-code" : "codex", apiKey: "", model: (claude ? settings.claudeCodeModel : settings.codexModel).trim(), effort, executable: (claude ? settings.claudeCodePath : settings.codexPath).trim() };
	}
	if (settings.localAIServer.trim()) {
		let url: URL;
		try { url = new URL(settings.localAIServer.trim()); }
		catch { throw new Error("Serveur local : adresse HTTP ou HTTPS invalide."); }
		if (!/^https?:$/u.test(url.protocol) || url.username || url.password || url.search || url.hash) {
			throw new Error("Serveur local : utilise une adresse HTTP ou HTTPS sans identifiants, paramètres ni fragment.");
		}
		const model = settings.localAIModel.trim();
		if (!model) throw new Error("Serveur local : renseigne le champ Modèle local dans les réglages de Finition.");
		const path = url.pathname.replace(/\/+$/u, "");
		url.pathname = path.endsWith("/v1") ? path : `${path}/v1`;
		return { provider: "openai", apiKey: "", model, baseUrl: url.href.replace(/\/$/u, "") };
	}
	const provider = detectProvider(settings.aiModel);
	const id = provider === "openai" ? settings.openaiSecretId : settings.anthropicSecretId;
	const apiKey = id ? secrets.getSecret(id) : null;
	if (!apiKey) throw new Error(`choisis une clé API ${provider === "openai" ? "OpenAI" : "Anthropic"} dans Réglages → Finition → Corrections IA.`);
	return { provider, apiKey, model: settings.aiModel };
}
