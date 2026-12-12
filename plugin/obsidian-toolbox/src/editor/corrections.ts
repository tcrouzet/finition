import { Decoration, DecorationSet, EditorView, ViewPlugin, ViewUpdate, WidgetType } from "@codemirror/view";
import type { Range, Text } from "@codemirror/state";
import { editorInfoField, setIcon } from "obsidian";
import { applyCorrectionHistory, correctionHistory, mapCorrections, resolveCorrection } from "./correction-history";
import { closeParagraphPreview, paragraphPreview } from "./paragraph-preview";
import { whitespaceDisplay } from "./whitespace-display";
import { reviewSequences, type ReviewGroup } from "./review-sequences";
import { correctionTheme } from "./correction-theme";
import type { CorrectionGroup } from "../text/corrections";

export type { CorrectionGroup } from "../text/corrections";

export interface CorrectionHost {
	getState?: (view: EditorView, update?: ViewUpdate) => CorrectionHost;
	groups: CorrectionGroup[];
	version: number;
	sourcePath: string | null;
	onHighlights?: (view: EditorView, highlights: Array<{ from: number; to: number }>) => void;
}

class CorrectionWidget extends WidgetType {
	constructor(
		private readonly text: string,
		private readonly groupId: number,
		private readonly kind: "insert" | "delete" | "reject" | "undo" = "insert"
	) {
		super();
	}

	get lineBreaks(): number { return this.kind === "reject" || this.kind === "undo" ? 0 : this.text.split("\n").length - 1; }

	toDOM(): HTMLElement {
		if (this.kind === "undo") {
			const button = createEl("button", { cls: "clickable-icon toolbox-correction-reject", attr: { type: "button", title: this.text, "aria-label": this.text } });
			button.dataset.toolboxAppliedUndo = String(this.groupId);
			setIcon(button, "undo-2");
			return button;
		}
		const label = this.kind === "reject" ? "Refuser la correction" : "Accepter la correction";
		const span = this.kind === "reject" ? createEl("button", { cls: "clickable-icon toolbox-correction-reject", attr: { type: "button", "aria-label": label } }) : createSpan({ attr: { role: "button", tabindex: "0", "aria-label": label } });
		if (this.kind === "reject") setIcon(span, "trash-2");
		else { span.className = this.kind === "delete" ? "toolbox-correction-del" : "toolbox-correction-ins"; span.textContent = this.text; }
		span.dataset.toolboxCorrectionGroup = String(this.groupId);
		span.dataset.toolboxCorrectionAction = this.kind === "reject" ? "reject" : "accept";
		span.setAttribute("title", label);
		return span;
	}

	eq(other: CorrectionWidget): boolean {
		return other.text === this.text && other.groupId === this.groupId && other.kind === this.kind;
	}
}

function buildAIDecorations(groups: CorrectionGroup[], document: Text): DecorationSet {
	const marks: Range<Decoration>[] = [];
	for (const g of groups) {
		const display = whitespaceDisplay(document, g);
		if (display) {
			if (display.removed) marks.push(Decoration.widget({ widget: new CorrectionWidget(display.removed, g.id, "delete"), side: 4 }).range(display.anchor));
			if (display.added) marks.push(Decoration.widget({ widget: new CorrectionWidget(display.added, g.id), side: 5 }).range(display.anchor));
			marks.push(Decoration.widget({ widget: new CorrectionWidget("", g.id, "reject"), side: 6 }).range(display.anchor));
			continue;
		}
		if (g.delFrom < g.delTo) {
			marks.push(Decoration.mark({
				class: "toolbox-correction-del",
				attributes: {
					"data-toolbox-correction-group": String(g.id),
					"data-toolbox-correction-action": "accept",
					title: "Cliquer pour appliquer la correction",
					role: "button", tabindex: "0", "aria-label": "Accepter la correction",
				},
			}).range(g.delFrom, g.delTo));
		}
		if (g.insText) marks.push(Decoration.widget({ widget: new CorrectionWidget(g.insText, g.id), side: 1 }).range(g.delTo));
		if (g.insText || g.delFrom < g.delTo) {
			marks.push(Decoration.widget({ widget: new CorrectionWidget("", g.id, "reject"), side: 2 }).range(g.delTo));
		}
	}
	const decorations = Decoration.set(marks, true);
	const lines = new Set<number>();
	decorations.between(0, document.length, (from, to) => {
		const lastLine = document.lineAt(to).number;
		for (let number = document.lineAt(from).number; number <= lastLine; number++) lines.add(document.line(number).from);
	});
	return decorations.update({ add: Array.from(lines, from => Decoration.line({ class: "toolbox-correction-text-line" }).range(from)), sort: true });
}

