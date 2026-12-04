import type { EditorView } from "@codemirror/view";
import { toggleParagraphPreview as toggle } from "../obsidian-toolbox/src/editor/paragraph-preview";
import { getCorrectionHost, type AIGroupHost } from "./ai-extension";

export { closeParagraphPreview, correctedParagraph, paragraphPreview, paragraphPreviewRanges } from "../obsidian-toolbox/src/editor/paragraph-preview";

export function toggleParagraphPreview(view: EditorView, host: AIGroupHost, from: number, to: number): void {
	toggle(view, getCorrectionHost(host), from, to);
}
