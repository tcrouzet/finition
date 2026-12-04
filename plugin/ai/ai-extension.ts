import type { EditorView, ViewUpdate } from "@codemirror/view";
import { correctionExtension, type CorrectionGroup, type CorrectionHost } from "../obsidian-toolbox/src/editor/corrections";

export type AIGroup = CorrectionGroup;

export interface AIGroupHost {
	getNoteAnalysis?: (view: EditorView, update?: ViewUpdate) => AIGroupHost;
	aiGroups: AIGroup[];
	aiGroupsVersion: number;
	aiSourcePath: string | null;
	updateAICorrectionHighlights?: (view: EditorView, highlights: Array<{ from: number; to: number }>) => void;
}

const hosts = new WeakMap<AIGroupHost, CorrectionHost>();

export function getCorrectionHost(host: AIGroupHost): CorrectionHost {
	let shared = hosts.get(host);
	if (!shared) {
		shared = {
			get groups() { return host.aiGroups; },
			set groups(groups) { host.aiGroups = groups; },
			get version() { return host.aiGroupsVersion; },
			set version(version) { host.aiGroupsVersion = version; },
			get sourcePath() { return host.aiSourcePath; },
			set sourcePath(path) { host.aiSourcePath = path; },
			getState: host.getNoteAnalysis ? (view, update) => getCorrectionHost(host.getNoteAnalysis!(view, update)) : undefined,
			onHighlights: (view, highlights) => host.updateAICorrectionHighlights?.(view, highlights),
		};
		hosts.set(host, shared);
	}
	return shared;
}

export function finitionAIExtension(host: AIGroupHost) {
	return correctionExtension(getCorrectionHost(host));
}