// Applied groups describe the inverse change against the text currently saved in the note.
export function correctionExtension(host: CorrectionHost, appliedUndoLabel?: string) {
	const decorations = (groups: CorrectionGroup[], document: Text): DecorationSet => {
		if (!appliedUndoLabel) return buildAIDecorations(groups, document);
		const marks: Range<Decoration>[] = [];
		for (const group of groups) {
			if (group.delFrom < group.delTo) marks.push(Decoration.mark({ class: "toolbox-correction-applied" }).range(group.delFrom, group.delTo));
			const label = group.insText ? appliedUndoLabel + " · " + group.insText : appliedUndoLabel;
			marks.push(Decoration.widget({ widget: new CorrectionWidget(label, group.id, "undo"), side: 1 }).range(group.delTo));
		}
		return Decoration.set(marks, true);
	};
	return ViewPlugin.fromClass(
		class {
			private host: CorrectionHost;
			decorations: DecorationSet;
			private visibleGroups: ReviewGroup[] = [];
			private lastVersion: number;
			private sourceView: boolean;
			private readonly handleClick: (event: Event) => void;
			private readonly handleKeyDown: (event: KeyboardEvent) => void;
			private readonly view: EditorView;

			constructor(view: EditorView) {
				this.view = view;
				this.host = host.getState?.(view) ?? host;
				this.lastVersion = this.host.version;
				this.sourceView = this.isSourceView();
				this.decorations = this.sourceView ? this.render() : Decoration.none;

				this.handleClick = (event: Event) => {
					if (!this.isSourceView() || this.view.state.readOnly) return;
					const target = event.target as HTMLElement | null;
					const marker = target?.closest<HTMLElement>(appliedUndoLabel ? "[data-toolbox-applied-undo]" : "[data-toolbox-correction-group]");
					if (!marker) return;
					const id = Number(appliedUndoLabel ? marker.dataset.toolboxAppliedUndo : marker.dataset.toolboxCorrectionGroup);
					const action = marker.dataset.toolboxCorrectionAction;
					const group = this.visibleGroups.find((g) => g.id === id);
					if (!group || appliedUndoLabel && this.view.state.doc.sliceString(group.delFrom, group.delTo) !== group.delText) return;
					resolveCorrection(this.view, this.host, group.members ?? group, Boolean(appliedUndoLabel) || action === "accept");
					this.view.focus();
					event.preventDefault();
				};
				this.handleKeyDown = event => {
					if (appliedUndoLabel) return;
					if (event.key === "Escape" && closeParagraphPreview(this.view)) { event.preventDefault(); event.stopPropagation(); return; }
					if (event.key !== "Enter" && event.key !== " ") return;
					if (!(event.target as HTMLElement | null)?.closest(".toolbox-correction-del, .toolbox-correction-ins")) return;
					this.handleClick(event);
					event.stopPropagation();
				};
				view.dom.addEventListener("click", this.handleClick);
				view.dom.addEventListener("keydown", this.handleKeyDown, true);
				this.publishHighlights();
			}

			destroy(): void {
				this.view.dom.removeEventListener("click", this.handleClick);
				this.view.dom.removeEventListener("keydown", this.handleKeyDown, true);
			}

			private isSourceView(): boolean {
				return this.host.sourcePath !== null && this.view.state.field(editorInfoField, false)?.file?.path === this.host.sourcePath;
			}

			private render(): DecorationSet {
				const doc = this.view.state.doc;
				this.visibleGroups = appliedUndoLabel || !this.host.groups.length ? this.host.groups : reviewSequences(doc.toString(), this.host.groups);
				return decorations(this.visibleGroups, doc);
			}

			private publishHighlights(): void {
				host.onHighlights?.(this.view, this.sourceView
					? this.visibleGroups.map(group => ({ from: group.delFrom, to: group.delTo })) : []);
			}

			update(update: ViewUpdate): void {
				const wasSource = this.sourceView;
				const previousHost = this.host;
				this.host = host.getState?.(this.view, update) ?? host;
				this.sourceView = this.isSourceView();
				if (!this.sourceView) {
					this.visibleGroups = [];
					this.decorations = Decoration.none;
					this.lastVersion = -1;
					this.publishHighlights();
					return;
				}
				if (update.docChanged && wasSource && !host.getState) {
					// Remappe les suggestions restantes après une édition
					// (validation d'une autre suggestion, frappe manuelle...) :
					// sans ça leurs positions deviendraient fausses.
					this.host.groups = mapCorrections(this.host.groups, update.changes);
				}
				applyCorrectionHistory(this.host, update.transactions ?? [], this.view.state.doc);
				if (update.docChanged || previousHost !== this.host || this.lastVersion !== this.host.version) {
					this.lastVersion = this.host.version;
					this.decorations = this.render();
				}
				this.publishHighlights();
			}
		},
		{ decorations: (instance) => instance.decorations, provide: () => [correctionHistory, paragraphPreview, correctionTheme] }
	);
}
