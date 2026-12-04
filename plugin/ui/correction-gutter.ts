import { correctionGutter as gutter } from "../obsidian-toolbox/src/editor/correction-gutter";
import { getCorrectionHost, type AIGroupHost } from "../ai/ai-extension";

export function correctionGutter(host: AIGroupHost) {
	return gutter(getCorrectionHost(host), ".finition-grammalecte-spelling, .finition-grammalecte-grammar");
}
