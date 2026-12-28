import * as assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { Buffer } from "node:buffer";
import * as vm from "node:vm";
import * as process from "node:process";
import { build } from "esbuild";
import { rawAssets } from "../plugin/raw-assets.mjs";
import type { DiffGroup } from "../plugin/ai/diff";
import type { EditorState, TransactionSpec } from "@codemirror/state";
import type { DecorationSet, EditorView, ViewUpdate } from "@codemirror/view";
import type { AIGroupHost } from "../plugin/ai/ai-extension";
import type { GetCategory } from "../plugin/modes/structure-signature";
import type { TicIAResult } from "../plugin/modes/tic-ia";
import { checkSharedLexicon } from "./check-shared-lexicon";
import { decodeDictionary } from "../plugin/lexicon/shared";
import { adaptRepetitions } from "../plugin/lexicon/repetition-adapter";
import type { FinitionSettings } from "../plugin/types";
import { migrateAISecrets } from "../plugin/ai/secrets";
import { checkForms } from "./check-formes";
import modelPresets from "../plugin/ai/models.json";
import { checkSingleNote } from "./check-single-note";
import { countDocument, formatDocumentCount } from "../plugin/ui/document-count";
import { checkDocumentNavigation } from "./check-document-navigation";
import { computeHingeHighlights } from "../plugin/modes/hinges";
import { computeHedgingHighlights } from "../plugin/modes/hedging";
import { checkFamily } from "./check-family";
import { checkExtraDictionaryFormat } from "./check-extra-dictionary-format";
import { checkMarkdownExclusions } from "./check-markdown-exclusions";
import { checkDictionaryLemmas } from "./check-dictionary-lemmas";
import { checkCodex } from "./check-codex";
import { checkClaudeCode } from "./check-claude-code";
import { checkNoteReset } from "./check-note-reset";
import { checkAIDiff } from "./check-ai-diff";

