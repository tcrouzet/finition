import type { Text, Transaction } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { applyCorrectionHistory as apply, resetCorrectionHistory as reset, resolveCorrection as resolve } from "../obsidian-toolbox/src/editor/correction-history";
import { getCorrectionHost, type AIGroup, type AIGroupHost } from "./ai-extension";

export { correctionHistory } from "../obsidian-toolbox/src/editor/correction-history";
export { mapCorrections as mapAIGroups } from "../obsidian-toolbox/src/text/corrections";

export function resetCorrectionHistory(host: AIGroupHost): void {
	reset(getCorrectionHost(host));
}

export function resolveCorrection(view: EditorView, host: AIGroupHost, group: AIGroup, accept: boolean): void {
	resolve(view, getCorrectionHost(host), group, accept);
}

export function applyCorrectionHistory(host: AIGroupHost, transactions: readonly Transaction[], document: Text): void {
	apply(getCorrectionHost(host), transactions, document);
}
