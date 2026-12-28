import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { editorInfoField } from "obsidian";
import { finitionAIExtension } from "../plugin/ai/ai-extension";
import { NoteAnalyses } from "../plugin/note-analysis";

export function checkAICorrectionNote(): void {
	const check = (condition: unknown, message: string) => { if (!condition) throw new Error(message); };
	const source = "Un inutile texte. Une fote.";
	const firstFile = { path: "première.md" }, otherFile = { path: "autre.md" }, analyses = new NoteAnalyses();
	const saved = analyses.activate(firstFile);
	Object.assign(saved, { aiSourcePath: firstFile.path, aiGroups: [{ id: 0, delFrom: 22, delTo: 26, delText: "fote", insText: "faute" }] });
	const runtime = { ...saved, getNoteAnalysis: (view: EditorView, update?: import("@codemirror/view").ViewUpdate) => analyses.forView(view, update) };
	const initial = EditorState.create({ doc: source, extensions: [editorInfoField, finitionAIExtension(runtime)] });
	Object.assign(initial.field(editorInfoField), { file: firstFile });
	const parent = document.body.createDiv(), reused = new EditorView({ parent, state: initial });
	try {
		for (const [file, text] of [[otherFile, "Une autre note."], [firstFile, source]] as const) {
			analyses.activate(file);
			Object.assign(reused.state.field(editorInfoField), { file });
			reused.dispatch({});
			check(!reused.dom.querySelector("[data-toolbox-correction-group]"), "Le chargement transitoire affiche les corrections sur le mauvais texte");
			reused.dispatch({ changes: { from: 0, to: reused.state.doc.length, insert: text } });
		}
		check(saved.aiGroups.length === 1 && reused.dom.querySelector(".toolbox-correction-del")?.textContent === "Une fote." && reused.dom.querySelector(".toolbox-correction-ins")?.textContent === "Une faute.", "Le retour dans la note ne réaffiche pas les corrections IA");
	} finally { reused.destroy(); parent.remove(); }
}
