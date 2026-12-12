import { EditorView } from "@codemirror/view";

export const correctionTheme = EditorView.baseTheme({
	".toolbox-correction-applied": { backgroundColor: "color-mix(in srgb, var(--color-yellow) 45%, transparent)" },
	".toolbox-correction-del": {
		textDecoration: "line-through", color: "#c0392b", cursor: "pointer",
	},
	".toolbox-correction-ins": {
		textDecoration: "underline", color: "#1e8449", cursor: "pointer", marginLeft: "0.15em",
	},
	".toolbox-correction-margin": {
		position: "absolute", inset: "0", overflow: "hidden", pointerEvents: "none",
	},
	".toolbox-correction-margin .toolbox-correction-margin-line": {
		position: "absolute", borderLeft: "2px solid var(--color-red, #c0392b)",
	},
	".markdown-source-view.mod-cm6.is-live-preview & .cm-line.toolbox-correction-text-line": {
		height: "auto",
	},
	".toolbox-correction-reject, .toolbox-correction-preview-toggle": {
		display: "inline-flex", verticalAlign: "middle", marginLeft: "0.2em", padding: "2px", color: "var(--text-muted)",
	},
	".toolbox-correction-margin .toolbox-correction-preview-toggle": {
		position: "absolute", pointerEvents: "auto", margin: "0", width: "20px", height: "24px", minHeight: "0", minWidth: "0",
	},
	".toolbox-correction-paragraph-preview": {
		maxWidth: "min(42rem, calc(100vw - 2rem))", maxHeight: "50vh", overflow: "auto", whiteSpace: "pre-wrap", overflowWrap: "anywhere",
		padding: "12px", color: "var(--text-normal)", background: "var(--background-primary)", fontFamily: "var(--font-text, inherit)",
		fontSize: "var(--font-text-size, inherit)", lineHeight: "var(--line-height-normal, 1.5)",
	},
	".toolbox-correction-del:focus-visible, .toolbox-correction-ins:focus-visible, .toolbox-correction-reject:focus-visible, .toolbox-correction-preview-toggle:focus-visible": {
		outline: "2px solid var(--interactive-accent)", outlineOffset: "2px",
	},
	"body.is-mobile & .toolbox-correction-reject, body.is-mobile & .toolbox-correction-preview-toggle": {
		minWidth: "44px", minHeight: "44px",
	},
});