async function main() {
	const secrets = new Map<string, string>([["finition-anthropic", "already-used"]]);
	const storage = { getSecret: (id: string) => secrets.get(id) ?? null, setSecret: (id: string, value: string) => { secrets.set(id, value); } };
	const legacy = { anthropicSecretId: "", openaiSecretId: "", aiApiKey: "legacy-anthropic", openaiApiKey: "legacy-openai" };
	assert.equal(migrateAISecrets(legacy, storage), true);
	assert.equal(legacy.anthropicSecretId, "finition-anthropic-2", "Une migration ne doit pas écraser un secret existant");
	assert.equal(storage.getSecret(legacy.anthropicSecretId), "legacy-anthropic");
	assert.equal(storage.getSecret(legacy.openaiSecretId), "legacy-openai");
	assert.ok(!("aiApiKey" in legacy) && !("openaiApiKey" in legacy), "Les anciennes clés restent dans les réglages");
	assert.ok(!JSON.stringify(legacy).includes("legacy-"), "Une clé réelle reste sérialisée avec les réglages");
	assert.equal(migrateAISecrets(legacy, storage), false, "La migration doit être idempotente");
	const failedMigration = { aiApiKey: "not-saved" };
	assert.throws(() => migrateAISecrets(failedMigration, { getSecret: () => null, setSecret() {} }), /Impossible de transférer/);
	assert.equal(failedMigration.aiApiKey, "not-saved", "Une migration échouée ne doit pas perdre la clé d’origine");
	checkAIDiff();
	assert.deepEqual(computeHingeHighlights("Et mais et OU où", ["et", "mais", "ou", "où"]).map(highlight => highlight.lemma), ["et", "mais", "et", "ou", "où"], "Chaque charnière doit garder son identité, sans distinguer les majuscules");
	assert.deepEqual(computeHedgingHighlights("D'après moi, d’après moi.", ["d’après moi"]).map(highlight => highlight.lemma), ["d’après moi", "d’après moi"], "Casse et apostrophes ne doivent pas séparer la même atténuation");
	for (const [value, words, characters] of [[0, "0W", "0S"], [1, "1W", "1S"], [999, "999W", "999S"], [1000, "1K", "1K"], [1001, "1K", "1K"], [1050, "1,1K", "1,1K"], [1500, "1,5K", "1,5K"], [10000, "10K", "10K"]] as const) {
		assert.equal(formatDocumentCount(value, "mot"), words, `Compteur de mots : ${value}`);
		assert.equal(formatDocumentCount(value, "signe"), characters, `Compteur de signes : ${value}`);
	}
	for (const [markdown, visible] of [
		['Un [lien](https://example.org/un-chemin "Titre caché").', "Un lien."],
		["Un [[Une autre note|lien]].", "Un lien."],
		["Un [lien][ref].\n\n[ref]: https://example.org/adresse\n", "Un lien.\n\n"],
		['Un <a href="https://example.org/adresse">lien</a>.', "Un lien."],
		["Un%% commentaire\nsur deux lignes %% lien.", "Un lien."],
		["Un<!-- commentaire caché --> lien.", "Un lien."],
		["Un<!-- %% ignoré --> lien.", "Un lien."],
		["Un%% [crochet ignoré %% lien.", "Un lien."],
		["Un lien.%% commentaire non refermé", "Un lien."],
		["---\ntitre: Caché\n---\nUn lien.", "Un lien."],
		["Un lien 😀\u00a0!", "Un lien 😀\u00a0!"],
	]) assert.deepEqual(countDocument(markdown), countDocument(visible), `Compteur de prose : ${markdown}`);
	const countedMarkdown = "Un [lien](https://example.org/adresse) et %%commentaire%% du texte.";
	for (const selected of ["https://example.org/adresse", "commentaire"]) {
		const from = countedMarkdown.indexOf(selected);
		assert.deepEqual(countDocument(countedMarkdown, from, from + selected.length), { words: 0, characters: 0 }, "Une sélection dans une adresse ou un commentaire est comptée");
	}
	const selectedLink = countedMarkdown.indexOf("[lien]");
	assert.deepEqual(countDocument(countedMarkdown, selectedLink, selectedLink + "[lien](https://example.org/adresse)".length), countDocument("lien"), "Le compteur d’une sélection perd le libellé visible du lien");
	await checkSharedLexicon();
	await checkFamily();
	await checkExtraDictionaryFormat();
	await checkMarkdownExclusions();
	await checkDictionaryLemmas();
	await checkCodex();
	await checkClaudeCode();
	await checkNoteReset();
	const dataSources = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "plugin/data"], { encoding: "utf8" }).split("\0").filter(file => file && existsSync(file));
	assert.ok(dataSources.every(file => file.endsWith(".json")), "Les sources de plugin/data doivent être uniquement des JSON d’analyse");
	const modules = await build({
		stdin: { contents: "export * from \"./plugin/current-note\"; export { undo, redo } from \"@codemirror/commands\"; export { synonymContext, parseSynonyms, runSynonyms } from \"./plugin/ai/synonyms\"; export * from \"./plugin/ui/left-sidebar-toggle\"; export * from \"./plugin/ui/analysis-navigation\"; export * from \"./plugin/ui/single-note\"; export * from \"./plugin/modes/formes\"; export { DEFAULT_SETTINGS, FORM_TYPES, getBuiltinPrompt, getPromptLibrary } from \"./plugin/types\"; export { default as gzipData } from \"./plugin/vendor/grammalecte/gc_rules_graph.js?gzip\"; export { EditorState } from \"@codemirror/state\"; export * from \"./plugin/ai/ai-extension\"; export * from \"./plugin/ai/protected-links\"; export * from \"./plugin/markdown-links\"; export * from \"./plugin/ai/clean\"; export * from \"./plugin/modes/punctuation\"; export * from \"./plugin/modes/repetition\"; export * from \"./plugin/modes/stereotype\"; export * from \"./plugin/modes/clause-split\"; export * from \"./plugin/modes/structure-report\"; export * from \"./plugin/modes/statistics\"; export * from \"./plugin/modes/structure-signature\"; export * from \"./plugin/modes/ternary\"; export * from \"./plugin/modes/tic-ia\"; export { engineScripts } from \"./plugin/modes/grammalecte-resources\"; export { default as FinitionPlugin } from \"./main\";", resolveDir: process.cwd() },
		bundle: true, platform: "node", format: "cjs", write: false, loader: { ".md": "text" }, external: ["obsidian"], plugins: [rawAssets],
	});
	const notices: string[] = [];
	const noticeInstances: Notice[] = [];
	const buttons: Array<{ className: string; dataset: Record<string, string>; attributes: Record<string, string>; click: () => void }> = [];
	let requestHandler: (request: { url: string; body: string; headers: Record<string, string> }) => unknown = () => { throw new Error("Appel API inattendu"); };
	class Notice {
		hidden = false;
		spinning = false;
		message = "";
		constructor(message: string | { textContent: string }) { this.setMessage(message); noticeInstances.push(this); }
		setMessage(message: string | { textContent: string }) {
			this.spinning = typeof message !== "string";
			this.message = typeof message === "string" ? message : message.textContent;
			notices.push(this.message);
		}
		hide() { this.hidden = true; }
	}
	const menuTitles: string[] = [];
	const menuDisabled = new Map<string, boolean>();
	const menuChecked = new Map<string, boolean>();
	const menuParents = new Map<string, string>();
	const menuActions = new Map<string, () => void | Promise<void>>();
	class MarkdownView {}
	class Plugin {
		manifest = { id: "finition" };
		private secrets = new Map<string, string>([["test", "test"]]);
		app = { workspace: { getActiveViewOfType: () => null, getMostRecentLeaf: (): { view: unknown } | null => null }, secretStorage: { getSecret: (id: string) => this.secrets.get(id) ?? null, setSecret: (id: string, value: string) => { this.secrets.set(id, value); } } };
		saved: Partial<FinitionSettings> | null = null;
		async loadData() { return this.saved; }
		async saveData(settings: FinitionSettings) { this.saved = settings; }
	}
	class Menu {
		constructor(private parent = "") {}
		addItem(callback: (item: { setTitle: (title: string) => unknown }) => void) {
			const parent = this.parent;
			let title = "";
			const item = {
				setTitle(value: string | { textContent: string }) { title = typeof value === "string" ? value : value.textContent; menuTitles.push(title); menuParents.set(title, parent); return this; },
				setSubmenu() { return new Menu(title); },
				setIcon() { return this; }, setChecked(value: boolean) { menuChecked.set(title, value); return this; }, setDisabled(value: boolean) { menuDisabled.set(menuTitles[menuTitles.length - 1], value); return this; }, onClick(callback: () => void | Promise<void>) { menuActions.set(title, callback); return this; },
			};
			callback(item);
		}
		addSeparator() {}
		showAtMouseEvent() {}
	}
	const module = { exports: {} };
	const sandbox = vm.createContext({ module, exports: module.exports, Buffer, TextEncoder, TextDecoder, CompressionStream, Response, Blob, URL, setTimeout, clearTimeout, Date: class extends Date { constructor() { super("2026-10-19T12:34:56"); } }, require: (name: string) => {
		assert.equal(name, "obsidian");
		return { Platform: { isDesktop: false }, Plugin, MarkdownView, PluginSettingTab: class {}, Modal: class {}, Component: class {}, Menu, Notice, setIcon(element: { setAttribute?: (name: string, value: string) => void }, icon: string) { element.setAttribute?.("data-icon", icon); }, requestUrl: (request: { url: string; body: string; headers: Record<string, string> }) => requestHandler(request) };
	} });
	sandbox.window = sandbox;
	sandbox.createFragment = () => ({ textContent: "", append(...nodes: Array<string | { textContent: string }>) { this.textContent += nodes.map(node => typeof node === "string" ? node : node.textContent).join(""); } });
	sandbox.createSpan = (options?: { text?: string }) => ({ textContent: options?.text ?? "" });
	sandbox.createEl = (_tag: string, options: { cls?: string; attr?: Record<string, string> }) => {
		let click = (_event: MouseEvent) => {};
		const button = { className: options.cls ?? "", textContent: "", dataset: {} as Record<string, string>, attributes: { ...options.attr },
			setAttribute(name: string, value: string) { this.attributes[name] = value; },
			addEventListener(_type: string, handler: (event: MouseEvent) => void) { click = handler; },
			click() { click({ preventDefault() {}, stopPropagation() {} } as MouseEvent); },
		};
		buttons.push(button);
		return button;
	};
	vm.runInContext(modules.outputFiles[0].text, sandbox);
	sandbox.document = { body: { classList: { toggle() {} }, style: { setProperty() {} } } };
	const api = module.exports as {
		synonymContext: typeof import("../plugin/ai/synonyms").synonymContext;
		runSynonyms: typeof import("../plugin/ai/synonyms").runSynonyms;
		getCurrentNote: typeof import("../plugin/current-note").getCurrentNote;
		requireCurrentNote: typeof import("../plugin/current-note").requireCurrentNote;
		parseSynonyms: typeof import("../plugin/ai/synonyms").parseSynonyms;
		AnalysisNavigation: typeof import("../plugin/ui/analysis-navigation").AnalysisNavigation;
		navigationFocus: typeof import("../plugin/ui/analysis-navigation").navigationFocus;
		setNavigationFocus: typeof import("../plugin/ui/analysis-navigation").setNavigationFocus;
		registerSingleNote: typeof import("../plugin/ui/single-note").registerSingleNote;
		addLeftSidebarToggle: typeof import("../plugin/ui/left-sidebar-toggle").addLeftSidebarToggle;
		gzipData: Uint8Array;
		DEFAULT_SETTINGS: typeof import("../plugin/types").DEFAULT_SETTINGS;
		getBuiltinPrompt: typeof import("../plugin/types").getBuiltinPrompt;
		getPromptLibrary: typeof import("../plugin/types").getPromptLibrary;
		FORM_TYPES: typeof import("../plugin/types").FORM_TYPES;
		hasNegation: typeof import("../plugin/modes/formes").hasNegation;
		computeFormHighlights: typeof import("../plugin/modes/formes").computeFormHighlights;
		buildStatisticsReport: typeof import("../plugin/modes/statistics").buildStatisticsReport;
		rawStatisticNames: typeof import("../plugin/modes/statistics").rawStatisticNames;
		statisticsWords: typeof import("../plugin/modes/statistics").statisticsWords;
		EditorState: typeof EditorState;
		finitionAIExtension: (host: AIGroupHost) => unknown;
		undo: typeof import("@codemirror/commands").undo;
		redo: typeof import("@codemirror/commands").redo;
		cleanTypography: (text: string) => string;
		fixPunctuationSpacing: (text: string) => string;
		fixBlankLinesProtected: (text: string) => string;
		computeRepetitions: typeof import("../plugin/modes/repetition").computeRepetitions;
		computeStereotypeHighlights: typeof import("../plugin/modes/stereotype").computeStereotypeHighlights;
		linkRanges: (text: string) => Array<[number, number]>;
		protectLinks: (text: string, from?: number, to?: number) => { text: string; diff: (revised: string) => DiffGroup[] };
		engineScripts: string[];
		sentenceRanges: (text: string) => Array<[number, number]>;
		buildStructureReport: (text: string, getCategory: GetCategory) => string;
		structureCategoryWords: (text: string) => string[];
		structureGroupRanges: (text: string, from: number, to: number, category: GetCategory) => Array<[number, number]>;
		analyzeSentenceStructure: (text: string, from: number, to: number, category: GetCategory) => unknown;
		sentenceStructureSignatures: (texts: string[], getCategory: GetCategory) => string[];
		analyzeTicIA: (text: string, getCategory: GetCategory, lexicon?: Map<string, string>) => TicIAResult;
		tricolonRuns: (text: string, getCategory: GetCategory) => Array<{ from: number; to: number }>;
		tricolonMembership: (keys: Array<{ key: string; reduction: "none" }>) => Array<{ groupId: number; position: number } | null>;
		FinitionPlugin: new () => Plugin & {
			settings: FinitionSettings;
			aiGroups: DiffGroup[];
			grammalecteErrors: import("../plugin/modes/grammalecte").GrammalecteError[];
			aiSourcePath: string | null;
			correctionSource: "ai" | "punctuation" | null;
			getNoteAnalysis: (view: EditorView, update?: ViewUpdate) => import("../plugin/note-analysis").NoteAnalysis;
			changeAnalysisNote: (file: unknown) => Promise<void>;
			addWordToGrammalecteDictionary: (word: string, view?: EditorView) => Promise<void>;
			loadSettings: () => Promise<void>;
			refreshAllEditors: (clearNavigationFocus?: boolean) => void;
			setMode: (mode: FinitionSettings["mode"]) => Promise<void>;
			updateAnalysisHighlights: (view: EditorView, highlights: [], pending: boolean) => void;
			showModeMenu: (event: unknown) => void;
			runStructureReport: () => Promise<void>;
			runStatisticsReport: () => Promise<void>;
			runSynonymsLocal: () => Promise<void>;
			runFamily: () => Promise<void>;
			runWordDictionary: (kind: "definitions") => Promise<void>;
			runOrthoTypoIA: () => Promise<void>;
			runGrammalecte: () => Promise<void>;
			runPunctuationFix: () => Promise<void>;
			createDebugNote: (view: unknown, content: string, prefix: string) => Promise<{ path: string } | null>;
		};
	};
	await checkSingleNote(api.registerSingleNote);
	const firstNote = Object.assign(new MarkdownView(), { editor: {} });
	const recentNote = Object.assign(new MarkdownView(), { editor: {} });
	let focusedNote: typeof firstNote | null = firstNote;
	let recentView: unknown = recentNote;
	const noteApp = { workspace: { getActiveViewOfType: () => focusedNote, getMostRecentLeaf: () => ({ view: recentView }) } } as unknown as import("obsidian").App;
	assert.equal(api.getCurrentNote(noteApp), firstNote, "La note active doit rester prioritaire sur une autre note récente");
	focusedNote = null;
	assert.equal(api.getCurrentNote(noteApp), recentNote, "Le focus hors éditeur doit conserver la note affichée");
	recentView = { getViewType: () => "canvas" };
	const noticeCount = notices.length;
	assert.equal(api.getCurrentNote(noteApp), null, "Un volet non Markdown ne doit pas choisir une ancienne note");
	assert.equal(notices.length, noticeCount, "La lecture de la note courante ne doit pas produire de notification de fond");
	assert.equal(api.requireCurrentNote(noteApp), null);
	assert.equal(notices.length, noticeCount + 1);
	assert.match(notices.at(-1)!, /aucune note accessible/);
	const noNotePlugin = new api.FinitionPlugin();
	await noNotePlugin.loadSettings();
	noNotePlugin.settings.debugMode = true;
	Object.assign(noNotePlugin.app.workspace, { getActiveViewOfType: () => null, getMostRecentLeaf: () => null });
	const emptyCommands = [
		() => noNotePlugin.setMode("hinges"), () => noNotePlugin.runOrthoTypoIA(), () => noNotePlugin.runGrammalecte(), () => noNotePlugin.runPunctuationFix(),
		() => noNotePlugin.runStructureReport(), () => noNotePlugin.runStatisticsReport(), () => noNotePlugin.runSynonymsLocal(),
		() => noNotePlugin.runFamily(), () => noNotePlugin.runWordDictionary("definitions"), () => api.runSynonyms(noNotePlugin.app as unknown as import("obsidian").App, noNotePlugin.settings),
	];
	for (const command of emptyCommands) {
		const before = notices.length;
		await command();
		assert.equal(notices.length, before + 1, "Une commande sans note doit afficher une seule erreur");
		assert.match(notices.at(-1)!, /aucune note accessible/, "Les commandes doivent utiliser le même contrôle de note courante");
	}
	process.stdout.write("Note courante : priorité, focus hors éditeur, volet non Markdown et erreur commune aux commandes vérifiés\n");
	assert.deepEqual(Array.from(api.parseSynonyms("\u2060- \u2060 vif\n\u200b- \u00a0prompt\n- vif")), ["vif", "prompt"], "Synonymes IA conserve des invisibles ou perd une proposition");
	const synonymDocument = "---\ntitle: confidentiel\n---\n\nUn pas rapide #secret/privé.\n\nSuite.";
	const synonymFrom = synonymDocument.indexOf("rapide");
	const synonymContext = api.synonymContext(synonymDocument, synonymFrom, synonymFrom + 6);
	assert.ok(synonymContext.includes("**rapide**") && !synonymContext.includes("confidentiel") && !synonymContext.includes("secret"), "Synonymes IA ne doit envoyer ni YAML ni tags voisins");
	for (const from of [synonymDocument.indexOf("title"), synonymDocument.indexOf("secret")]) assert.throws(() => api.synonymContext(synonymDocument, from, from + 3), /YAML et des tags/);
	const annotationContext = "La 2<sup>e</sup> note.\n\nUn pas rapide.\n\nH<sub>2</sub>O.";
	const annotationFrom = annotationContext.indexOf("rapide");
	assert.equal(api.synonymContext(annotationContext, annotationFrom, annotationFrom + 6), "La 2e note.\n\nUn pas **rapide**.\n\nH2O.");
	for (const selected of ["<sup>", "e</sup>", "2</sub>"]) {
		const from = annotationContext.indexOf(selected);
		assert.throws(() => api.synonymContext(annotationContext, from, from + 1), /exposants et indices/);
	}
	const htmlContext = "Avant <b>texte</b>.\n\nUn <span title='privé > suite'>pas rapide</span>.\n\nAprès <!--secret-->suite.";
	const htmlFrom = htmlContext.indexOf("rapide");
	assert.equal(api.synonymContext(htmlContext, htmlFrom, htmlFrom + 6), "Avant texte.\n\nUn pas **rapide**.\n\nAprès suite.");
	for (const selected of ["title", "</span>", "secret"]) {
		const from = htmlContext.indexOf(selected);
		assert.throws(() => api.synonymContext(htmlContext, from, from + 3), /balises HTML/);
	}
	await checkDocumentNavigation(api.AnalysisNavigation, api.EditorState, api.DEFAULT_SETTINGS, api.navigationFocus, api.addLeftSidebarToggle);
	const focusedState = api.EditorState.create({ doc: "😀 texte", extensions: [api.navigationFocus] }).update({ effects: api.setNavigationFocus.of({ from: 3, to: 8 }) }).state;
	const navigationSpec = focusedState.field(api.navigationFocus).iter().value?.spec as { class?: string } | undefined;
	assert.equal(navigationSpec?.class, "finition-navigation-focused");
	assert.equal(focusedState.update({ effects: api.setNavigationFocus.of(null) }).state.field(api.navigationFocus).size, 0, "Reset doit effacer le repère de navigation");
	assert.equal(focusedState.update({ effects: api.setNavigationFocus.of({ from: 0, to: 100 }) }).state.field(api.navigationFocus).size, 0, "Une plage périmée ne doit pas créer de repère invalide");
	const refreshPlugin = new api.FinitionPlugin();
	let refreshedState = focusedState;
	const refreshView = Object.assign(new MarkdownView(), { editor: { cm: { dispatch(transaction: TransactionSpec) { refreshedState = refreshedState.update(transaction).state; } } } });
	Object.assign(refreshPlugin.app.workspace, { iterateAllLeaves: (visit: (leaf: { view: MarkdownView }) => void) => visit({ view: refreshView }) });
	refreshPlugin.refreshAllEditors(false);
	assert.equal(refreshedState.field(api.navigationFocus).size, 1, "Les résultats progressifs doivent conserver le repère existant");
	refreshPlugin.refreshAllEditors();
	assert.equal(refreshedState.field(api.navigationFocus).size, 1, "Le reset de la note active efface le repère d’un autre volet");
	Object.assign(refreshPlugin.app.workspace, { getActiveViewOfType: () => refreshView });
	refreshPlugin.refreshAllEditors();
	assert.equal(refreshedState.field(api.navigationFocus).size, 0, "Un reset ou changement de mode doit toujours effacer le repère");
	const modePlugin = new api.FinitionPlugin();
	await modePlugin.loadSettings();
	modePlugin.settings.mode = "hinges";
	modePlugin.aiGroups = [{ delFrom: 0, delTo: 1, delText: "a", insText: "b" }];
	modePlugin.grammalecteErrors = [{ nStart: 0, nEnd: 1, sRuleId: "test", sType: "orthographe", sMessage: "Faute", aSuggestions: [] }];
	const modeEditor = { state: api.EditorState.create({ doc: "texte" }) } as EditorView;
	const modeView = Object.assign(new MarkdownView(), { file: { path: "mode.md" }, editor: { cm: modeEditor } });
	Object.assign(modePlugin.app.workspace, { getActiveViewOfType: () => null, getMostRecentLeaf: () => ({ view: modeView }), iterateAllLeaves() {} });
	Object.defineProperty(modePlugin, "hasLexicon", { value: true });
	let finishLexicon = () => {};
	let lexiconLoads = 0;
	Object.assign(modePlugin, { loadLexiconData: () => new Promise<void>(resolve => { lexiconLoads++; finishLexicon = resolve; }), lexicon: new Map([["texte", "texte"]]) });
	const turn = () => new Promise<void>(resolve => setTimeout(resolve, 0));
	const waitFor = async (condition: () => boolean) => {
		for (let attempt = 0; attempt < 20; attempt++) { if (condition()) return; await turn(); }
		assert.fail("L’opération attendue n’a pas commencé");
	};
	const switching = modePlugin.setMode("repetition");
	await waitFor(() => lexiconLoads === 1);
	assert.equal(modePlugin.settings.mode, "none", "Le reset doit précéder le chargement du nouveau mode");
	assert.equal(modePlugin.aiGroups.length, 0, "Changer de surlignage laisse des suggestions IA");
	assert.equal(modePlugin.grammalecteErrors.length, 0, "Changer de surlignage laisse des corrections");
	const modeNotice = noticeInstances.at(-1)!;
	assert.ok(modeNotice.spinning && !modeNotice.hidden && modeNotice.message.includes("Répétitions"), "La roue doit être visible pendant le chargement");
	finishLexicon();
	await switching;
	assert.equal(modePlugin.settings.mode, "repetition");
	modePlugin.updateAnalysisHighlights(modeEditor, [], true);
	assert.equal(modeNotice.hidden, false, "Des résultats partiels ferment la roue");
	modePlugin.updateAnalysisHighlights({} as EditorView, [], false);
	assert.equal(modeNotice.hidden, false, "Un éditeur en arrière-plan ferme la roue");
	modePlugin.updateAnalysisHighlights(modeEditor, [], false);
	assert.equal(modeNotice.hidden, true, "La roue reste après la fin du traitement, même sans résultat");
	const noticesBeforeToggle = noticeInstances.length;
	await modePlugin.setMode("repetition");
	assert.equal(modePlugin.settings.mode, "none");
	assert.equal(noticeInstances.length, noticesBeforeToggle, "Désactiver un mode affiche inutilement une roue");
	const outdated = modePlugin.setMode("repetition");
	await waitFor(() => lexiconLoads === 2);
	const outdatedNotice = noticeInstances.at(-1)!;
	const outdatedStop = buttons.at(-1)!;
	await modePlugin.setMode("formes");
	outdatedStop.click();
	assert.equal(modePlugin.settings.mode, "formes", "Une ancienne croix arrête la nouvelle analyse");
	assert.equal(outdatedNotice.hidden, true, "Changer de fonction laisse l’ancienne roue ouverte");
	finishLexicon();
	await outdated;
	assert.equal(modePlugin.settings.mode, "formes", "Un ancien chargement réactive le mode abandonné");
	modePlugin.updateAnalysisHighlights(modeEditor, [], false);
	const stoppedMode = modePlugin.setMode("repetition");
	await waitFor(() => lexiconLoads === 3);
	const stopModeNotice = noticeInstances.at(-1)!;
	const stopMode = buttons.at(-1)!;
	assert.match(stopMode.className, /finition-loading-cancel/);
	assert.equal(stopMode.attributes["aria-label"], "Arrêter l’opération");
	stopMode.click();
	assert.equal(stopModeNotice.hidden, true, "La croix ne ferme pas la progression");
	finishLexicon();
	await stoppedMode;
	assert.equal(modePlugin.settings.mode, "none", "Un surlignage arrêté se réactive après le chargement");
	Object.assign(modePlugin, { loadLexiconData: async () => { throw new Error("Chargement impossible"); } });
	await assert.rejects(modePlugin.setMode("repetition"), /Chargement impossible/);
	assert.equal(modePlugin.settings.mode, "none");
	assert.equal(noticeInstances.at(-1)!.hidden, true, "Un échec laisse la roue ouverte");
	Object.defineProperty(modePlugin, "hasLinguisticResources", { value: true });
	const correctionPositions: number[] = [], correctionScrolls: number[] = [];
	Object.assign(modeView.editor, { getValue: () => "texte", getCursor: () => ({ ch: 4 }), posToOffset: (position: { ch: number }) => position.ch,
		offsetToPos: (ch: number) => ({ line: 0, ch }), setCursor: (position: { ch: number }) => correctionPositions.push(position.ch),
		scrollIntoView: (range: { from: { ch: number } }, center: boolean) => { assert.equal(center, true); correctionScrolls.push(range.from.ch); },
	});
	let finishCorrection = (_errors: typeof modePlugin.grammalecteErrors) => {};
	let publishCorrection = (_errors: typeof modePlugin.grammalecteErrors) => {};
	let correctionCalls = 0;
	Object.assign(modePlugin, { ensureSpellingEngine: async () => ({ parse: (_text: string, onPartial: typeof publishCorrection) => new Promise<typeof modePlugin.grammalecteErrors>(resolve => { correctionCalls++; finishCorrection = resolve; publishCorrection = onPartial; }) }) });
	modePlugin.settings.mode = "hinges";
	modePlugin.aiGroups = [{ delFrom: 0, delTo: 1, delText: "a", insText: "b" }];
	const correcting = modePlugin.runGrammalecte();
	assert.equal(modePlugin.settings.mode, "none", "Les corrections commencent sans reset du surlignage");
	assert.equal(modePlugin.aiGroups.length, 0);
	await waitFor(() => correctionCalls === 1);
	const correctionNotice = noticeInstances.at(-1)!;
	assert.ok(correctionNotice.spinning && !correctionNotice.hidden);
	await modePlugin.setMode("formes");
	const replacementNotice = noticeInstances.at(-1)!;
	assert.equal(correctionNotice.hidden, true, "Le changement de mode laisse la roue du correcteur ouverte");
	finishCorrection([{ nStart: 0, nEnd: 1, sRuleId: "test", sType: "orthographe", sMessage: "Faute", aSuggestions: [] }]);
	await correcting;
	assert.equal(modePlugin.grammalecteErrors.length, 0, "Un correcteur annulé réaffiche ses résultats");
	assert.equal(correctionPositions.length, 0, "Un correcteur annulé déplace le curseur");
	assert.equal(replacementNotice.hidden, false, "Le correcteur annulé ferme la roue du nouveau mode");
	modePlugin.updateAnalysisHighlights(modeEditor, [], false);
	const finalCorrection = modePlugin.runGrammalecte();
	await waitFor(() => correctionCalls === 2);
	const finalCorrectionNotice = noticeInstances.at(-1)!;
	publishCorrection([3, 0].map(nStart => ({ nStart, nEnd: nStart + 1, sRuleId: "test", sType: "orthographe", sMessage: "Faute", aSuggestions: [] })));
	assert.equal(finalCorrectionNotice.hidden, false, "La première suggestion ferme la progression avant la fin du correcteur");
	assert.deepEqual(correctionPositions, [0], "Les premiers résultats ne montrent pas la suggestion la plus tôt dans le texte");
	finishCorrection([{ nStart: 0, nEnd: 1, sRuleId: "test", sType: "orthographe", sMessage: "Faute", aSuggestions: [] }]);
	await finalCorrection;
	assert.equal(finalCorrectionNotice.hidden, true);
	assert.equal(modePlugin.grammalecteErrors.length, 1);
	assert.deepEqual(correctionPositions, [0, 0], "Le correcteur doit revenir à la première suggestion à la fin du traitement");
	assert.deepEqual(correctionScrolls, [0, 0], "Le correcteur doit montrer sa première suggestion à la fin du traitement");
	await modePlugin.runGrammalecte();
	assert.equal(modePlugin.grammalecteErrors.length, 0, "Le reclic sur Corrections ne désactive plus l’analyse");
	const stoppedCorrection = modePlugin.runGrammalecte();
	await waitFor(() => correctionCalls === 3);
	buttons.at(-1)!.click();
	finishCorrection([{ nStart: 0, nEnd: 1, sRuleId: "test", sType: "orthographe", sMessage: "Faute", aSuggestions: [] }]);
	await stoppedCorrection;
	assert.equal(modePlugin.grammalecteErrors.length, 0, "Un correcteur arrêté par la croix réaffiche ses résultats");
	const correctionFile = { path: "correction.md" }, backgroundFile = { path: "autre.md" };
	Object.assign(modeView, { file: correctionFile });
	Object.assign(modePlugin.app, { vault: { read: async (file: { path: string }) => { assert.equal(file, correctionFile); return "texte"; } } });
	await modePlugin.changeAnalysisNote(correctionFile);
	const backgroundCorrection = modePlugin.runGrammalecte();
	await waitFor(() => correctionCalls === 4);
	const backgroundNotice = noticeInstances.at(-1)!;
	const modeRecentLeaf = modePlugin.app.workspace.getMostRecentLeaf;
	Object.assign(modeView, { file: backgroundFile });
	modePlugin.app.workspace.getMostRecentLeaf = () => ({ view: Object.assign(new MarkdownView(), { file: backgroundFile, editor: {} }) });
	await modePlugin.changeAnalysisNote(backgroundFile);
	assert.equal(backgroundNotice.hidden, false);
	const previousPositions = correctionPositions.length;
	const backgroundErrors: typeof modePlugin.grammalecteErrors = [{ nStart: 0, nEnd: 1, sRuleId: "test", sType: "orthographe", sMessage: "Faute", aSuggestions: [] }];
	publishCorrection(backgroundErrors);
	assert.equal(modePlugin.grammalecteErrors.length, 0, "Les résultats progressifs contaminent la note active");
	finishCorrection(backgroundErrors);
	await backgroundCorrection;
	assert.equal(correctionPositions.length, previousPositions, "Un correcteur en arrière-plan déplace le curseur");
	Object.assign(modeView, { file: correctionFile });
	modePlugin.app.workspace.getMostRecentLeaf = modeRecentLeaf;
	await modePlugin.changeAnalysisNote(correctionFile);
	assert.equal(modePlugin.grammalecteErrors.length, 1, "La correction orthographique en arrière-plan est perdue");
	process.stdout.write("Changement de fonction : reset avant chargement, roue jusqu’au résultat final, reclic et concurrence vérifiés\n");
	assert.equal(api.gzipData[9], 255, "Le gzip embarqué dépend du système de compilation");
	assert.ok(modelPresets.length > 0 && modelPresets.every(model => model.value.trim() && model.label.trim()), "Les modèles IA doivent avoir un identifiant et un libellé");
	assert.equal(new Set(modelPresets.map(model => model.value)).size, modelPresets.length, "Identifiants de modèles IA dupliqués");
	assert.equal(api.DEFAULT_SETTINGS.aiModel, modelPresets[0].value, "Le modèle par défaut ne suit pas le JSON");
	assert.equal(api.DEFAULT_SETTINGS.copuleColorIndex, 14, "Copules doit utiliser la couleur 14 par défaut");
	checkForms(api);
	assert.equal(api.fixPunctuationSpacing("Attends... Encore…"), "Attends… Encore…", "Ponctuations doit unifier les points de suspension");
	const negativeCategories: Record<string, string> = { je: "pronom", veux: "verbe", partir: "verbe" };
	const negativeCategory = (word: string) => negativeCategories[word] ?? "";
	assert.equal(api.buildStructureReport("Je ne veux pas partir.", negativeCategory).trim().split("\n").at(-1), "SUJET NE PAS VERBE.");
	const ellipses = "Attends... Déjà… `x...` [lien...](https://example.org/a...)\n\n```js\nconst a = '...';\n```";
	const normalizedEllipses = ellipses.replace("Attends...", "Attends…");
	assert.equal(api.fixPunctuationSpacing(ellipses), normalizedEllipses);
	assert.equal(api.cleanTypography(ellipses), normalizedEllipses);
	assert.equal(api.fixPunctuationSpacing(normalizedEllipses), normalizedEllipses);
	assert.ok(!/\brequire\s*\(\s*["'](?:node:)?fs(?:\/promises)?["']\s*\)/u.test(api.engineScripts.join("\n")), "Grammalecte embarque un accès direct au système de fichiers");
	const revisionFile = readFileSync(new URL("../plugin/ai/prompt-revision.md", import.meta.url), "utf8");
	assert.equal(api.DEFAULT_SETTINGS.savedPrompts[1].prompt, revisionFile.split(/\r?\n/u).slice(1).join("\n").trim(), "Le prompt de révision embarqué ne correspond pas au fichier source");
	for (const factory of api.DEFAULT_SETTINGS.savedPrompts) {
		for (const name of [factory.name, ` ${factory.name.toLocaleUpperCase("fr")} `, factory.name.normalize("NFD"), factory.name.replace(/ /gu, "\u00a0  ")]) {
			assert.equal(api.getBuiltinPrompt(name)?.name, factory.name, "Un nom de prompt d’origine peut être réutilisé avec une autre casse ou des espaces");
		}
		assert.equal(api.getBuiltinPrompt(`${factory.name} personnel`), undefined, "Un nom personnel distinct est réservé par erreur");
		const previous = "Ancien prompt fourni avec le plugin.";
		for (const active of [
			{ name: factory.name, text: previous, expected: factory.prompt, expectedName: factory.name },
			{ name: factory.name.toLocaleUpperCase("fr"), text: previous, expected: factory.prompt, expectedName: factory.name },
			{ name: null, text: previous, expected: previous, expectedName: "Personnel" },
			{ name: null, text: "Brouillon personnel.", expected: "Brouillon personnel.", expectedName: null },
			{ name: factory.name, text: "Ancienne copie active.", expected: factory.prompt, expectedName: factory.name },
			{ name: "Personnel", text: previous, expected: previous, expectedName: "Personnel" },
		]) {
			const updated = new api.FinitionPlugin();
			const personal = { name: "Personnel", prompt: previous, model: "modele-personnel", builtin: false };
			updated.saved = { savedPrompts: [{ ...factory, prompt: previous, model: "modele-dedie", builtin: false }, personal], activePromptName: active.name, aiPrompt: active.text, aiModel: "modele-actif" };
			const originalLibrary = JSON.stringify(updated.saved.savedPrompts);
			await updated.loadSettings();
			const library = api.getPromptLibrary(updated.settings.savedPrompts);
			const refreshed = library.find(prompt => prompt.name === factory.name)!;
			assert.equal(refreshed.prompt, factory.prompt, "Une ancienne copie empêche la mise à jour d’un prompt d’origine");
			assert.equal(refreshed.builtin, true);
			assert.equal(refreshed.model, "modele-dedie", "Actualiser un prompt d’origine perd son modèle dédié");
			assert.equal(library.filter(prompt => api.getBuiltinPrompt(prompt.name)?.name === factory.name).length, 1, "Un nom système existe en double dans la bibliothèque");
			assert.equal(JSON.stringify(updated.settings.savedPrompts), originalLibrary, "Le chargement renomme ou écrase la bibliothèque locale");
			assert.equal(updated.settings.aiModel, "modele-actif");
			assert.equal(updated.settings.aiPrompt, active.expected, "Le prompt actif reste obsolète ou un brouillon personnel est écrasé");
			assert.equal(updated.settings.activePromptName, active.expectedName);
			assert.equal(JSON.stringify(updated.settings.savedPrompts.find(prompt => prompt.name === personal.name)), JSON.stringify(personal), "Un prompt personnel est modifié par la mise à jour des originaux");
			assert.equal(JSON.stringify(updated.saved.savedPrompts), originalLibrary, "Le chargement modifie les prompts locaux enregistrés");
			const snapshot = JSON.stringify(updated.settings.savedPrompts);
			await updated.loadSettings();
			assert.equal(JSON.stringify(updated.settings.savedPrompts), snapshot, "Un rechargement duplique ou altère les prompts");
		}
		const overwritten = new api.FinitionPlugin();
		const occupied = { name: `${factory.name} (copie)`, prompt: "Une copie personnelle déjà présente.", model: "", builtin: false };
		overwritten.saved = { savedPrompts: [{ ...factory, prompt: previous }, occupied], aiPrompt: previous, activePromptName: factory.name };
		await overwritten.loadSettings();
		assert.equal(overwritten.settings.savedPrompts.find(prompt => prompt.name === occupied.name)?.prompt, occupied.prompt, "Le chargement écrase une copie personnelle existante");
		assert.equal(overwritten.settings.savedPrompts.find(prompt => prompt.name === factory.name)?.prompt, previous, "Un prompt local portant un nom système est écrasé");
		assert.equal(overwritten.settings.savedPrompts.length, 2, "Le chargement crée des copies de migration");
		assert.equal(overwritten.settings.aiPrompt, factory.prompt, "Un prompt local portant un nom système prend la priorité sur le fichier livré");
	}
	assert.equal(JSON.stringify(api.getPromptLibrary([])), JSON.stringify(api.DEFAULT_SETTINGS.savedPrompts), "Les prompts système dépendent de la présence de copies locales");
	const plugin = new api.FinitionPlugin();
	plugin.saved = { mode: "tic-ia" };
	await plugin.loadSettings();
	assert.equal(plugin.settings.mode, "ternary");
	assert.equal(plugin.saved.mode, "ternary");
	assert.equal(plugin.settings.debugMode, false);
	assert.equal(plugin.settings.apostrophesAutoApply, true, "Les apostrophes doivent être validées automatiquement par défaut");
	plugin.settings.apostrophesAutoApply = false;
	await plugin.saveData(plugin.settings);
	await plugin.loadSettings();
	assert.equal(plugin.settings.apostrophesAutoApply, false, "Le choix de désactiver la validation des apostrophes est perdu au rechargement");
	assert.equal(plugin.settings.codexModel, "", "Sans choix explicite, le modèle configuré dans Codex doit être conservé");
	assert.equal(plugin.settings.codexPath, "", "Sans chemin explicite, Codex doit être détecté automatiquement");
	assert.equal(plugin.settings.codexEffort, "low", "Une nouvelle installation doit privilégier un effort faible pour la correction");
	assert.equal(plugin.settings.singleNoteOpen, false, "Une seule note ouverte doit être désactivé par défaut");
	assert.equal(plugin.settings.showLeftSidebarToggle, true, "Le bouton de barre latérale doit être proposé par défaut");
	plugin.settings.showLeftSidebarToggle = false;
	plugin.settings.singleNoteOpen = true;
	plugin.settings.codexModel = " codex-choisi ";
	plugin.settings.codexPath = " /opt/codex ";
	plugin.settings.codexEffort = " medium ";
	plugin.settings.claudeCodeEffort = "--invalide";
	await plugin.saveData(plugin.settings);
	await plugin.loadSettings();
	assert.equal(plugin.settings.singleNoteOpen, true, "Une seule note ouverte doit être conservé au rechargement");
	assert.equal(plugin.settings.codexModel, "codex-choisi", "Le modèle Codex choisi doit être conservé et normalisé au rechargement");
	assert.equal(plugin.settings.codexPath, "/opt/codex", "Le chemin Codex doit être conservé et normalisé au rechargement");
	assert.equal(plugin.settings.codexEffort, "medium", "L’effort Codex doit être conservé et normalisé au rechargement");
	assert.equal(plugin.settings.claudeCodeEffort, "low", "Un effort Claude Code invalide doit revenir au réglage par défaut");
	assert.equal(plugin.settings.showLeftSidebarToggle, false, "Le choix de masquer le bouton doit être conservé");
	assert.equal(plugin.settings.copuleColorIndex, 14, "Une nouvelle installation n’attribue pas la couleur 14 aux copules");
	const colorPlugin = new api.FinitionPlugin();
	colorPlugin.saved = { hedgingColorIndex: 3, stereotypeColorIndex: 6, hingeColorIndex: 12, grammalecteColorIndex: 15 };
	await colorPlugin.loadSettings();
	const colors = api.FORM_TYPES.map(type => colorPlugin.settings[type.key]);
	assert.equal(new Set(colors).size, 4);
	assert.ok(colors.every(color => ![3, 6, 12, 15].includes(color) && color >= 0));
	await colorPlugin.loadSettings();
	assert.deepEqual(api.FORM_TYPES.map(type => colorPlugin.settings[type.key]), colors, "Les couleurs de Formes changent au rechargement");
	plugin.showModeMenu({});
	assert.ok(!menuTitles.some((title) => title.startsWith("Tic IA")));
	assert.ok(menuTitles.includes("Tricolons") && !menuTitles.includes("Structure"));
	assert.equal(menuDisabled.get("Tricolons"), false);
	assert.ok(menuTitles.includes("Synonymes IA"));
	assert.deepEqual(menuTitles.filter(title => !menuParents.get(title)), ["Surlignages", "Dictionnaires", "Ponctuations", "Grammalecte", "Neuronal", "Corrections IA", "Reset"]);
	assert.ok(!menuTitles.includes("Statistiques"));
	assert.deepEqual(menuTitles.filter(title => menuParents.get(title) === "Surlignages"), ["Répétitions", "Atténuations", "Stéréotypes", "Monotonies", "Tricolons", "Cadences", "Charnières", "Formes", "Copules"]);
	assert.equal(menuDisabled.get("Copules"), false, "Copules doit demander le lexique");
	assert.deepEqual(menuTitles.filter(title => menuParents.get(title) === "Dictionnaires"), ["Synonymes", "Synonymes IA", "Flexions", "Définitions", "Antonymes", "Phonétique", "Rimes", "Conjugaisons", "Étymologie", "Citations"]);
	assert.equal(menuDisabled.get("Flexions"), false, "Flexions doit demander le lexique actif");
	const openedSettings: string[] = [];
	const revealedSections: string[] = [];
	Object.assign(plugin.app, { setting: { open() { openedSettings.push("open"); }, openTabById(id: string) { openedSettings.push(id); } } });
	Object.assign(plugin, { settingsTab: { revealSection: (section: string) => revealedSections.push(section) } });
	for (const title of ["Répétitions", "Tricolons", "Copules", "Flexions", "Synonymes", "Définitions", "Citations", "Grammalecte", "Neuronal"]) {
		await menuActions.get(title)!();
		assert.deepEqual(openedSettings.splice(0), ["open", "finition"], `Le menu ${title} n’ouvre pas les réglages de téléchargement`);
		assert.equal(revealedSections.pop(), ["Synonymes", "Définitions", "Citations"].includes(title) ? title : "Corrections", `Le menu ${title} n’ouvre pas la bonne section`);
		assert.match(notices.at(-1) ?? "", /Charger/, "Le menu indisponible ne demande pas le chargement des ressources");
	}
	plugin.settings.debugMode = true;
	await plugin.saveData(plugin.settings);
	await plugin.loadSettings();
	menuTitles.length = 0;
	plugin.showModeMenu({});
	assert.ok(menuTitles.includes("Structure"));
	assert.ok(menuTitles.includes("Paramètres"), "Paramètres doit rester visible dans le menu debug");
	assert.equal(menuTitles[menuTitles.indexOf("Structure") + 1], "Statistiques");
	assert.equal(menuDisabled.get("Statistiques"), false);
	assert.equal(menuDisabled.get("Structure"), false);
	plugin.settings.debugMode = false;
	menuTitles.length = 0;
	plugin.showModeMenu({});
	assert.ok(!menuTitles.includes("Structure"));
	assert.ok(!menuTitles.includes("Paramètres"), "Paramètres ne doit pas encombrer le menu hors debug");
	assert.ok(!menuTitles.includes("Statistiques"));
	Object.assign(plugin.app.workspace, { getActiveViewOfType: () => Object.assign(new MarkdownView(), { editor: { getValue: () => "Une phrase." } }) });
	await plugin.runStructureReport();
	assert.deepEqual(openedSettings.splice(0), ["open", "finition"]);
	assert.equal(revealedSections.pop(), "Corrections", "Structure sans moteur doit ouvrir les réglages de téléchargement");
	Object.defineProperty(plugin, "hasLinguisticResources", { value: true });
	Object.defineProperty(plugin, "hasAnalysisResources", { value: true });
	menuTitles.length = 0;
	plugin.showModeMenu({});
	assert.equal(menuDisabled.get("Tricolons"), false);
	assert.ok(!menuTitles.includes("Structure"));
	plugin.settings.debugMode = true;
	menuTitles.length = 0;
	plugin.showModeMenu({});
	assert.ok(menuTitles.includes("Structure"));
	assert.equal(menuDisabled.get("Structure"), false);
	process.stdout.write("Menu : Paramètres et Structure réservés au debug ; ressources dirigées vers leur section\n");
	const apply = (text: string, groups: DiffGroup[]) => [...groups].reverse().reduce((result, group) => result.slice(0, group.delFrom) + (group.insText ?? "") + result.slice(group.delTo), text);
	const sequence = "Suite à un collègue, je réponds.";
	const sequenceGroups = api.protectLinks(sequence).diff("A la suite d'un collègue, je réponds.");
	assert.equal(sequenceGroups.length, 1, "Un remplacement de plusieurs mots est morcelé");
	assert.equal(sequenceGroups[0].delText, "Suite à ");
	assert.equal(sequenceGroups[0].insText, "A la suite d’");
	assert.equal(apply(sequence, sequenceGroups), "A la suite d’un collègue, je réponds.");
	for (const action of ["accept", "reject", "red"]) for (const [source, revised, accepted] of [
		[sequence, "À la suite d'un collègue, je réponds.", "À la suite d’un collègue, je réponds."],
		["Il dit bonjour.", "Il dit : bonjour.", "Il dit\u00a0: bonjour."],
		["Il dit bonjour. Une fote.", "Il dit : bonjour. Une faute.", "Il dit\u00a0: bonjour. Une faute."],
		["Un inutile texte.", "Un texte.", "Un texte."],
		["Une fote ici. ".repeat(10).trim(), "Une faute ici. ".repeat(10).trim(), "Une faute ici. ".repeat(10).trim()],
	] as const) {
		const host = { aiSourcePath: "source.md", aiGroups: api.protectLinks(source).diff(revised).map((group, id) => ({ ...group, id })), aiGroupsVersion: 0 };
		if (source.startsWith("Une fote ici.")) assert.equal(host.aiGroups.length, 10, "Le scénario doit contenir dix décisions indépendantes");
		const listeners = new Map<string, (event: MouseEvent) => void>();
		const extension = api.finitionAIExtension(host);
		let state = api.EditorState.create({ doc: source, extensions: [extension as import("@codemirror/state").Extension] }), filePath = "source.md";
		const factory = extension as { create: (view: EditorView) => { decorations: DecorationSet; update: (update: ViewUpdate) => void; destroy: () => void } };
		const dispatch = (transaction: import("@codemirror/state").Transaction) => {
			state = transaction.state;
			instance.update({ view, state, startState: transaction.startState, docChanged: transaction.docChanged, changes: transaction.changes, transactions: [transaction], viewportChanged: false, viewportMoved: false, heightChanged: false, geometryChanged: transaction.docChanged, focusChanged: false, selectionSet: !!transaction.selection });
		};
		const view = { get state() { return { doc: state.doc, field: () => ({ file: { path: filePath } }) }; },
			dom: { addEventListener: (name: string, handler: (event: MouseEvent) => void) => listeners.set(name, handler), removeEventListener: (name: string) => listeners.delete(name) },
			focus() {},
			dispatch(spec: TransactionSpec) { dispatch(state.update(spec)); },
		} as unknown as EditorView;
		const instance = factory.create(view);
		const before = JSON.stringify(host.aiGroups);
		filePath = "debug.md";
		view.dispatch({ changes: { from: 0, to: state.doc.length, insert: "Debug." } });
		assert.equal(instance.decorations.size, 0, "La note de debug reçoit les décorations de la note source");
		assert.equal(JSON.stringify(host.aiGroups), before, "Ouvrir une autre note déplace les suggestions source");
		filePath = "source.md";
		view.dispatch({ changes: { from: 0, to: state.doc.length, insert: source } });
		assert.equal(JSON.stringify(host.aiGroups), before, "Revenir à la note source déplace les suggestions");
		let removed = "", inserted = "";
		const redMarkers = new Map<number, { dataset: { toolboxCorrectionGroup: string; toolboxCorrectionAction: string } }>();
		const greenMarkers = new Map<number, { dataset: Record<string, string> }>();
		const buttonsBefore = buttons.length;
		sandbox.createSpan = (options?: { text?: string }) => ({ dataset: {}, setAttribute() {}, textContent: options?.text ?? "" });
		instance.decorations.between(0, source.length, (from, to, decoration) => {
			const spec = decoration.spec as { class?: string; attributes?: Record<string, string>; widget?: { toDOM: () => { textContent: string; dataset: Record<string, string> } } };
			if (spec.class === "toolbox-correction-del") {
				removed += source.slice(from, to);
				const id = spec.attributes!["data-toolbox-correction-group"];
				redMarkers.set(Number(id), { dataset: { toolboxCorrectionGroup: id, toolboxCorrectionAction: spec.attributes!["data-toolbox-correction-action"] } });
			}
			if (spec.widget) {
				const element = spec.widget.toDOM();
				inserted += element.textContent;
				if (element.dataset.toolboxCorrectionAction === "accept") greenMarkers.set(Number(element.dataset.toolboxCorrectionGroup), element);
			}
		});
		const expectedVisible = host.aiGroups.map(group => {
			if (source === sequence) return { delText: source, insText: accepted };
			if (source.endsWith("Une fote.") && group.delText === "fote") return { delText: "Une fote.", insText: "Une faute." };
			return group;
		});
		assert.equal(removed, expectedVisible.map(group => group.delText).join(""), "La séquence n’est pas barrée en entier");
		assert.equal(inserted, expectedVisible.map(group => group.insText ?? "").join(""), "Le widget altère le remplacement ou son insécable");
		const controls = buttons.slice(buttonsBefore).filter(button => button.dataset.toolboxCorrectionGroup !== undefined);
		const rejects = controls.filter(button => button.className.includes("toolbox-correction-reject"));
		assert.equal(rejects.length, host.aiGroups.length, "Chaque correction doit proposer une poubelle pour la refuser");
		assert.equal(controls.length, rejects.length, "Une coche de validation reste affichée");
		for (const group of host.aiGroups) {
			const refuse = rejects.find(button => button.dataset.toolboxCorrectionGroup === String(group.id));
			assert.ok(refuse);
			assert.equal(refuse.attributes["data-icon"], "trash-2", "La poubelle doit refuser la correction");
		}
		for (const group of [...host.aiGroups]) {
			const marker = action === "reject" ? rejects.find(button => button.dataset.toolboxCorrectionGroup === String(group.id)) : action === "red" ? redMarkers.get(group.id) ?? greenMarkers.get(group.id) : greenMarkers.get(group.id) ?? redMarkers.get(group.id);
			assert.ok(marker, `Contrôle ${action} absent`);
			listeners.get("click")!({ target: { closest: () => marker }, preventDefault() {} } as unknown as MouseEvent);
		}
		assert.equal(state.doc.toString(), action === "reject" ? source : accepted, "Le clic applique une mauvaise correction ou modifie le texte après refus");
		assert.equal(host.aiGroups.length, 0);
		const appliedText = state.doc.toString(), operations = rejects.length;
		for (let operation = 0; operation < operations; operation++) assert.ok(api.undo({ state, dispatch }), "Annuler ne retrouve pas une décision IA");
		assert.equal(state.doc.toString(), source, "Annuler ne restaure pas le texte original");
		assert.equal(JSON.stringify(host.aiGroups), before, "Annuler ne restaure pas les suggestions et leurs positions");
		for (let operation = 0; operation < operations; operation++) assert.ok(api.redo({ state, dispatch }), "Rétablir ne retrouve pas une décision IA");
		assert.equal(state.doc.toString(), appliedText);
		assert.equal(host.aiGroups.length, 0, "Rétablir conserve une correction déjà traitée");
		instance.destroy();
	}
	process.stdout.write("Suggestions IA : séquences, insécable au clic, isolation et Annuler/Rétablir de dix décisions vérifiés\n");
	for (const [source, revised, expected] of [
		["Il dit bonjour.", "Il dit : bonjour.", "Il dit\u00a0: bonjour."],
		["À propos de.", "À propos ?", "À propos\u00a0?"],
		["C'est bon?", "C'est bon?", "C’est bon\u00a0?"],
		["Il répond : oui!", "Il répond : oui !", "Il répond\u00a0: oui\u00a0!"],
		["«mot »; vraiment?", "«mot »; vraiment?", "«\u00a0mot\u00a0»\u00a0; vraiment\u00a0?"],
		["Et alors\u202f?", "Et alors\u202f?", "Et alors\u202f?"],
		["– Salut!", "– Salut!", "—\u00a0Salut\u00a0!"],
		["Il vient – peut-être – demain.", "Il vient – peut-être – demain.", "Il vient –\u00a0peut-être\u00a0– demain."],
		["Premier.\n\n\nDernier.", "Premier.\n\n\nDernier.", "Premier.\n\nDernier."],
		["- Un\n\n- Deux", "- Un\n\n- Deux", "- Un\n- Deux"],
		["Voir [l’auteur](https://example.org/a?b=c) à propos de.", "Voir l’auteur à propos ?", "Voir [l’auteur](https://example.org/a?b=c) à propos\u00a0?"],
	] as const) {
		assert.equal(apply(source, api.protectLinks(source).diff(revised)), expected, "Une suggestion IA perd la typographie française");
		assert.equal(api.cleanTypography(revised), api.fixBlankLinesProtected(api.fixPunctuationSpacing(revised)), "Le retour IA ne suit pas les règles de Ponctuations");
	}
	for (const [source, revised] of [
		["Le modèle pèse 40\u00a0Mo.", "Le modèle pèse 40 Mo."],
		["Il avance –\u00a0à son rythme.", "Il avance – à son rythme."],
		["Saison\u00a01, épisode\u202f2, Jean\u00a0Dupont.", "Saison 1, épisode 2, Jean Dupont."],
	] as const) assert.equal(api.protectLinks(source).diff(revised).length, 0, "L’IA propose de retirer une insécable correcte");
	for (const [source, revised, expected] of [
		["😀 saison\u00a01 : une fote.", "😀 saison 1 : une faute.", "😀 saison\u00a01\u00a0: une faute."],
		["Saison\u00a01, puis saison\u202f1.", "Nouvelle saison 1, puis saison 1.", "Nouvelle saison\u00a01, puis saison\u202f1."],
		["Premier\u00a0mot. Deuxième\u202fmot.", "Deuxième mot.", "Deuxième\u202fmot."],
	] as const) assert.equal(apply(source, api.protectLinks(source).diff(revised)), expected, "Une correction voisine perd une insécable choisie par l’auteur");
	const authorSpaces = "Saison\u00a01, épisode\u202f2, Jean\u00a0Dupont\u202f?";
	assert.equal(api.fixBlankLinesProtected(api.fixPunctuationSpacing(authorSpaces)), authorSpaces, "Ponctuations modifie les insécables de l’auteur");
	for (const [source, expected] of [
		["40 Mo, 2 Ko, 3 Go, 1 To.", "40\u00a0Mo, 2\u00a0Ko, 3\u00a0Go, 1\u00a0To."],
		["40Mo, 3,5kg, 20 km/h, 10 m², 5 kWh, 2 µg, 25 °C.", "40\u00a0Mo, 3,5\u00a0kg, 20\u00a0km/h, 10\u00a0m², 5\u00a0kWh, 2\u00a0µg, 25\u00a0°C."],
		["Il avance – à son rythme.", "Il avance –\u00a0à son rythme."],
		["Il avance –à son rythme – puis s’arrête.", "Il avance –\u00a0à son rythme\u00a0– puis s’arrête."],
		["Il avance — doucement — puis repart.", "Il avance –\u00a0doucement\u00a0– puis repart."],
		["Il avance—doucement—puis repart.", "Il avance –\u00a0doucement\u00a0– puis repart."],
		["Il avance – doucement. Il recule – lentement – puis repart.", "Il avance –\u00a0doucement. Il recule –\u00a0lentement\u00a0– puis repart."],
		["Il avance — doucement —. Il recule – lentement – .", "Il avance –\u00a0doucement. Il recule –\u00a0lentement."],
		["– Il avance — doucement — puis repart.\n— Il recule – lentement.", "—\u00a0Il avance –\u00a0doucement\u00a0– puis repart.\n—\u00a0Il recule –\u00a0lentement."],
		["Il avance – doucement\n— Il recule – lentement – puis repart.", "Il avance –\u00a0doucement\n—\u00a0Il recule –\u00a0lentement\u00a0– puis repart."],
		["Il avance – à 3.5 km – puis repart, de 2019—2025.", "Il avance –\u00a0à 3.5\u00a0km\u00a0– puis repart, de 2019–2025."],
		["Il avance – doucement –, puis repart.", "Il avance –\u00a0doucement\u00a0–, puis repart."],
		["- Une liste avec — une incise — dedans.\n`a—b` [a — b](https://example.org)\n```\na — b\n```", "- Une liste avec –\u00a0une incise\u00a0– dedans.\n`a—b` [a — b](https://example.org)\n```\na — b\n```"],
		["Il avance – doucement.\r\n\r\nIl recule – lentement.", "Il avance –\u00a0doucement.\r\n\r\nIl recule –\u00a0lentement."],
		["2019–2025, 10 – 20 km, 2 modèles, 3 minutes.", "2019–2025, 10 – 20\u00a0km, 2 modèles, 3\u00a0minutes."],
		["« Il dit : « bonjour » puis « au revoir ». »", "«\u00a0Il dit\u00a0: “bonjour” puis “au revoir”.\u00a0»"],
		["😀 ««mot»» puis «autre».", "😀 «\u00a0“mot”\u00a0» puis «\u00a0autre\u00a0»."],
		["« Une « citation « imbriquée »\ncontinue » ici. »", "«\u00a0Une “citation “imbriquée”\ncontinue” ici.\u00a0»"],
		["« Déjà “correct”. »\n« Une « ouverture", "«\u00a0Déjà “correct”.\u00a0»\n«\u00a0Une «\u00a0ouverture"],
		["« `«code»` [«lien»](https://example.org) «\u202ftexte\u00a0» »\n```\n« «code» »\n```", "«\u00a0`«code»` [«lien»](https://example.org) “texte”\u00a0»\n```\n« «code» »\n```"],
		["`40 Mo` [40 Mo](https://example.org/40Mo) ![10 kg](image.png)", "`40 Mo` [40 Mo](https://example.org/40Mo) ![10 kg](image.png)"],
	] as const) {
		assert.equal(api.fixPunctuationSpacing(source), expected, "Ponctuations altère les unités, tirets, guillemets ou zones protégées");
		assert.equal(api.cleanTypography(source), expected, "La normalisation IA diffère de Ponctuations");
		assert.equal(api.fixPunctuationSpacing(expected), expected, "La normalisation typographique n’est pas idempotente");
	}
	process.stdout.write("Typographie IA : insécables, apostrophes, guillemets, tirets, paragraphes et liens vérifiés\n");
	execFileSync(process.execPath, ["plugin/esbuild.config.mjs", "production"], { stdio: "inherit" });
	const productionModule = { exports: {} as { default: typeof api.FinitionPlugin } };
	const localRequire = createRequire(import.meta.url);
	vm.runInNewContext(readFileSync("main.js", "utf8"), { ...sandbox, module: productionModule, exports: productionModule.exports,
		require: (name: string): unknown => name === "obsidian" ? (sandbox.require as (name: string) => unknown)(name) : localRequire(name),
	});
	const punctuationPlugin = new productionModule.exports.default();
	await punctuationPlugin.loadSettings();
	assert.equal(punctuationPlugin.settings.punctuationAutoApply, false, "La ponctuation doit proposer ses corrections par défaut");
	assert.equal(punctuationPlugin.settings.apostrophesAutoApply, true, "Le plugin compilé ne valide pas les apostrophes par défaut");
	punctuationPlugin.settings.punctuationAutoApply = true;
	let punctuationNote = "– Bonjour! Oui? Il dit: «bonjour»; 40 Mo. Il avance — doucement —. Il recule — lentement — puis repart.";
	const expectedPunctuationNote = "—\u00a0Bonjour\u00a0! Oui\u00a0? Il dit\u00a0: «\u00a0bonjour\u00a0»\u00a0; 40\u00a0Mo. Il avance –\u00a0doucement. Il recule –\u00a0lentement\u00a0– puis repart.";
	const punctuationCursor = { line: 0, ch: 5 };
	let punctuationSelections = [{ anchor: punctuationCursor, head: punctuationCursor }];
	let punctuationScroll = { top: 480, left: 12 };
	const punctuationRevealed: number[] = [], punctuationScrolled: number[] = [];
	const punctuationView = Object.assign(new MarkdownView(), { file: { path: "ponctuation.md" }, editor: {
		getValue: () => punctuationNote, setValue: (value: string) => { punctuationNote = value; punctuationSelections = []; punctuationScroll = { top: 0, left: 0 }; },
		somethingSelected: () => punctuationSelections[0].anchor.ch !== punctuationSelections[0].head.ch, posToOffset: (position: { ch: number }) => position.ch,
		getCursor: (side: "from" | "to" | "head" = "head") => {
			const { anchor, head } = punctuationSelections[0];
			return side === "head" ? head : (side === "from") === (anchor.ch < head.ch) ? anchor : head;
		},
		offsetToPos: (ch: number) => ({ line: 0, ch }), setCursor: (position: { ch: number }) => punctuationRevealed.push(position.ch),
		scrollIntoView: (range: { from: { ch: number } }, center: boolean) => { assert.equal(center, true); punctuationScrolled.push(range.from.ch); },
		listSelections: () => punctuationSelections, setSelections: (value: typeof punctuationSelections) => { punctuationSelections = value; },
		getScrollInfo: () => punctuationScroll, scrollTo: (left: number, top: number) => { punctuationScroll = { left, top }; },
	} });
	Object.assign(punctuationPlugin.app.workspace, { getActiveViewOfType: () => null, getMostRecentLeaf: () => ({ view: punctuationView }), iterateAllLeaves() {} });
	punctuationPlugin.showModeMenu({});
	const punctuationAction = menuActions.get("Ponctuations");
	assert.ok(punctuationAction, "La commande Ponctuations est absente du menu compilé");
	await punctuationAction();
	assert.equal(punctuationNote, expectedPunctuationNote, "Le menu du plugin compilé n’insère pas les vrais caractères U+00A0");
	assert.equal(notices.at(-1), "Ponctuation : corrections appliquées.");
	assert.deepEqual(punctuationSelections, [{ anchor: punctuationCursor, head: punctuationCursor }], "Ponctuations perd le curseur");
	assert.deepEqual(punctuationScroll, { top: 480, left: 12 }, "Ponctuations perd le défilement");
	assert.equal(punctuationRevealed.length, 0, "La ponctuation automatique cherche une suggestion à valider");
	await punctuationAction();
	assert.equal(punctuationNote, expectedPunctuationNote);
	assert.equal(notices.at(-1), "Ponctuation : rien à corriger.");
	punctuationPlugin.settings.punctuationAutoApply = false;
	punctuationNote = "Saison\u00a01. Attends... 27 ans!\n\n\nSuite.";
	const originalPunctuation = punctuationNote;
	await punctuationAction();
	assert.equal(punctuationNote, originalPunctuation, "La ponctuation non automatique modifie la note avant validation");
	assert.equal(apply(punctuationNote, punctuationPlugin.aiGroups), "Saison\u00a01. Attends… 27\u00a0ans\u00a0!\n\nSuite.", "Les propositions de ponctuation ne reconstituent pas la correction complète");
	assert.deepEqual(punctuationRevealed, [originalPunctuation.indexOf("...")], "Ponctuations ne sélectionne pas sa première suggestion");
	assert.deepEqual(punctuationScrolled, punctuationRevealed, "La première suggestion de ponctuation n’est pas visible");
	assert.equal(punctuationPlugin.aiSourcePath, punctuationView.file.path);
	assert.equal(punctuationPlugin.correctionSource, "punctuation");
	punctuationPlugin.showModeMenu({});
	assert.equal(menuChecked.get("Ponctuations"), true, "La ponctuation à valider n’est pas cochée");
	assert.equal(menuChecked.get("Corrections IA"), false, "Les propositions de ponctuation cochent le correcteur IA");
	await punctuationAction();
	assert.equal(punctuationPlugin.aiGroups.length, 0, "Un second clic ne retire pas les propositions de ponctuation");
	assert.equal(punctuationNote, originalPunctuation, "Retirer les propositions applique la ponctuation");
	punctuationNote = "Avant! Ici!";
	const selectPunctuation = (anchor: number, head: number) => { punctuationSelections = [{ anchor: { line: 0, ch: anchor }, head: { line: 0, ch: head } }]; };
	selectPunctuation(punctuationNote.length, punctuationNote.indexOf("Ici"));
	await punctuationAction();
	assert.equal(punctuationRevealed.at(-1), punctuationNote.lastIndexOf("!"), "Ponctuation doit atteindre la première correction dans la sélection");
	assert.equal(apply(punctuationNote, punctuationPlugin.aiGroups), "Avant! Ici\u00a0!", "Ponctuations propose des corrections hors de la sélection");
	await punctuationAction();
	Object.assign(punctuationPlugin.settings, { apostrophesAutoApply: true, punctuationAutoApply: true });
	for (const [note, target, expected] of [
		["L'un! L'autre? L'un!", "L'autre?", "L'un! L’autre\u00a0? L'un!"],
		["Il avance — doucement — et part!", "— doucement —", "Il avance –\u00a0doucement\u00a0– et part!"],
		["```\nl'un!\n```\nL'un!", "l'un!", "```\nl'un!\n```\nL'un!"],
	]) for (const backwards of [false, true]) {
		punctuationNote = note;
		const from = note.indexOf(target), to = from + target.length;
		selectPunctuation(backwards ? to : from, backwards ? from : to);
		await punctuationAction();
		assert.equal(punctuationNote, expected, "Ponctuations dépasse la sélection ou perd son contexte");
		const end = to + expected.length - note.length;
		assert.deepEqual(JSON.parse(JSON.stringify(punctuationSelections)), [{ anchor: { line: 0, ch: backwards ? end : from }, head: { line: 0, ch: backwards ? from : end } }], "Ponctuations perd la sélection ou son sens");
	}
	selectPunctuation(0, 0);
	for (const debugMode of [false, true]) for (const apostrophes of [false, true]) for (const punctuation of [false, true]) {
		punctuationPlugin.aiGroups = [];
		Object.assign(punctuationPlugin.settings, { debugMode, apostrophesAutoApply: apostrophes, punctuationAutoApply: punctuation });
		punctuationNote = "C'est la saison 1!\n";
		const source = punctuationNote;
		await punctuationAction();
		const applied = `${apostrophes ? "C’est" : "C'est"} la saison 1${punctuation ? "\u00a0" : ""}!\n`;
		assert.equal(punctuationNote, applied, "Les deux validations automatiques ne sont pas indépendantes du debug et l’une de l’autre");
		assert.equal(apply(punctuationNote, punctuationPlugin.aiGroups), "C’est la saison 1\u00a0!\n", "Les propositions restantes ne complètent pas les corrections automatiques");
		assert.equal(punctuationPlugin.aiGroups.length === 0, apostrophes && punctuation, "Le menu ne propose pas les corrections à valider");
		assert.equal(source.endsWith("\n"), punctuationNote.endsWith("\n"));
	}
	Object.assign(punctuationPlugin.settings, { debugMode: false, apostrophesAutoApply: false, punctuationAutoApply: false });
	process.stdout.write("Ponctuations : menu de main.js, caractères U+00A0, tirets, point fermant et second clic vérifiés\n");
	for (const link of ["[signal](https://example.org/signal)", "https://example.org/signal", "![signal](signal.png)", "[[Note|signal]]", "<a href='https://example.org/signal'>signal</a>", "<signal@example.org>", "[signal][ref]\n\n[ref]: https://example.org/signal"]) {
		const text = `😀 signal ${link}\n\nsignal`;
		const highlights = api.computeRepetitions(text, new Map(), new Set(), 1500, 2);
		assert.equal(highlights.length, 2, `Une répétition utilise le contenu d’un lien : ${link}`);
		assert.deepEqual(Array.from(highlights, item => item.from), [3, text.lastIndexOf("signal")], "Les positions autour d’un lien sont décalées");
	}
	const stereotypeLexicon = new Map([["serrait", "serrer"], ["poings", "poing"]]);
	assert.equal(api.computeStereotypeHighlights("Elle serrait les poings.", stereotypeLexicon, new Set(["les"]), [["serrer", "poing"]]).length, 1);
	assert.equal(api.computeStereotypeHighlights("Elle serrait [un lien](https://example.org) les poings.", stereotypeLexicon, new Set(["les"]), [["serrer", "poing"]]).length, 0, "Un stéréotype traverse et surligne un lien");
	process.stdout.write("Surlignages : URL, libellés, images, liens internes et références exclus ; positions et frontières conservées\n");
	const tagged = "# Une fote.\nUne fote #bonjor une errer.";
	const withoutTags = api.protectLinks(tagged);
	assert.equal(withoutTags.text, "# Une fote.\nUne fote une errer.", "Un hashtag est soumis au correcteur IA ou un titre est masqué");
	assert.equal(apply(tagged, withoutTags.diff(withoutTags.text.replaceAll("fote", "faute").replace("errer", "erreur"))), tagged.replaceAll("fote", "faute").replace("errer", "erreur"), "Les corrections autour d’un hashtag perdent leurs positions");
	const tagOnly = "#école/test #40Mo #🌿";
	assert.equal(api.protectLinks(tagOnly).text.trim(), "", "Un tag Unicode, imbriqué ou contenant un nombre est envoyé à l’IA");
	assert.equal(api.fixPunctuationSpacing(tagOnly), tagOnly, "Ponctuations modifie un hashtag");
	const tagStart = tagged.indexOf("#bonjor");
	assert.equal(api.protectLinks(tagged, tagStart + 2, tagStart + 5).text, "", "Une sélection partielle expose le contenu d’un hashtag");
	assert.equal(api.protectLinks("[Un #bonjor](https://example.org/#section)").text.trim(), "Un", "Un hashtag dans un libellé de lien est envoyé à l’IA");
	assert.equal(api.protectLinks("# Titre\n## Titre\n#1984 et C#code").text, "# Titre\n## Titre\n#1984 et C#code", "Une syntaxe qui n’est pas un hashtag est masquée");
	const linkCases = [
		"[Finition](https://example.org/article?q=1&lang=fr)", "![Image](app://local/a(b).webp?123)",
		"[des [mots]](https://example.org/a_(b) \"titre (avec parenthèses)\")", "[titre](<https://example.org/a)b> \"titre\")",
		"[[Note|Libellé]]", "![[Image.png]]", "<https://example.org/a?b=c>", "https://example.org/l'auteur?q=oui!", "[https://example.org/bracket]",
		"<a href='https://example.org/a?b=c'>Texte</a>", "<img src=\"https://example.org/a?b=c\" alt=\"l'auteur > celui-ci\">", "<video src='https://example.org/v.mp4'></video>", "zotero://select/library/items/ABC", "<a@example.org>", "d'angelo@example.org", "[texte][r]\n[r]: https://example.org/a?b=c", "[r]\n[r]: https://example.org/a?b=c", "[texte] [r]\n[r]: https://example.org/a?b=c",
	];
	for (const link of linkCases) {
		const text = `Une fote ${link}\n\nune errer.`;
		const ranges = api.linkRanges(text);
		assert.ok(ranges.length, `Lien non reconnu : ${link}`);
		for (const transform of [api.cleanTypography, api.fixPunctuationSpacing, api.fixBlankLinesProtected]) {
			assert.equal(transform(link), link, `Un lien isolé est altéré : ${link}`);
			const transformed = transform(text);
			assert.ok(transformed.includes(link), `Ponctuations ou normalisation IA altère un lien : ${link}`);
			assert.equal(transform(transformed), transformed, "La ponctuation protégée n’est pas idempotente");
		}
		const guarded = api.protectLinks(text);
		assert.ok(!guarded.text.includes("https://") && !guarded.text.includes("app://"), `Adresse envoyée à l’IA : ${link}`);
		assert.equal(guarded.diff(guarded.text).length, 0, `Une réponse inchangée altère un lien : ${link}`);
		const groups = guarded.diff(guarded.text.replace("fote", "faute").replace("errer", "erreur"));
		assert.equal(apply(text, groups), text.replace("fote", "faute").replace("errer", "erreur"));
		assert.ok(groups.every(group => ranges.every(([from, to]) => group.delTo <= from || group.delFrom >= to)), "Une suggestion englobe un lien");
	}
	assert.equal(api.fixPunctuationSpacing("C'est bon! À 10:30. `a:b?`"), "C’est bon\u00a0! À 10:30. `a:b?`");
	assert.equal(api.fixBlankLinesProtected("Avant.\n\n\n```\nconst x = 'https://a.test?a:b';\n\n\n```\n\n\nAprès."), "Avant.\n\n```\nconst x = 'https://a.test?a:b';\n\n\n```\n\nAprès.");
	assert.ok(api.fixPunctuationSpacing("\uE0000\uE001 [mot](https://example.org?q=1)").includes("\uE0000\uE001 [mot](https://example.org?q=1)"));
	for (const [source, expected] of [
		["je développe [Unshiter](https://github.com/tcrouzet/unshiter), une app.", "je développe Unshiter, une app."],
		["[Antidote](https://antidote.info), le correcteur de [Druide](https://druide.com), intégré à [Obsidian](https://obsidian.md) avec [Finition](https://github.com/tcrouzet/finition).", "Antidote, le correcteur de Druide, intégré à Obsidian avec Finition."],
		["![Une image](app://local/image.webp)", "Une image"],
		["[[Note|Un libellé]][Autre](https://a.test)", "Un libelléAutre"],
		["Voir [r].\n\n[r]: https://a.test", "Voir r.\n\n"],
		["Avant\r\n[r]: https://a.test\r\nAprès.", "Avant\r\nAprès."],
		["<a href='https://a.test'><b>Mot visible</b></a>", "Mot visible"],
		["<img src='https://a.test/img' alt='Image visible'>", "Image visible"],
		["Voir [https://a.test](https://a.test)", "Voir "],
	] as const) assert.equal(api.protectLinks(source).text, expected, "Le libellé visible disparaît ou un marqueur/une adresse est envoyé");
	for (const text of ["Une fote [Mot](https://a.test), une errer.", "😀 Une fote [Mot](https://a.test)\r\nune errer.", "Une fote [Mot](https://a.test)[Mot](https://b.test) une errer."]) {
		const guarded = api.protectLinks(text);
		assert.equal(apply(text, guarded.diff(guarded.text.replace("fote", "faute").replace("errer", "erreur"))), text.replace("fote", "faute").replace("errer", "erreur"));
		const changed = guarded.diff(guarded.text.replace(/Mot/g, "Autre"));
		assert.equal(apply(text, changed), text, "Un libellé de lien a été modifié");
	}
	const punctuation = "Voir [Finition](https://a.test), vraiment.";
	assert.equal(apply(punctuation, api.protectLinks(punctuation).diff("Voir Finition ; vraiment.")), "Voir [Finition](https://a.test)\u00a0; vraiment.");
	const hidden = "Avant https://a.test après.";
	assert.equal(apply(hidden, api.protectLinks(hidden).diff("Texte changé.")), hidden, "Une suggestion traverse une adresse masquée");
	const collision = "⟦LIEN0⟧ [mot](https://example.org)";
	assert.equal(api.protectLinks(collision).diff(api.protectLinks(collision).text).length, 0);
	for (let depth = 1; depth <= 32; depth++) {
		const nested = `[${"[".repeat(depth)}mot${"]".repeat(depth)}](https://example.org/${"(".repeat(depth)}x${")".repeat(depth)})`;
		assert.equal(api.linkRanges(nested)[0][1], nested.length, "Les parenthèses ou crochets imbriqués tronquent un lien");
	}
	process.stdout.write("Liens IA : URL intactes, images, liens imbriqués, références, libellés visibles et positions vérifiés\n");
	const aiPlugin = new api.FinitionPlugin();
	await aiPlugin.loadSettings();
	aiPlugin.settings.aiModel = "gpt-test";
	aiPlugin.settings.openaiSecretId = "test";
	aiPlugin.settings.anthropicSecretId = "test";
	let sourceText = "J’ai des mots.";
	let aiFrom = 0, aiTo: number | undefined;
	let failWrite = false;
	let writeOverride: string | null = null;
	const notes = new Map<string, string>();
	const opened: string[] = [];
	const aiRevealed: number[] = [], aiScrolled: number[] = [];
	const sourceView = Object.assign(new MarkdownView(), { file: { path: "Dossier/Article.md", basename: "Article", parent: { path: "Dossier" } }, editor: {
		getValue: () => sourceText, getSelection: () => sourceText.slice(aiFrom, aiTo), somethingSelected: () => aiFrom !== (aiTo ?? sourceText.length),
		getCursor: () => ({ line: 0, ch: aiFrom }), posToOffset: (position: { ch: number }) => position.ch,
		offsetToPos: (ch: number) => ({ line: 0, ch }), setCursor: (position: { ch: number }) => aiRevealed.push(position.ch),
		scrollIntoView: (range: { from: { ch: number } }, center: boolean) => { assert.equal(center, true); aiScrolled.push(range.from.ch); },
	} });
	Object.assign(aiPlugin.app, { vault: {
		getAbstractFileByPath: (path: string) => notes.has(path) ? { path } : null,
		async create(path: string, content: string) {
			if (failWrite) throw new Error("Disque plein");
			assert.ok(!notes.has(path), "Une note existante serait écrasée");
			notes.set(path, writeOverride ?? content);
			return { path };
		},
		async read(file: { path: string }) { return notes.get(file.path) ?? ""; },
		async process(file: { path: string }, transform: (content: string) => string) {
			const content = transform(notes.get(file.path) ?? "");
			notes.set(file.path, content);
			return content;
		},
	}, workspace: {
		getActiveViewOfType: () => null, getMostRecentLeaf: () => ({ view: sourceView }), iterateAllLeaves() {},
		getLeaf: () => ({ async openFile(file: { path: string }) { opened.push(file.path); } }),
	} });
	const scopeSource = "Avant 😀 une fote.\n\nMilieu une fote.\n\nAprès une fote.";
	for (const model of ["gpt-test", "claude-test"]) for (const scope of ["cursor-middle", "cursor-end", "selection"] as const) {
		aiRevealed.length = aiScrolled.length = 0;
		aiPlugin.settings.aiModel = model;
		aiPlugin.settings.aiChunkSize = 10;
		sourceText = scopeSource;
		aiFrom = scope === "cursor-end" ? sourceText.length : sourceText.indexOf("Milieu");
		aiTo = scope === "selection" ? sourceText.indexOf("\n\nAprès") : aiFrom;
		const sent: string[] = [];
		requestHandler = request => {
			const body = JSON.parse(request.body) as { messages: Array<{ content: string }> };
			const text = body.messages.at(-1)!.content;
			if (sent.length) assert.equal(aiRevealed.length, 1, "L’IA attend la fin de toute la note avant de montrer sa première suggestion");
			sent.push(text);
			const revised = text.replace("fote", "faute");
			return { status: 200, json: { choices: [{ message: { content: revised } }], content: [{ type: "text", text: revised }] } };
		};
		await aiPlugin.runOrthoTypoIA();
		assert.equal(sent.join(""), scope === "selection" ? sourceText.slice(aiFrom, aiTo) : sourceText, `Portée IA incorrecte : ${model}, ${scope}`);
		assert.equal(sent.length, scope === "selection" ? 1 : 3, "La portée IA perd le découpage par paragraphes");
		const expected = scope === "selection" ? sourceText.slice(0, aiFrom) + sourceText.slice(aiFrom, aiTo).replace("fote", "faute") + sourceText.slice(aiTo) : sourceText.replaceAll("fote", "faute");
		assert.equal(apply(sourceText, aiPlugin.aiGroups), expected, "Les corrections IA perdent leurs positions dans la note");
		assert.equal(sourceText, scopeSource, "L’analyse IA modifie le texte source");
		const firstSuggestion = sourceText.indexOf("fote", scope === "selection" ? aiFrom : 0);
		assert.deepEqual(aiRevealed, [firstSuggestion, firstSuggestion], "L’IA doit montrer la première suggestion à son arrivée puis y revenir à la fin du traitement");
		assert.deepEqual(aiScrolled, [firstSuggestion, firstSuggestion], "L’IA laisse la première suggestion hors écran à la fin du traitement");
	}
	for (const blank of ["", " \n\n "]) {
		sourceText = blank; aiFrom = aiTo = 0;
		const previousReveals = aiRevealed.length;
		let calls = 0;
		requestHandler = () => { calls++; throw new Error("Une note vide est envoyée à l’IA"); };
		await aiPlugin.runOrthoTypoIA();
		assert.equal(calls, 0, "Une note vide est envoyée à l’IA");
		assert.equal(aiPlugin.aiGroups.length, 0);
		assert.equal(aiRevealed.length, previousReveals, "Une analyse sans suggestion déplace le curseur");
	}
	for (const model of ["gpt-test", "claude-test"]) {
		aiPlugin.settings.aiModel = model; aiPlugin.settings.aiChunkSize = 5000;
		sourceText = "Une fote. " + "mot ".repeat(700) + "[lien](https://example.org) " + "mot ".repeat(700) + "Une fote.";
		aiFrom = aiTo = sourceText.length;
		requestHandler = request => {
			const body = JSON.parse(request.body) as { messages: Array<{ content: string }> };
			const text = body.messages.at(-1)!.content.replaceAll("fote", "faute");
			return { status: 200, json: { choices: [{ message: { content: text } }], content: [{ type: "text", text }] } };
		};
		await aiPlugin.runOrthoTypoIA();
		assert.equal(apply(sourceText, aiPlugin.aiGroups), sourceText.replaceAll("fote", "faute"), "Une analyse de note entière perd les corrections autour d’un lien dans un long paragraphe");
	}
	sourceText = "J’ai des mots."; aiFrom = 0; aiTo = undefined;
	aiPlugin.settings.aiModel = "gpt-test";
	aiPlugin.settings.aiChunkSize = 1000;
	process.stdout.write("Portée IA : sélection ou note entière, curseur, Unicode, paragraphes et note vide vérifiés\n");
	const raw = `"J'ai des mots."`;
	aiPlugin.settings.mode = "hinges";
	requestHandler = request => {
		assert.equal(request.url, "https://api.openai.com/v1/chat/completions");
		const body = JSON.parse(request.body) as { messages: Array<{ content: string }> };
		assert.equal(body.messages[1].content, sourceText);
		return { status: 200, json: { choices: [{ message: { content: raw } }] } };
	};
	await aiPlugin.runOrthoTypoIA();
	assert.equal(aiPlugin.settings.mode, "none", "Corrections IA ne réinitialise pas le surlignage actif");
	assert.equal(notes.size, 0, "Une note Debug est créée alors que Debug est désactivé");
	aiPlugin.settings.debugMode = true;
	await aiPlugin.runOrthoTypoIA();
	assert.equal(notes.get("Dossier/Article (2026-10-19 123456).md"), raw, "Le retour IA brut n’est pas conservé");
	assert.equal(sourceText, "J’ai des mots.", "La note source a changé");
	assert.equal(opened.length, 0, "La sauvegarde Debug détourne l’éditeur de la note source");
	aiPlugin.settings.aiModel = "claude-test";
	aiPlugin.settings.aiChunkSize = 10;
	sourceText = "Premier paragraphe.\n\nDeuxième paragraphe.";
	const replies: string[] = [];
	requestHandler = request => {
		assert.equal(request.url, "https://api.anthropic.com/v1/messages");
		const body = JSON.parse(request.body) as { messages: Array<{ content: string }> };
		const text = `[${body.messages[0].content}]`;
		replies.push(text);
		return { status: 200, json: { content: [{ type: "text", text }] } };
	};
	await aiPlugin.runOrthoTypoIA();
	assert.equal(replies.length, 2);
	assert.equal(notes.get("Dossier/Article (2026-10-19 123456) 2.md"), replies.join("\n\n"), "Les réponses des tronçons sont perdues ou la note précédente est écrasée");
	requestHandler = () => ({ status: 401, text: "Refus", json: { error: { message: "Refus" } } });
	await aiPlugin.runOrthoTypoIA();
	assert.equal(notes.size, 2, "Une erreur API crée une fausse réponse Debug");
	requestHandler = () => {
		sourceText += "!";
		return { status: 200, json: { content: [{ type: "text", text: sourceText }] } };
	};
	await aiPlugin.runOrthoTypoIA();
	assert.equal(notes.size, 2, "Une analyse périmée crée une note Debug");
	assert.ok(notices.some(message => message.includes("le texte a changé")), "Une modification du texte arrête silencieusement l’analyse IA");
	requestHandler = () => ({ status: 200, json: { content: [{ type: "text", text: sourceText }] } });
	failWrite = true;
	await aiPlugin.runOrthoTypoIA();
	assert.equal(notes.size, 2);
	assert.ok(notices.some(message => message.includes("Disque plein")), "L’échec d’écriture est masqué");
	failWrite = false;
	sourceText = "J’ai des mots.";
	for (const model of ["gpt-test", "claude-test"]) {
		aiPlugin.settings.aiModel = model;
		aiPlugin.settings.debugMode = true;
		const before: number = notes.size;
		requestHandler = () => {
			aiPlugin.settings.debugMode = false;
			return { status: 200, json: { choices: [{ message: { content: raw } }], content: [{ type: "text", text: raw }] } };
		};
		await aiPlugin.runOrthoTypoIA();
		assert.equal(notes.size, before, `Une réponse ${model} crée une note après désactivation du debug`);
	}
	assert.equal(await aiPlugin.createDebugNote(sourceView, raw, ""), null, "La création de notes Debug reste autorisée hors debug");
	assert.equal(notes.size, 2, "Une note Debug est créée hors debug");
	aiPlugin.settings.debugMode = false;
	aiPlugin.settings.aiModel = "gpt-test";
	aiPlugin.settings.aiChunkSize = 2000;
	sourceText = "Une fote [Finition](https://example.org/article?q=1&lang=fr) une errer.";
	requestHandler = request => {
		const body = JSON.parse(request.body) as { messages: Array<{ content: string }> };
		assert.equal(body.messages[0].content, aiPlugin.settings.aiPrompt);
		assert.equal(body.messages[1].content, "Une fote Finition une errer.");
		assert.ok(!body.messages[1].content.includes("https://") && !body.messages[1].content.includes("example.org"), "L’API reçoit encore les adresses");
		return { status: 200, json: { choices: [{ message: { content: body.messages[1].content.replace("fote", "faute").replace("errer", "erreur") } }] } };
	};
	await aiPlugin.runOrthoTypoIA();
	assert.equal(apply(sourceText, aiPlugin.aiGroups), sourceText.replace("fote", "faute").replace("errer", "erreur"), "Les corrections IA altèrent les liens ou leurs positions");
	const onlyTags = "#bonjor #école/été #🌿", taggedTitle = "# Une fote. #bonjor";
	for (const [document, from, to, expected] of [["Avant [mot](https://example.org/page?q=1) après.", 17, 27, ""], ["Voir [r].\n\n[r]: https://example.org/ref", 5, 8, "r"], ["Avant [libellé](https://example.org) après.", 8, 12, "ibel"], [onlyTags, 0, onlyTags.length, ""], [taggedTitle, 0, taggedTitle.length, "# Une fote."], [taggedTitle, taggedTitle.indexOf("#bonjor") + 2, taggedTitle.length - 1, ""]] as const) {
		sourceText = document;
		aiFrom = from; aiTo = to;
		let calls = 0;
		requestHandler = request => {
			calls++;
			const body = JSON.parse(request.body) as { messages: Array<{ content: string }> };
			assert.equal(body.messages[1].content, expected, "Une sélection partielle perd son libellé ou transmet une adresse");
			return { status: 200, json: { choices: [{ message: { content: body.messages[1].content } }] } };
		};
		await aiPlugin.runOrthoTypoIA();
		assert.equal(calls, expected ? 1 : 0, "Un contenu protégé sans prose est envoyé à l’IA");
		assert.equal(aiPlugin.aiGroups.length, 0, "Une sélection protégée est modifiée");
	}
	aiFrom = 0; aiTo = undefined;
	sourceText = "Depuis le mois d’août, je développe [Unshiter](https://github.com/tcrouzet/unshiter), une app.\n\n[Antidote](https://antidote.info), le correcteur de [Druide](https://druide.com), intégré à [Obsidian](https://obsidian.md). Je code [Finition](https://github.com/tcrouzet/finition).";
	aiPlugin.settings.debugMode = true;
	const plain = "Depuis le mois d’août, je développe Unshiter, une app.\n\nAntidote, le correcteur de Druide, intégré à Obsidian. Je code Finition.";
	requestHandler = request => {
		const body = JSON.parse(request.body) as { messages: Array<{ content: string }> };
		assert.equal(body.messages[1].content, plain, "Le scénario signalé perd des mots dans le texte envoyé");
		return { status: 200, json: { choices: [{ message: { content: plain } }] } };
	};
	await aiPlugin.runOrthoTypoIA();
	assert.equal(aiPlugin.aiGroups.length, 0);
	assert.equal(notes.get("Dossier/Article (2026-10-19 123456) 3.md"), plain, "La note Debug contient encore des marqueurs");
	aiPlugin.settings.debugMode = false;
	for (const model of ["gpt-test", "claude-test"]) {
		aiPlugin.settings.aiModel = model;
		sourceText = "Voir [Finition](https://example.org/a?b=c) à propos de.";
		const beforeProgress = noticeInstances.length;
		requestHandler = () => ({ status: 200, json: { choices: [{ message: { content: "Voir Finition à propos ?" } }], content: [{ type: "text", text: "Voir Finition à propos ?" }] } });
		await aiPlugin.runOrthoTypoIA();
		const progressNotices = noticeInstances.slice(beforeProgress).filter(notice => notice.spinning);
		assert.ok(progressNotices.length && progressNotices.every(notice => notice.message.includes(model)), "Corrections IA doit afficher une roue et le modèle pendant chaque tronçon");
		assert.equal(apply(sourceText, aiPlugin.aiGroups), "Voir [Finition](https://example.org/a?b=c) à propos\u00a0?", `L’insécable est perdue dans les suggestions ${model}`);
	}
	aiPlugin.settings.debugMode = true;
	aiPlugin.settings.aiModel = "claude-test";
	sourceText = "J’ai des mots.";
	const blocks = [" \n".repeat(100), "J’ai des mots."];
	requestHandler = () => ({ status: 200, json: { content: [{ type: "thinking", thinking: "Interne" }, ...blocks.map(text => ({ type: "text", text }))] } });
	await aiPlugin.runOrthoTypoIA();
	assert.equal(notes.get("Dossier/Article (2026-10-19 123456) 4.md"), blocks.join(""), "Les blocs de texte Anthropic après un bloc vide sont perdus");
	for (const model of ["gpt-test", "claude-test"]) {
		aiPlugin.settings.aiModel = model;
		for (const blank of ["", " \n".repeat(100), "\u200b\u2060\ufeff".repeat(100)]) {
			const before: number = notes.size;
			const noticesBefore = notices.length;
			let calls = 0;
			requestHandler = () => {
				calls++;
				return { status: 200, json: { choices: [{ message: { content: blank } }], content: [{ type: "text", text: blank }] } };
			};
			await aiPlugin.runOrthoTypoIA();
			assert.equal(notes.size, before, `Une réponse vide ${model} crée une note horodatée`);
			assert.equal(aiPlugin.aiGroups.length, 0, "Une réponse vide propose de supprimer le texte");
			assert.equal(calls, 3, "Une réponse vide ne suit pas les tentatives prévues");
			assert.ok(notices.slice(noticesBefore).some(message => message.includes("erreur")), "Une réponse vide est annoncée comme réussie");
		}
	}
	await assert.rejects(aiPlugin.createDebugNote(sourceView, " \n\u200b\u2060", ""), /aucun texte/i, "Une note vide peut encore être créée directement");
	writeOverride = "";
	const recovered = await aiPlugin.createDebugNote(sourceView, "Réponse IA reçue.", "");
	assert.ok(recovered);
	assert.equal(notes.get(recovered.path), "Réponse IA reçue.", "Une réponse non vide aboutit à une note vide sans vérification");
	writeOverride = "Modification manuelle.";
	await assert.rejects(aiPlugin.createDebugNote(sourceView, "Réponse IA reçue.", ""), /contenu/i, "Une écriture différente est annoncée comme réussie");
	assert.ok([...notes.values()].includes("Modification manuelle."), "La vérification écrase une modification extérieure");
	writeOverride = null;
	process.stdout.write("Debug IA : réponses vides refusées, blocs de texte conservés, réponse brute, tronçons, collision, erreurs et annulation vérifiés\n");
	aiPlugin.settings.debugMode = false;
	aiPlugin.settings.mode = "none";
	aiPlugin.settings.aiModel = "gpt-test";
	sourceText = "Une fote.";
	const responses: Array<(response: unknown) => void> = [];
	requestHandler = () => new Promise(resolve => { responses.push(resolve); });
	const cancelledAnalysis = aiPlugin.runOrthoTypoIA();
	await waitFor(() => responses.length === 1);
	assert.equal(responses.length, 1);
	const cancelledNotice = noticeInstances.at(-1)!;
	assert.ok(cancelledNotice.spinning && !cancelledNotice.hidden, "Corrections IA attend la réponse sans roue");
	aiPlugin.showModeMenu({});
	assert.equal(menuTitles.at(-1), "Reset", "Reset est absent pendant l’attente du correcteur IA");
	await menuActions.get("Reset")!();
	assert.equal(cancelledNotice.hidden, true, "Reset ne ferme pas la roue IA");
	aiPlugin.showModeMenu({});
	assert.equal(menuTitles.at(-1), "Corrections IA", "Reset ou Paramètres reste affiché après annulation hors debug");
	const nextAnalysis = aiPlugin.runOrthoTypoIA();
	await waitFor(() => responses.length === 2);
	assert.equal(responses.length, 2);
	const nextNotice = noticeInstances.at(-1)!;
	const correctedResponse = { status: 200, json: { choices: [{ message: { content: "Une faute." } }] } };
	responses[0](correctedResponse);
	await cancelledAnalysis;
	assert.equal(nextNotice.hidden, false, "Une ancienne réponse ferme la roue IA suivante");
	assert.equal(aiPlugin.aiGroups.length, 0, "Une réponse annulée réaffiche ses suggestions");
	aiPlugin.showModeMenu({});
	assert.equal(menuTitles.at(-1), "Reset", "L’ancienne requête annule l’état de la nouvelle");
	responses[1](correctedResponse);
	await nextAnalysis;
	assert.equal(nextNotice.hidden, true, "La roue IA reste après la réponse");
	assert.ok(aiPlugin.aiGroups.length > 0, "Une nouvelle analyse ne fonctionne plus après Reset");
	aiPlugin.grammalecteErrors = [{ nStart: 4, nEnd: 8, sRuleId: "test", sType: "orthographe", sMessage: "Faute", aSuggestions: [] }];
	aiPlugin.settings.mode = "hinges";
	aiPlugin.showModeMenu({});
	await menuActions.get("Reset")!();
	assert.equal(aiPlugin.settings.mode, "none");
	assert.equal(aiPlugin.saved!.mode, "none", "Reset n’est pas persisté");
	assert.equal(aiPlugin.aiGroups.length, 0);
	assert.equal(aiPlugin.grammalecteErrors.length, 0);
	for (const model of ["gpt-test", "claude-test"]) {
		aiPlugin.settings.aiModel = model;
		let calls = 0;
		let reply!: (value: unknown) => void;
		requestHandler = () => { calls++; return new Promise(resolve => { reply = resolve; }); };
		const stopped = aiPlugin.runOrthoTypoIA();
		await waitFor(() => calls === 1);
		const progress = noticeInstances.at(-1)!;
		buttons.at(-1)!.click();
		assert.equal(progress.hidden, true, "La croix ne ferme pas la progression IA");
		reply({ status: 503, text: "Indisponible", json: { error: { message: "Indisponible" } } });
		await stopped;
		assert.equal(calls, 1, "Une correction IA arrêtée relance des appels API");
		assert.equal(aiPlugin.aiGroups.length, 0, "Une correction IA arrêtée réaffiche ses suggestions");
	}
	assert.equal(sourceText, "Une fote.", "Reset applique ou annule une modification du texte");
	process.stdout.write("Reset : menu conditionnel, surlignages et corrections effacés, requête annulée et relance concurrente vérifiés\n");
	const noteA = sourceView.file, noteB = { path: "Dossier/Autre.md" };
	const firstNoteView = { state: { doc: api.EditorState.create({ doc: sourceText }).doc, field: () => ({ file: noteA }) } } as unknown as EditorView;
	const secondNoteView = { state: { doc: api.EditorState.create({ doc: "Autre texte." }).doc, field: () => ({ file: noteB }) } } as unknown as EditorView;
	aiPlugin.settings.mode = "hinges";
	aiPlugin.aiSourcePath = noteA.path;
	const savedGroup = { id: 101, delFrom: 4, delTo: 8, delText: "fote", insText: "faute" };
	aiPlugin.aiGroups = [savedGroup];
	aiPlugin.grammalecteErrors = [{ nStart: 4, nEnd: 8, sRuleId: "test", sType: "orthographe", sMessage: "Faute", aSuggestions: [] }];
	aiPlugin.getNoteAnalysis(firstNoteView);
	await aiPlugin.changeAnalysisNote(noteB);
	assert.equal(aiPlugin.settings.mode, "none", "Une nouvelle note hérite du mode précédent");
	assert.equal(aiPlugin.aiGroups.length + aiPlugin.grammalecteErrors.length, 0);
	assert.equal(aiPlugin.getNoteAnalysis(firstNoteView).aiGroups[0], savedGroup, "Le départ efface les corrections IA de l’ancienne note");
	assert.equal(aiPlugin.getNoteAnalysis(firstNoteView).mode, "hinges", "Le départ efface le surlignage de l’ancienne note");
	aiPlugin.settings.mode = "formes";
	await aiPlugin.changeAnalysisNote(noteA);
	assert.equal(aiPlugin.settings.mode, "hinges", "Le mode n’est pas restauré au retour");
	assert.equal(aiPlugin.aiGroups[0], savedGroup);
	assert.equal(aiPlugin.grammalecteErrors.length, 1);
	aiPlugin.grammalecteErrors[0].sValue = "fote";
	await aiPlugin.changeAnalysisNote(noteB);
	await aiPlugin.addWordToGrammalecteDictionary("fote", firstNoteView);
	assert.equal(aiPlugin.getNoteAnalysis(firstNoteView).grammalecteErrors.length, 0, "Le dictionnaire personnel efface les erreurs d’une autre note");
	assert.equal(aiPlugin.settings.mode, "formes");
	await aiPlugin.changeAnalysisNote(noteA);
	aiPlugin.showModeMenu({});
	await menuActions.get("Reset")!();
	assert.equal(aiPlugin.getNoteAnalysis(firstNoteView).mode, "none", "Reset ne vide pas l’analyse de la note courante");
	assert.equal(aiPlugin.getNoteAnalysis(secondNoteView).mode, "formes", "Reset efface aussi l’analyse d’une autre note");
	let releaseNoteReply!: (value: unknown) => void;
	notes.set(noteA.path, sourceText);
	requestHandler = () => new Promise(resolve => { releaseNoteReply = resolve; });
	const departing = aiPlugin.runOrthoTypoIA();
	await waitFor(() => Boolean(releaseNoteReply));
	const departingNotice = noticeInstances.at(-1)!;
	const recentLeaf = aiPlugin.app.workspace.getMostRecentLeaf;
	aiPlugin.app.workspace.getMostRecentLeaf = () => ({ view: Object.assign(new MarkdownView(), { file: noteB, editor: {} }) });
	await aiPlugin.changeAnalysisNote(noteB);
	assert.equal(departingNotice.hidden, false, "Changer de fenêtre ferme la progression d’une correction en cours");
	const previousReveals = aiRevealed.length;
	releaseNoteReply(correctedResponse);
	await departing;
	assert.equal(aiPlugin.aiGroups.length, 0, "La réponse IA apparaît dans une autre note");
	assert.ok(aiPlugin.getNoteAnalysis(firstNoteView).aiGroups.length > 0, "La réponse IA disparaît quand une autre fenêtre est active");
	assert.equal(aiRevealed.length, previousReveals, "Une correction en arrière-plan déplace le curseur");
	assert.equal(departingNotice.hidden, true);
	aiPlugin.app.workspace.getMostRecentLeaf = recentLeaf;
	await aiPlugin.changeAnalysisNote(noteA);
	assert.ok(aiPlugin.aiGroups.length > 0, "La correction terminée en arrière-plan n’est pas restaurée au retour");
	releaseNoteReply = undefined!;
	const returning = aiPlugin.runOrthoTypoIA();
	await waitFor(() => Boolean(releaseNoteReply));
	Object.assign(sourceView, { file: noteB });
	await aiPlugin.changeAnalysisNote(noteB);
	const reopenedView = Object.assign(new MarkdownView(), { file: noteA, editor: sourceView.editor });
	aiPlugin.app.workspace.getMostRecentLeaf = () => ({ view: reopenedView });
	await aiPlugin.changeAnalysisNote(noteA);
	releaseNoteReply(correctedResponse);
	await returning;
	assert.ok(aiPlugin.aiGroups.length > 0, "Fermer puis recréer l’éditeur pendant l’attente perd la correction");
	Object.assign(sourceView, { file: noteA });
	aiPlugin.app.workspace.getMostRecentLeaf = recentLeaf;
	releaseNoteReply = undefined!;
	const replacedAnalysis = aiPlugin.runOrthoTypoIA();
	await waitFor(() => Boolean(releaseNoteReply));
	Object.assign(sourceView, { file: noteB });
	await aiPlugin.changeAnalysisNote(noteB);
	const closedNotice = noticeInstances.at(-1)!;
	assert.equal(closedNotice.hidden, false, "La fermeture de l’éditeur annule la correction IA");
	releaseNoteReply(correctedResponse);
	await replacedAnalysis;
	Object.assign(sourceView, { file: noteA });
	await aiPlugin.changeAnalysisNote(noteA);
	assert.ok(aiPlugin.aiGroups.length > 0, "Une correction terminée après fermeture de l’éditeur est perdue");
	assert.equal(notes.get(noteA.path), sourceText, "Les corrections d’une note fermée sont appliquées sans validation");
	releaseNoteReply = undefined!;
	const changedClosedAnalysis = aiPlugin.runOrthoTypoIA();
	await waitFor(() => Boolean(releaseNoteReply));
	Object.assign(sourceView, { file: noteB });
	await aiPlugin.changeAnalysisNote(noteB);
	notes.set(noteA.path, "Modification extérieure.");
	releaseNoteReply(correctedResponse);
	await changedClosedAnalysis;
	Object.assign(sourceView, { file: noteA });
	await aiPlugin.changeAnalysisNote(noteA);
	assert.equal(aiPlugin.aiGroups.length, 0, "Une réponse IA conserve des positions périmées après modification du fichier fermé");
	assert.equal(notes.get(noteA.path), "Modification extérieure.", "La correction écrase un fichier modifié hors de l’éditeur");
	notes.set(noteA.path, sourceText);
	process.stdout.write("Analyse par note : retour, isolation des modes et corrections, reset local et réponse tardive vérifiés\n");
	let localStatus = 200;
	let localReply: unknown = { choices: [{ message: { content: "Une faute Finition." } }] };
	const localRequests: Array<{ path?: string; authorization?: string; body: unknown }> = [];
	const server = createServer((request, response) => {
		let body = "";
		request.setEncoding("utf8");
		request.on("data", (chunk: string) => { body += chunk; });
		request.on("end", () => {
			localRequests.push({ path: request.url, authorization: request.headers.authorization, body: JSON.parse(body) as unknown });
			response.writeHead(localStatus, { "content-type": "application/json" });
			response.end(JSON.stringify(localReply));
		});
	});
	await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
	const address = server.address();
	assert.ok(address && typeof address !== "string");
	const localServer = `http://127.0.0.1:${address.port}`;
	let localAttempts = 0;
	requestHandler = async request => {
		localAttempts++;
		assert.equal(request.url, `${localServer}/v1/chat/completions`, "Un appel local part vers un autre fournisseur");
		assert.ok(!request.headers.Authorization && !request.headers["x-api-key"], "Le client envoie une clé cloud au serveur local");
		const response = await fetch(request.url, { method: "POST", headers: request.headers, body: request.body });
		const text = await response.text();
		return { status: response.status, text, json: JSON.parse(text) as unknown };
	};
	aiPlugin.settings.localAIModel = "modele-local:test";
	aiPlugin.settings.aiModel = "claude-test";
	sourceText = "Une fote [Finition](https://example.org/article).";
	try {
		for (const suffix of ["", "/v1", "/v1/"]) {
			aiPlugin.settings.localAIServer = localServer + suffix;
			await aiPlugin.runOrthoTypoIA();
			assert.equal(apply(sourceText, aiPlugin.aiGroups), sourceText.replace("fote", "faute"), "La correction locale perd les positions ou le lien");
			assert.deepEqual(localRequests.at(-1), { path: "/v1/chat/completions", authorization: undefined,
				body: { model: "modele-local:test", max_tokens: aiPlugin.settings.aiMaxTokens, stream: false,
					messages: [{ role: "system", content: aiPlugin.settings.aiPrompt }, { role: "user", content: "Une fote Finition." }],
				},
			});
		}
		aiPlugin.settings.anthropicSecretId = aiPlugin.settings.openaiSecretId = "";
		await aiPlugin.runOrthoTypoIA();
		assert.ok(aiPlugin.aiGroups.length, "La correction locale exige une clé API cloud");
		for (const [status, reply, message] of [[404, { error: "Modèle absent" }, "Modèle absent"], [200, { invalid: true }, "aucun contenu"]] as const) {
			localStatus = status; localReply = reply;
			const before = localAttempts;
			await aiPlugin.runOrthoTypoIA();
			assert.equal(localAttempts, before + 1, "Une erreur locale déclenche des tentatives supplémentaires");
			assert.equal(aiPlugin.aiGroups.length, 0);
			assert.ok(notices.at(-1)?.includes(message), "Une erreur locale est masquée");
		}
		const beforeInvalid = localAttempts;
		for (const value of ["invalide", "file:///tmp/model", "ftp://127.0.0.1", `${localServer}/?key=secret`, "http://user:secret@localhost:11434", `${localServer}/#fragment`]) {
			aiPlugin.settings.localAIServer = value;
			await aiPlugin.runOrthoTypoIA();
			assert.ok(notices.at(-1)?.includes("Serveur local"));
		}
		aiPlugin.settings.localAIServer = localServer;
		aiPlugin.settings.localAIModel = "";
		await aiPlugin.runOrthoTypoIA();
		assert.ok(notices.at(-1)?.includes("Modèle local"));
		assert.equal(localAttempts, beforeInvalid, "Une configuration invalide envoie le texte");
	} finally {
		server.closeAllConnections();
		await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
	}
	aiPlugin.settings.localAIModel = "modele-local:test";
	const beforeOffline = localAttempts;
	await aiPlugin.runOrthoTypoIA();
	assert.equal(localAttempts, beforeOffline + 1);
	assert.equal(aiPlugin.aiGroups.length, 0);
	assert.ok(notices.at(-1)?.includes("Erreur réseau"), "Le serveur arrêté n’est pas signalé");
	let expire: (() => void) | undefined;
	sandbox.setTimeout = (callback: () => void, delay: number) => { assert.equal(delay, 120_000); expire = callback; return 1; };
	sandbox.clearTimeout = (id: number) => assert.equal(id, 1);
	requestHandler = () => new Promise(() => {});
	const timeoutAnalysis = aiPlugin.runOrthoTypoIA();
	await waitFor(() => Boolean(expire));
	assert.ok(expire, "La requête locale n’a aucun délai limite");
	expire();
	await timeoutAnalysis;
	assert.ok(notices.at(-1)?.includes("deux minutes"), "Le délai local dépassé reste silencieux");
	sandbox.setTimeout = setTimeout; sandbox.clearTimeout = clearTimeout;
	assert.equal(sourceText, "Une fote [Finition](https://example.org/article).");
	process.stdout.write("IA locale : serveur HTTP simulé, formats Ollama, clés exclues, liens, erreurs, validation et délai limite vérifiés\n");
	aiPlugin.settings.aiModel = "__codex__";
	let unexpectedApiCalls = 0;
	requestHandler = () => { unexpectedApiCalls++; throw new Error("Appel API inattendu pour Codex"); };
	await aiPlugin.runOrthoTypoIA();
	assert.equal(unexpectedApiCalls, 0, "Corrections IA ne doit pas appeler une API quand Codex est choisi");
	assert.ok(notices.at(-1)?.includes("Codex") && notices.at(-1)?.includes("ordinateur"), "Corrections IA doit signaler l’indisponibilité de Codex sans exiger de clé API");
	const lexicon = adaptRepetitions(await decodeDictionary(JSON.parse(readFileSync(new URL("../resources/lexique/finition-dictionnaire.json", import.meta.url), "utf8")) as unknown, "neural"));
	const analyze = (text: string, category: GetCategory) => api.analyzeTicIA(text, category, lexicon);
	const root = new URL("../plugin/vendor/grammalecte/", import.meta.url);
	const read = (name: string) => readFileSync(new URL(name, name.startsWith("_dictionaries/") ? new URL("./grammalecte/", import.meta.url) : name.endsWith(".json") ? new URL("../resources/grammalecte/", import.meta.url) : root), "utf8");
	const files = ["helpers.js", "str_transform.js", "char_player.js", "lexgraph_fr.js", "ibdawg.js", "spellchecker.js", "text.js", "tokenizer.js", "conj.js", "mfsp.js", "phonet.js", "thesaurus.js", "cregex.js", "gc_options.js", "gc_functions.js", "gc_rules.js", "gc_rules_graph.js", "gc_engine.js"];
	const driver = await build({ entryPoints: ["plugin/modes/grammalecte-driver.ts"], bundle: true, platform: "browser", format: "iife", target: "es2020", write: false });
	let response: { bError: boolean; result: Record<string, string> } = { bError: false, result: {} };
	const context = vm.createContext({ console, TextEncoder, TextDecoder, onmessage: null, postMessage: (value: typeof response) => { response = value; } }) as vm.Context & {
		self: vm.Context;
		onmessage: (message: { data: { sCommand: string; oParam: unknown } }) => void;
	};
	context.self = context;
	vm.runInContext([...files.map(read), driver.outputFiles[0].text].join("\n;\n"), context);
	context.onmessage({ data: { sCommand: "init", oParam: {
		oDictionary: JSON.parse(read("_dictionaries/fr-classic.json")) as unknown, sConjData: read("conj_data.json"),
		sPhonetData: read("phonet_data.json"), sMfspData: read("mfsp_data.json"),
		sThes1Data: read("thesaurus1_data.json"), sThes2Data: read("thesaurus2_data.json"),
	} } });
	assert.equal(response.bError, false, JSON.stringify(response.result));

	function categoriesFor(text: string): GetCategory {
		context.onmessage({ data: { sCommand: "lexicalCategories", oParam: { words: api.structureCategoryWords(text) } } });
		assert.equal(response.bError, false, JSON.stringify(response.result));
		const categories = response.result;
		return (word: string) => categories[word.toLowerCase()] ?? "";
	}


	const readStats = (report: string): Record<string, number | string> => Object.fromEntries(report.split("---")[1].trim().split("\n").map(line => {
		const [name, value] = line.split(": ");
		return [name, JSON.parse(value) as number | string];
	}));
	const emptyStats = readStats(await api.buildStatisticsReport("", () => "", lexicon));
	assert.equal(Object.keys(emptyStats).length, 108);
	assert.equal(new Set(api.rawStatisticNames).size, 108);
	assert.deepEqual(Object.keys(emptyStats), Array.from(api.rawStatisticNames));
	for (const name of ["word_count", "sentence_count", "paragraph_count", "document_char_count", "utf8_byte_count", "gzip_byte_count", "ternary_count", "hapax_count", "bigram_count"]) assert.equal(emptyStats[name], 0, name);
	for (const name of ["relative_clause_count", "passive_sentence_count", "local_phonetic_repetition_count", "adjective_count"]) assert.equal(emptyStats[name], "-", name);
	const sample = "# Titre\r\n\r\nÉté 😀...\r\n\r\n— Oui ! Encore !\r\n\r\nIl dit : « Bonjour ! » (demain) – ici – ?;";
	const normalized = sample.replace(/\r\n/g, "\n").replace(/\.{3}/g, "…");
	const sampleReport = await api.buildStatisticsReport(sample, categoriesFor(sample), lexicon);
	const sampleStats = readStats(sampleReport);
	assert.equal(sampleStats.document_char_count, [...normalized].length);
	assert.equal(sampleStats.utf8_byte_count, new TextEncoder().encode(normalized).length);
	assert.equal(sampleStats.paragraph_count, 4);
	assert.equal(sampleStats.dialog_word_count, 2);
	assert.equal(sampleStats.exclamation_point_count, 1);
	assert.equal(sampleStats.dash_count, 2);
	assert.equal(sampleStats.suspention_point_count, 1);
	assert.equal(sampleStats.period_count, 0);
	assert.equal(sampleStats.parenthesis_count, 1);
	assert.equal(sampleStats.quote_mark_count, 2);
	assert.ok(Number(sampleStats.gzip_byte_count) > 0);
	assert.equal(await api.buildStatisticsReport(sample, categoriesFor(sample), lexicon), sampleReport, "Le rapport change entre deux analyses identiques");
	const repetitionSample = "chats chat chiens chien. ".repeat(251);
	const repeatStats = readStats(await api.buildStatisticsReport(repetitionSample, () => "nom", new Map([["chats", "chat"], ["chiens", "chien"]])));
	assert.equal(repeatStats.word_count, 1004);
	assert.equal(repeatStats.unique_lemma_count, 2);
	assert.equal(repeatStats.global_repetition_count, 1002);
	assert.equal(repeatStats.local_repetition_count, 1000, "Le dernier bloc incomplet est perdu");
	assert.equal(repeatStats.hapax_count, 0);
	assert.equal(repeatStats.bigram_count, 4);
	const ternaryText = "Je prends des pommes, des poires et des cerises.";
	assert.equal(readStats(await api.buildStatisticsReport(ternaryText, categoriesFor(ternaryText), lexicon)).ternary_count, 1);
	assert.equal(api.tricolonRuns(ternaryText, categoriesFor(ternaryText)).length, 1);
	const statsPlugin = new api.FinitionPlugin();
	statsPlugin.app = aiPlugin.app;
	statsPlugin.settings = { ...aiPlugin.settings, debugMode: false, analysisEngine: "finition-corrector" };
	let installed = false, engineCalls = 0;
	Object.assign(statsPlugin, { lexicon, isLinguisticEngineInstalled: (engine: string) => installed && (engine === "grammalecte" || engine === "lexique"), ensureGrammalecteEngine: async () => {
		engineCalls++;
		return { getCategories: async (words: string[]) => {
			assert.ok(words.includes("cerises"), "Seule la sélection est analysée");
			context.onmessage({ data: { sCommand: "lexicalCategories", oParam: { words } } });
			return response.result;
		} };
	} });
	sourceText = ternaryText;
	aiFrom = 0; aiTo = 2;
	const previousNoteCount = notes.size;
	statsPlugin.settings.debugMode = true;
	await statsPlugin.runStatisticsReport();
	assert.equal(engineCalls, 0, "Le moteur est lancé sans dictionnaire installé");
	assert.equal(notes.size, previousNoteCount);
	installed = true;
	statsPlugin.settings.debugMode = false;
	await statsPlugin.runStatisticsReport();
	assert.equal(notes.size, previousNoteCount, "Statistiques crée une note hors mode debug");
	statsPlugin.settings.debugMode = true;
	statsPlugin.showModeMenu({});
	assert.equal(menuDisabled.get("Statistiques"), false);
	await statsPlugin.runStatisticsReport();
	const statsPath = "Dossier/Article_stats_2026-10-19_123456.md";
	assert.ok(notes.has(statsPath), "La note Statistiques n’est pas créée");
	assert.equal(readStats(notes.get(statsPath) ?? "").word_count, api.statisticsWords(ternaryText).length);
	assert.equal(opened.at(-1), statsPath);
	await statsPlugin.runStatisticsReport();
	assert.ok(notes.has("Dossier/Article_stats_2026-10-19_123456 2.md"));
	assert.equal(sourceText, ternaryText);
	assert.equal(statsPlugin.settings.analysisEngine, "finition-corrector");
	assert.equal(statsPlugin.settings.debugMode, true);
	Object.defineProperty(statsPlugin, "hasAnalysisResources", { value: true });
	Object.assign(statsPlugin, { ensureSpellingEngine: async () => ({ getCategories: async () => ({}) }) });
	for (const debugMode of [false, true]) {
		statsPlugin.settings.debugMode = debugMode;
		const before: number = notes.size;
		await statsPlugin.runStructureReport();
		assert.equal(notes.size, before + 1, "Structure doit créer son rapport avec ou sans mode debug");
		assert.match(opened.at(-1)!, /^Dossier\/Structure — Article /);
		assert.equal(statsPlugin.settings.debugMode, debugMode, "Structure ne doit pas modifier le réglage debug");
	}
	for (const command of ["runStatisticsReport", "runStructureReport"] as const) {
		let release!: (categories: Record<string, string>) => void;
		let waiting = false;
		const engine = { getCategories: () => new Promise<Record<string, string>>(resolve => { waiting = true; release = resolve; }) };
		Object.assign(statsPlugin, { ensureGrammalecteEngine: async () => engine, ensureSpellingEngine: async () => engine });
		const before: number = notes.size, beforeOpen: number = opened.length;
		const stopped = statsPlugin[command]();
		await waitFor(() => waiting);
		buttons.at(-1)!.click();
		release({});
		await stopped;
		assert.equal(notes.size, before, `${command} crée une note après arrêt`);
		assert.equal(opened.length, beforeOpen, `${command} ouvre une note après arrêt`);
	}
	process.stdout.write("Statistiques : 108 variables YAML, Unicode, dialogues, gzip stable, lemmes, blocs de répétitions, tricolons, note complète et collisions vérifiés\n");

	let enumerationFailures = 0;
	let enumerationChecks = 0;
	const checkEnumeration = (text: string, expected: number) => {
		enumerationChecks++;
		const category = categoriesFor(text);
		const count = api.tricolonRuns(text, category).length;
		const report = api.buildStructureReport(text, category).trim().split("\n").at(-1) ?? "";
		if (count !== expected || (report.match(/\(1\)/g) ?? []).length !== expected) {
			enumerationFailures++;
			console.error(`${text}\n  tricolons: ${count}, expected: ${expected}\n  ${report}`);
			console.error(api.structureCategoryWords(text).map((word) => [word, category(word)]));
		}
	};
	const nouns = ["des chats", "des chiens", "des oiseaux", "des chevaux", "des lapins", "des poules", "des canards", "des moutons", "des chèvres"];
	for (let count = 2; count <= nouns.length; count++) {
		const items = nouns.slice(0, count);
		for (const prefix of ["", "Je vois "]) {
			for (const connector of [", ", " et ", " ou ", " ni "]) {
				checkEnumeration(`${prefix}${items.slice(0, -1).join(", ")}${connector}${items.at(-1)}.`, count === 3 ? 1 : 0);
			}
		}
		const qualified = items.map((item, index) => index % 2 === 0 ? item : `${item} sauvages`);
		checkEnumeration(`${qualified.join(", ")}.`, count === 3 ? 1 : 0);
		const membership = api.tricolonMembership(items.map(() => ({ key: "COMPLÉMENT", reduction: "none" })));
		if (membership.filter(Boolean).length !== (count === 3 ? 3 : 0)) {
			enumerationFailures++;
			console.error(`Une suite de ${count} clés identiques est découpée en tricolons`);
		}
	}
	checkEnumeration("Un rire sec, maigre et tordu.", 1);
	checkEnumeration("Un rire sec, maigre, tordu et nerveux.", 0);
	checkEnumeration("Des chats, des oiseaux, des chiens noirs et blancs.", 1);
	checkEnumeration("Des chats noirs, des chiens bruns et des oiseaux blancs.", 1);
	checkEnumeration("Des chats noirs, des chiens bruns, des oiseaux blancs et des chevaux gris.", 0);
	checkEnumeration("Un rire sec, maigre, tordu, nerveux, bref et froid.", 0);
	checkEnumeration("Il voit la mer, il regarde le ciel et il observe les nuages.", 1);
	checkEnumeration("Il voit la mer, il regarde le ciel, il observe les nuages et il écoute le vent.", 0);
	checkEnumeration("J’ai acheté du pain, du beurre et du lait.", 1);
	checkEnumeration("J’ai acheté du pain, du beurre, du lait et du sucre.", 0);
	checkEnumeration("Des chats, des chiens et des oiseaux et des chevaux.", 0);
	process.stdout.write(`Énumérations: ${enumerationChecks} phrases ; ${enumerationFailures} échecs\n`);
	assert.equal(enumerationFailures, 0);
	const detachedCases: Array<[string, string]> = [
		["Nous t’avons enterrée hier en pleine terre, dans le cimetière de Montagnac en Lot-et-Garonne, derrière l’église en surplomb de la vallée de la Lède, presque au-dessus de ta maison de famille.", "SUJET VERBE COMPLÉMENT, COMPLÉMENT, COMPLÉMENT, COMPLÉMENT."],
		["Pas de curé, bien sûr.", "NOM, COMPLÉMENT."],
		["C’était mon rôle, comme pour notre mariage, célébré à quelques pas, sur le perron de la mairie trop petite pour accueillir nos proches.", "SUJET VERBE COMPLÉMENT, COMPLÉMENT, COMPLÉMENT, COMPLÉMENT."],
		["Nous avons marché, dans le jardin, derrière la maison, près du mur.", "SUJET VERBE, COMPLÉMENT, COMPLÉMENT, COMPLÉMENT."],
		["Il y avait un blessé, bien sûr.", "SUJET VERBE COMPLÉMENT, COMPLÉMENT."],
	];
	let detachedFailures = 0;
	for (const [text, expected] of detachedCases) {
		const category = categoriesFor(text);
		const actual = api.buildStructureReport(text, category).trim().split("\n").at(-1) ?? "";
		const groups = api.structureGroupRanges(text, 0, text.length, category).map(([from, to]) => text.slice(from, to));
		assert.equal(groups.join(" | "), text.split(",").map((group) => group.trim()).join(" | "), "Les groupes détachés et leurs positions doivent être conservés");
		if (actual.replace(/ \([123]\)/g, "") !== expected) {
			detachedFailures++;
			console.error(`${text}\n  expected: ${expected}\n  actual: ${actual}`);
			console.error(api.structureCategoryWords(text).map((word) => [word, category(word)]));
		}
	}
	process.stdout.write(`Groupes détachés: ${detachedCases.length} phrases ; ${detachedFailures} échecs\n`);
	assert.equal(detachedFailures, 0);

	const cases: Array<[string, string]> = [
		["Je ne vois pas la mer.", "SUJET NE PAS VERBE COMPLÉMENT."],
		["Je n’aime plus la pluie.", "SUJET NE PAS VERBE COMPLÉMENT."],
		["Je ne pars jamais.", "SUJET NE PAS VERBE."],
		["Personne ne vient.", "SUJET NE PAS VERBE."],
		["Je sais qu’il ne vient pas.", "SUJET VERBE que SUBORDONNÉE."],
		["Je ne crois pas qu’il vienne.", "SUJET NE PAS VERBE que SUBORDONNÉE."],
		["Si tu ne chantes pas, ne danses pas et ne ris pas, je pars.", "si SUJET NE PAS VERBE (1), NE PAS VERBE (2), et NE PAS VERBE (3), SUJET VERBE."],
		["Je ne vois pas la mer : je regarde le ciel.", "SUJET NE PAS VERBE COMPLÉMENT : SUJET VERBE COMPLÉMENT."],
		["Je ne vois ni chat ni chien.", "SUJET NE PAS VERBE COMPLÉMENT."],
		["Le plus souvent, je restais dehors, mais en route vers le Lot-et-Garonne, nous avons allumé pour toi des cierges dans l’abbatiale de Moissac, comme nous l’avions fait ensemble alors que ta mère était souffrante.", "CADRATIF, SUJET VERBE COMPLÉMENT, mais COMPLÉMENT, SUJET VERBE COMPLÉMENT, comme SUBORDONNÉE."],
		["Si tu me rudoyais, me remettais en place ou te moquais de mes défauts, tu étais néanmoins ma vigie et ma boussole.", "si SUJET VERBE COMPLÉMENT (1), VERBE COMPLÉMENT (2), ou VERBE COMPLÉMENT (3), SUJET VERBE COMPLÉMENT."],
		["Si tu me rudoyais, me remettais en place, te moquais de mes défauts ou me donnais des ordres, tu étais ma vigie.", "si SUJET VERBE COMPLÉMENT, VERBE COMPLÉMENT, VERBE COMPLÉMENT, ou VERBE COMPLÉMENT, SUJET VERBE COMPLÉMENT."],
		["Si tu chantais, dansais et riais, je restais dehors.", "si SUJET VERBE (1), VERBE (2), et VERBE (3), SUJET VERBE COMPLÉMENT."],
		["Tu me rudoyais, me remettais en place et te moquais de mes défauts.", "SUJET VERBE COMPLÉMENT (1), VERBE COMPLÉMENT (2), et VERBE COMPLÉMENT (3)."],
		["Tu me rudoyais, me remettais en place, te moquais de mes défauts et me donnais des ordres.", "SUJET VERBE COMPLÉMENT, VERBE COMPLÉMENT, VERBE COMPLÉMENT, et VERBE COMPLÉMENT."],
		["Tu me rudoyais, elle me remettait en place et il se moquait de mes défauts.", "SUJET VERBE COMPLÉMENT (1), SUJET VERBE COMPLÉMENT (2), et SUJET VERBE COMPLÉMENT (3)."],
		["Les enfants près de moi, j’ai parlé, une main sur ton cercueil de sapin ordinaire, pour qu’il se décompose vite.", "CADRATIF, SUJET VERBE, COMPLÉMENT, pour SUBORDONNÉE."],
		["À 8:02, j’ai entendu le premier POW !", "CADRATIF, SUJET VERBE COMPLÉMENT."],
		["Pour toi, un symbole de fraternité écologique : les rameaux gardent leur tige, leurs feuilles, leur orientation, et composent une figure commune : à plusieurs, nous sommes plus forts.", "CADRATIF, NOM : SUJET VERBE COMPLÉMENT (1), COMPLÉMENT (2), COMPLÉMENT (3), et VERBE COMPLÉMENT : CADRATIF, SUJET VERBE COMPLÉMENT."],
		["En voyage, tu t’arrêtais dans les églises : tu y convoquais l’humanité plutôt qu’un Dieu hypothétique.", "CADRATIF, SUJET VERBE COMPLÉMENT : SUJET VERBE COMPLÉMENT."],
		["Je vois des chats, des chiens : des oiseaux.", "SUJET VERBE COMPLÉMENT, COMPLÉMENT : NOM."],
		["J’ai perdu le nord, mais j’honorerai la vie pour t’honorer.", "SUJET VERBE COMPLÉMENT, mais SUJET VERBE COMPLÉMENT."],
		["Nous attendions la pluie, la boue et le vent, mais une trouée de bleu nous a offert un avant-goût de printemps.", "SUJET VERBE COMPLÉMENT (1), COMPLÉMENT (2), COMPLÉMENT (3), mais SUJET VERBE COMPLÉMENT."],
		["Nous attendions la pluie, la boue et le vent et la neige, mais le ciel était bleu.", "SUJET VERBE COMPLÉMENT, COMPLÉMENT, COMPLÉMENT, COMPLÉMENT, mais SUJET VERBE COMPLÉMENT."],
		["Nous attendions la pluie, la boue et le vent, mais il voyait le soleil, les nuages et les oiseaux.", "SUJET VERBE COMPLÉMENT (1), COMPLÉMENT (2), COMPLÉMENT (3), mais SUJET VERBE COMPLÉMENT (1), COMPLÉMENT (2), COMPLÉMENT (3)."],
		["Le lundi, lors d’un de tes rares éclairs de conscience, je t’ai dit combien je t’aimais.", "CADRATIF, CADRATIF, SUJET VERBE COMPLÉMENT."],
		["Tu t’es battue sans relâche, sans crainte, avec un flegme de moine bouddhiste.", "SUJET VERBE COMPLÉMENT (1), COMPLÉMENT (2), COMPLÉMENT (3)."],
		["Tu t’es battue sans relâche, sans crainte, avec patience, avec courage.", "SUJET VERBE COMPLÉMENT, COMPLÉMENT, COMPLÉMENT, COMPLÉMENT."],
		["Le lundi, lors d’un éclair, pendant quelques minutes, je t’ai parlé.", "CADRATIF (1), CADRATIF (2), CADRATIF (3), SUJET VERBE COMPLÉMENT."],
		["Je me préparais à ton départ, mais, pas plus que toi, je ne voulais y croire, et nous avons continué à vivre avec l’éternité devant nous.", "SUJET VERBE COMPLÉMENT, mais, COMPLÉMENT, SUJET VERBE COMPLÉMENT, et SUJET VERBE COMPLÉMENT."],
		["Le feu a gagné ma rue vers 9 h 58.", "SUJET VERBE COMPLÉMENT."],
		["Sa cuisine a explosé.", "SUJET VERBE."],
		["Ton nom est une loterie.", "SUJET VERBE COMPLÉMENT."],
		["Il n’a pas pleuré.", "SUJET NE PAS VERBE."],
		["Ce n’est pas une invention.", "SUJET NE PAS VERBE COMPLÉMENT."],
		["Alors j’ai obéi.", "SUJET VERBE."],
		["Peut-être une bagarre.", "NOM."],
		["Le lendemain, elle m’a servi un café froid.", "CADRATIF, SUJET VERBE COMPLÉMENT."],
		["Des camions blancs, des bottes, des cris.", "NOM COMPLÉMENT (1), COMPLÉMENT (2), COMPLÉMENT (3)."],
		["À 8 heures, dans la rue, sous la pluie, j’ai entendu le premier POW !", "CADRATIF (1), CADRATIF (2), CADRATIF (3), SUJET VERBE COMPLÉMENT."],
		["J’étais professeur d’histoire-géographie dans un lycée public, avec un salaire qui suffisait à acheter du riz, du savon et trois cauchemars par semaine.", "SUJET VERBE COMPLÉMENT, COMPLÉMENT (1), COMPLÉMENT (2), COMPLÉMENT (3)."],
		["Un rire sec, maigre, tordu comme un arbre qui a grandi dans une ruelle sans soleil.", "NOM COMPLÉMENT (1), COMPLÉMENT (2), COMPLÉMENT (3)."],
		["C’était un cendrier géant, un cimetière sans tombes, un théâtre absurde où les rôles changeaient à chaque rafale.", "SUJET VERBE COMPLÉMENT (1), COMPLÉMENT (2), COMPLÉMENT (3)."],
		["J’ai écarté le rideau, j’ai vu courir deux enfants, puis une femme enceinte, puis un chien à trois pattes, et j’ai compris que ce jour ne serait pas un jour sérieux, ni même un jour tout court.", "SUJET VERBE COMPLÉMENT, SUJET VERBE COMPLÉMENT (1), COMPLÉMENT (2), COMPLÉMENT (3), et SUJET VERBE que SUBORDONNÉE, ni COMPLÉMENT."],
		["J’ai ri pendant que ma maison flambait, pendant que la voisine lançait des seaux d’eau dans le vide, pendant que les petits criaient.", "SUJET VERBE pendant SUBORDONNÉE (1), pendant SUBORDONNÉE (2), pendant SUBORDONNÉE (3)."],
		["Ma mère était morte depuis longtemps, mon père était parti depuis plus longtemps encore, et je vivais seul dans une petite pièce en tôle, avec un matelas plus maigre que moi, un ventilateur bancal et un portrait de Jean-Jacques Dessalines accroché au mur.", "SUJET VERBE COMPLÉMENT (1), SUJET VERBE COMPLÉMENT (2), et SUJET VERBE COMPLÉMENT (3), COMPLÉMENT (1), COMPLÉMENT (2), COMPLÉMENT (3)."],
		["Oui, moi, Jonas Dorléon, fils de Marthe la couturière et de Dieudonné le pêcheur fainéant, né à Carrefour-Feuilles, élevé au goût du sel, du rhum clair et de l'école publique, j'ai ri comme un idiot, un imbécile fini, un fou à l'élastique trop tendu.", "NOM (1), NOM (2), NOM (3), COMPLÉMENT (1), COMPLÉMENT (2), COMPLÉMENT (3), SUJET VERBE COMPLÉMENT (1), COMPLÉMENT (2), COMPLÉMENT (3)."],
	];
	let failed = 0;
	for (const [text, expected] of cases) {
		const actual = api.buildStructureReport(text, categoriesFor(text)).trim().split("\n").at(-1);
		try {
			assert.equal(actual, expected);
			const runs = api.tricolonRuns(text, categoriesFor(text));
			assert.equal(runs.length, (expected.match(/\(1\)/g) ?? []).length, "Tricolons et Structure doivent coïncider");
			assert.ok(runs.every(({ from, to }) => from >= 0 && to > from && to <= text.length));
		}
		catch {
			failed++; console.error(`${text}\n  expected: ${expected}\n  actual:   ${actual}`);
			console.error(api.analyzeSentenceStructure(text, 0, text.length, categoriesFor(text)));
		}
	}
	process.stdout.write(`Structure: ${cases.length - failed}/${cases.length}\n`);
	const quotedSentences = [
		["Tu m’as chuchoté : « J’espère que tu m’aimeras toujours quand je serai guérie. »", "La nuit tombait."],
		['Il a dit : “Je pars.”', "Elle attend."],
		['Il a dit : "Je pars."', "Elle attend."],
		['Il a dit : « Je pars.\u202f»', "Elle attend."],
		['« Je pars ! », dit-elle.', "Il attend."],
	];
	for (const sentences of quotedSentences) {
		const text = sentences.join(" ");
		const actual = api.sentenceRanges(text).map(([from, to]) => text.slice(from, to).trim()).filter(Boolean);
		const originals = api.buildStructureReport(text, categoriesFor(text)).split("\n").filter((line) => /^\d+\. /.test(line)).map((line) => line.replace(/^\d+\. /, ""));
		if (JSON.stringify(actual) !== JSON.stringify(sentences) || JSON.stringify(originals) !== JSON.stringify(sentences)) {
			failed++;
			console.error({ expected: sentences, actual, originals });
		}
	}
	process.stdout.write(`Citations: ${quotedSentences.length} cas vérifiés\n`);
	assert.doesNotThrow(() => api.buildStructureReport("[] : []", categoriesFor("[] : []")));
	assert.equal(failed, 0);
	const catalog = JSON.parse(readFileSync(new URL("../plugin/data/tic-ia.json", import.meta.url), "utf8")) as {
		rules: Array<{ id: string; detector: string; reason?: string; dictionary: Record<string, unknown> }>;
	};
	assert.equal(catalog.rules.length, 50);
	assert.equal(new Set(catalog.rules.map((rule) => rule.id)).size, 50);
	assert.equal(catalog.rules.filter((rule) => rule.detector === "manual").length, 11);
	assert.ok(catalog.rules.filter((rule) => rule.detector === "manual").every((rule) => rule.reason));
	assert.ok(catalog.rules.every((rule) => rule.dictionary && Object.keys(rule.dictionary).length > 0));

	const ticCases: Array<[string, string]> = [
		["01", "Ce n’est pas un échec. C’est un départ."],
		["02", "Non pas parce que je suis riche, mais parce que je suis libre."],
		["03", "Ce n’est ni un échec ni un départ. C’est autre chose."],
		["04", "Moins de paroles, plus de gestes."],
		["05", "La technique transforme notre société, mais notre société transforme la technique."],
		["06", "Il observe, il comprend, il agit."],
		["07", "Il faut penser. Il faut agir. Il faut changer."],
		["08", "Pourquoi ? Parce que tout a changé."],
		["09", "Certes il pleut, mais le bus arrive."],
		["10", "D’un côté la rue, de l’autre la mer."],
		["11", "Une rupture. Un vertige. Une évidence."],
		["12", "Autrement dit, le prix monte."],
		["13", "Derrière cette question se cache un enjeu plus profond."],
		["14", "Plus nous sommes connectés, plus nous sommes seuls."],
		["15", "Pas seulement la rue. Pas simplement la ville. Mais le monde."],
		["16", "À l’ère du numérique, le prix monte."],
		["17", "Dans un monde où tout change, il attend."],
		["18", "Il est essentiel de comprendre."],
		["19", "Il convient de souligner cette hausse."],
		["20", "Force est de constater cette hausse."],
		["21", "Il est au cœur de la ville."],
		["22", "Une véritable révolution."],
		["23", "Un point crucial."],
		["24", "Une situation multidimensionnelle."],
		["25", "Nous explorons la ville."],
		["26", "Cela redéfinit les règles."],
		["27", "Cet écosystème change."],
		["28", "Cela fait écho à notre histoire."],
		["29", "Il faut créer des ponts."],
		["30", "En définitive, il part."],
		["39", "Je comprends que cela puisse être frustrant."],
		["40", "Il est important de noter que le prix monte."],
		["41", "Et si la véritable question était ailleurs ?"],
		["42", "Une chose est certaine : le débat ne fait que commencer."],
		["43", "Un rire sec, maigre, tordu."],
		["46", "Mais ce n’est pas tout."],
		["47", "Prenons l’exemple d’une entreprise."],
		["50", "Car au fond, ce qui compte, c’est notre humanité."],
	];
	for (const [id, text] of ticCases) {
		const result = analyze(text, categoriesFor(text));
		assert.ok(result.sentences.some((sentence) => sentence.rules.includes(id)), `${id}: ${text}`);
		assert.equal(result.taggedSentences, result.highlights.length);
		assert.ok(result.percentage >= 0 && result.percentage <= 100);
	}
	const single = "Il est essentiel de comprendre cette véritable révolution. Il part.";
	const variants: Array<[string, string]> = [
		["10", "Tantôt la ville se tait, tantôt la foule se réveille."],
		["10", "Les uns veulent partir, les autres veulent rester."],
		["10", "Il voulait partir tandis qu’elle voulait rester."],
		["10", "Autant la façade paraît calme, autant la cour paraît agitée."],
		["10", "En théorie, la décision paraît simple. En pratique, son application reste difficile."],
		["10", "Elle voulait partir ; il voulait rester."],
		["01", "Ce ne sera pas une défaite, ce sera un départ."],
		["07", "Sans demander la permission. Sans attendre une réponse. Sans chercher une excuse."],
		["01", "Il ne s’agit pas de gagner, il s’agit de comprendre."],
		["02", "Pas faute de courage, mais par manque de moyens."],
		["04", "Davantage de liens, moins de frontières."],
		["09", "Quoique la tâche soit difficile, nous persistons néanmoins."],
		["12", "Pour le dire autrement, la solution reste fragile."],
		["16", "À l’heure des mutations numériques, le travail change."],
		["17", "Dans une société toujours plus connectée, le travail change."],
		["18", "Il apparaît indispensable de comprendre cette décision."],
		["19", "Il importe de rappeler cette histoire."],
		["20", "Tout porte à croire que le marché change."],
		["23", "Ce sont des avancées décisives."],
		["24", "Ces questions restent protéiformes."],
		["25", "Nous explorerions ces mécanismes."],
		["26", "Ces découvertes redéfiniront nos pratiques."],
		["28", "Ces éléments entraient en résonance."],
		["29", "Nous tisserions des liens entre les disciplines."],
		["30", "En dernière analyse, cette décision compte."],
		["39", "Votre inquiétude est parfaitement légitime."],
		["40", "Gardons à l’esprit que cette situation évolue."],
		["41", "Et si nous changions de perspective ?"],
		["42", "Une certitude demeure : tout reste à inventer."],
		["46", "Reste à comprendre ce qui se joue derrière ces chiffres."],
		["47", "Imaginons une association confrontée à cette situation."],
		["50", "Au bout du compte, l’essentiel réside dans notre capacité à faire société."],
	];
	for (const [id, text] of variants) {
		assert.ok(analyze(text, categoriesFor(text)).sentences.some((sentence) => sentence.rules.includes(id)), `Variante ${id}: ${text}`);
	}
	const counterexamples: Array<[string, string]> = [
		["10", "D’un côté du bâtiment, une fenêtre reste ouverte."],
		["10", "D’un côté la rue, de l’autre."],
		["10", "Il pleut mais le bus."],
		["10", "Tantôt la ville dort, tantôt la ville danse, tantôt la ville crie."],
		["14", "Il a plus de pain, sa sœur a plus de beurre."],
		["18", "Ces outils indispensables restent sur la table."],
		["23", "La crucialité est un mot abstrait."],
		["41", "Et si nous changions de perspective, nous verrions autre chose."],
		["15", "Il aime lire et surtout écrire."],
	];
	for (const [id, text] of counterexamples) {
		assert.ok(analyze(text, categoriesFor(text)).sentences.every((sentence) => !sentence.rules.includes(id)), `Contre-exemple ${id}: ${text}`);
	}
	const crosses = "Une histoire ordinaire. D’une part, les ouvriers réclament du repos. D’autre part, la direction refuse cette demande.";
	const crossing = analyze(crosses, categoriesFor(crosses));
	assert.ok(!crossing.sentences[0].rules.includes("10"));
	assert.ok(crossing.sentences[1].rules.includes("10") && crossing.sentences[2].rules.includes("10"));
	const silent = "Au-delà des apparences, une vérité profonde nous révèle une leçon universelle. L’avenir reste à écrire.";
	const manualIds = catalog.rules.filter((rule) => rule.detector === "manual").map((rule) => rule.id);
	assert.ok(analyze(silent, categoriesFor(silent)).sentences.every((sentence) => sentence.rules.every((id) => !manualIds.includes(id))));
	process.stdout.write(`Dictionnaires: ${variants.length} variantes, ${counterexamples.length} contre-exemples, fenêtres et règles manuelles vérifiés\n`);
	const result = analyze(single, categoriesFor(single));
	assert.equal(result.totalSentences, 2);
	assert.equal(result.taggedSentences, 1);
	assert.equal(result.percentage, 50);
	assert.ok(result.highlights[0].title?.includes("Injonction impersonnelle"));
	assert.equal(analyze("", categoriesFor("")).percentage, 0);
	const markdown = "# Véritable révolution\n\n```\nIl est essentiel de comprendre.\n```\n\nIl part.";
	const clean = analyze(markdown, categoriesFor(markdown));
	assert.equal(clean.totalSentences, 1);
	assert.equal(clean.taggedSentences, 0);
	const frontmatter = "---\ntitle: Véritable révolution\n---\n\nIl part.";
	assert.equal(analyze(frontmatter, categoriesFor(frontmatter)).totalSentences, 1);
	const repeated = "La mère préparait le repas dans la cuisine. Le père réparait la fenêtre dans la chambre. Leur enfant regardait la pluie dans le jardin.";
	const similar = analyze(repeated, categoriesFor(repeated));
	assert.equal(similar.sentences.filter((sentence) => sentence.rules.includes("structure-repetee")).length, 3);
	for (const list of ["Un rire sec, maigre, tordu, nerveux.", "Des camions, des bottes, des cris, des chiens, des cages."]) {
		assert.equal(api.tricolonRuns(list, categoriesFor(list)).length, 0, list);
	}
	const paragraph = "Le matin, la mère préparait un repas chaud dans la cuisine pendant que le père réparait les fenêtres de la chambre avant de partir travailler.";
	const uniform = [paragraph, paragraph, paragraph].join("\n\n");
	assert.ok(analyze(uniform, categoriesFor(uniform)).sentences.every((sentence) => sentence.rules.includes("44")));
	process.stdout.write(`Tic IA: ${ticCases.length + 1} règles vérifiées ; décompte unique, texte vide, Markdown et structures comparables vérifiés\n`);

	const reportPath = process.argv[2];
	if (reportPath) {
		const report = readFileSync(reportPath, "utf8");
		const originals = [...report.matchAll(/^\d+\. (.+)$/gm)].map((match) => match[1]);
		const text = originals.join("\n\n");
		const category = categoriesFor(text);
		const corpus = analyze(text, category);
		process.stdout.write(`Rapport: ${originals.length} entrées ; ${corpus.taggedSentences}/${corpus.totalSentences} phrases taguées (${corpus.percentage.toFixed(1)} %)\n`);
		for (const index of [26, 28, 90, 160, 271, 706, 1099]) {
			process.stdout.write(`${index + 1}: ${api.buildStructureReport(originals[index], category).trim().split("\n").at(-1)}\n`);
		}
	}
}

void main().catch((error: unknown) => { console.error(error); process.exit(1); });
