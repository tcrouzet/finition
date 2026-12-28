import { App, ColorComponent, DropdownComponent, Notice, PluginSettingTab, SecretComponent, Setting } from "obsidian";
import type { SettingDefinitionRender } from "obsidian";
import { LoadingNotice } from "./ui/loading-message";
import type { ResourcePack } from "./linguistic-files";
import { resourceEngines, resourceLabels } from "./linguistic-files";
import { finitionSynonymMetadata, isSynonymDocumentation, synonymDocumentation, synonymFileLimit, type SynonymMetadata } from "./synonyms";
import type FinitionPlugin from "./main";
import { neuralDocumentation, neuralFileLimit } from "./neural-models";
import { DEFAULT_PALETTE, DEFAULT_SETTINGS, FORM_TYPES, getBuiltinPrompt, getPromptLibrary, parseGrammalecteDictionary, parseStopWords } from "./types";
import { dictionaryDocumentation, dictionaryCommands, dictionaryLabels, isPublicDictionaryKind, publicDictionaryMetadata, type DictionaryKind } from "./dictionaries";
import { lexiconDocumentation, publicLexiconMetadata } from "./lexicon/dictionaries";
import AI_MODEL_PRESETS from "./ai/models.json";
import { CODEX_MODEL, findCodex, listCodexModels, testCodex } from "./ai/codex";
import { CLAUDE_CODE_MODEL, findClaudeCode, listClaudeCodeModels, testClaudeCode } from "./ai/claude-code";
import type { Model } from "./obsidian-toolbox/src/ai/contracts";

type ColorFunctionKey = "hedgingColorIndex" | "stereotypeColorIndex" | "hingeColorIndex" | "copuleColorIndex" | "grammalecteColorIndex" | typeof FORM_TYPES[number]["key"];

const COLOR_FUNCTIONS: Array<{ key: ColorFunctionKey; label: string }> = [
	{ key: "hedgingColorIndex", label: "Atténuations" },
	{ key: "stereotypeColorIndex", label: "Stéréotypes" },
	{ key: "hingeColorIndex", label: "Charnières" },
	{ key: "copuleColorIndex", label: "Copules" },
	{ key: "grammalecteColorIndex", label: "Orthographe" },
	...FORM_TYPES.map(type => ({ key: type.key, label: `Formes : ${type.label.toLowerCase()}` })),
];
// Tricolons n'a plus de couleur unique réglable ici : chaque tricolon
// détecté prend désormais une couleur différente de la palette (tournante,
// comme Cadence et Répétitions), pour rester visuellement distinct d'un
// autre tricolon voisin — une seule couleur fixe les aurait tous confondus
// en un même bloc.

export class FinitionSettingTab extends PluginSettingTab {
	override icon = "finition";
	plugin: FinitionPlugin;

	// Les brouillons survivent aux reconstructions de l’interface ; null recharge le prompt actif.
	private pendingPromptName: string | null = null;
	private pendingPromptModel: string | null = null;
	private promptModelCustom = false;
	private detectedCodexPath: string | null | undefined;
	private get codexAvailable(): boolean { return Boolean(this.detectedCodexPath); }
	private checkingCodex = false;
	private testingCodex = false;
	private codexStatus = "";
	private detectedClaudeCodePath: string | null | undefined;
	private get claudeCodeAvailable(): boolean { return Boolean(this.detectedClaudeCodePath); }
	private checkingClaudeCode = false;
	private testingClaudeCode = false;
	private claudeCodeStatus = "";
	private disposed = false;
	private codexModels: Model[] | null = null;
	private loadingCodexModels = false;
	private codexModelError = "";
	private claudeCodeModels: Model[] | null = null;
	private loadingClaudeCodeModels = false;
	private claudeCodeModelError = "";
	private downloadingEngine: ResourcePack | null = null;
	private changingSynonyms = false;
	private synonymError = "";
	private pendingSynonymPath = "";
	private changingModels = false;
	private modelError = "";
	private pendingModelPath = "";
	private pendingLexiconPath = "";
	private lexiconError = "";
	private openSections = new Set<string>();
	private changingDictionary = false;
	private dictionaryErrors: Partial<Record<DictionaryKind, string>> = {};
	private pendingDictionaryPaths: Partial<Record<DictionaryKind, string>> = {};

	constructor(app: App, plugin: FinitionPlugin) {
		super(app, plugin);
		this.plugin = plugin;
		plugin.register(() => { this.disposed = true; });
	}

	private describeResource(setting: Setting, metadata: SynonymMetadata): void {
		if (isSynonymDocumentation(metadata.documentation)) {
			setting.descEl.createEl("a", { text: metadata.description || "Documentation", href: metadata.documentation, attr: { target: "_blank", rel: "noopener noreferrer" } });
		} else setting.setDesc(metadata.description ?? "");
	}
	private section(parent: HTMLElement, title: string): HTMLElement {
		const details = parent.createEl("details", { cls: "finition-settings-section", attr: { "data-section": title } });
		details.open = this.openSections.has(title);
		details.createEl("summary", { cls: "setting-item-heading" }).createSpan({ cls: "setting-item-name", text: title });
		details.addEventListener("toggle", () => {
			if (details.isConnected) {
				if (details.open) this.openSections.add(title);
				else this.openSections.delete(title);
			}
		});
		return details.createDiv({ cls: "finition-settings-section-body" });
	}

	revealSection(title: string): void {
		this.openSections.add(title);
		const section = Array.from(this.containerEl.querySelectorAll<HTMLDetailsElement>("details[data-section]"))
			.find(details => details.dataset.section === title);
		if (section) {
			section.open = true;
			window.setTimeout(() => { if (section.isConnected) section.scrollIntoView({ block: "start" }); }, 0);
		}
	}

	private async downloadResources(pack: ResourcePack, label: string): Promise<boolean> {
		const controller = new AbortController();
		const notice = new LoadingNotice(label, () => controller.abort());
		try {
			await this.plugin.downloadLinguisticResources(pack, text => notice.setMessage(text), controller.signal);
			return !notice.cancelled;
		} catch (error) {
			if (!notice.cancelled) throw error;
			return false;
		} finally { notice.hide(); }
	}

	private displaySynonyms(containerEl: HTMLElement): void {
		containerEl = this.section(containerEl, "Synonymes");
		const options = this.plugin.synonymDictionaryOptions;
		const busy = this.changingSynonyms || this.changingModels || this.changingDictionary || this.downloadingEngine !== null;
		const update = async (action: () => Promise<void>) => {
			if (this.changingSynonyms || this.changingModels || this.changingDictionary || this.downloadingEngine !== null) return;
			this.changingSynonyms = true;
			this.synonymError = "";
			this.update();
			try { await action(); }
			catch (error) { this.synonymError = error instanceof Error ? error.message : String(error); }
			finally { this.changingSynonyms = false; this.update(); }
		};
		new Setting(containerEl).setName("Dictionnaire")
			.setDesc(this.synonymError || (options.length ? "" : "Aucun dictionnaire installé."))
			.addDropdown(dropdown => {
				for (const option of options) dropdown.addOption(option.id, option.name);
				dropdown.setValue(this.plugin.settings.synonymDictionaryPath).setDisabled(busy || !options.length)
					.onChange(id => update(() => this.plugin.setSynonymDictionary(id)));
			});
		const finition = new Setting(containerEl).setName("Finition")
			.addButton(button => button.setButtonText(this.plugin.isLinguisticEngineInstalled("synonymes") ? "Recharger" : "Charger").setDisabled(busy)
				.onClick(() => update(async () => {
					await this.downloadResources("synonymes", "Téléchargement des synonymes…");
				})));
		this.describeResource(finition, finitionSynonymMetadata);
		for (const option of options.filter(option => option.id)) {
			const setting = new Setting(containerEl).setName(option.name)
				.addButton(button => button.setButtonText("Effacer").setDestructive().setDisabled(busy)
					.onClick(() => {
						if (containerEl.ownerDocument.defaultView?.confirm(`Effacer le dictionnaire « ${option.name} » du plugin ?`)) return update(() => this.plugin.removeSynonymDictionary(option.id));
					}));
			this.describeResource(setting, option);
		}
		const browseDictionary = () => this.openFilePicker(false, files => {
			const file = files[0];
			if (!file) return;
			void update(async () => {
				if (file.size > synonymFileLimit) throw new Error("Choisis un dictionnaire JSON de 128 Mio maximum.");
				await this.plugin.importSynonymDictionary(await file.arrayBuffer());
			});
		});
		const loader = new Setting(containerEl).setName("Charger un dictionnaire")
			.setClass("finition-import-setting")
			.addText(text => {
				text.setValue(this.pendingSynonymPath).setPlaceholder("Chemin du fichier JSON").setDisabled(busy)
					.onChange(value => { this.pendingSynonymPath = value; });
				text.inputEl.setAttribute("aria-label", "Chemin du dictionnaire JSON");
			})
			.addButton(button => button.setButtonText("Charger").setDisabled(busy).onClick(() => {
				if (this.pendingSynonymPath.trim()) return update(async () => {
					await this.plugin.setSynonymDictionaryPath(this.pendingSynonymPath);
					this.pendingSynonymPath = "";
				});
				browseDictionary();
			}))
			.addButton(button => button.setButtonText("Parcourir…").setDisabled(busy).onClick(browseDictionary));
		loader.descEl.createEl("a", { text: "JSON au format Finition", href: synonymDocumentation, attr: { target: "_blank", rel: "noopener noreferrer" } });
		loader.settingEl.appendChild(loader.descEl);
	}
	private openFilePicker(directory: boolean, onChange: (files: File[]) => void): void {
		const input = this.containerEl.createEl("input", {
			attr: { type: "file", hidden: "", ...(directory ? { webkitdirectory: "", multiple: "" } : { accept: ".json,application/json" }) }
		});
		input.addEventListener("cancel", () => input.remove(), { once: true });
		input.addEventListener("change", () => {
			const files = Array.from(input.files ?? []);
			input.remove();
			if (files.length) onChange(files);
		}, { once: true });
		try { input.showPicker(); }
		catch (error) {
			input.remove();
			new Notice(`Impossible d’ouvrir le sélecteur : ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	private displayWordDictionary(parent: HTMLElement, kind: DictionaryKind): void {
		const container = this.section(parent, dictionaryLabels[kind]);
		const store = this.plugin.wordDictionaries;
		const options = store?.options.filter(entry => entry.kind === kind) ?? [];
		const busy = this.changingDictionary || this.changingModels || this.changingSynonyms || this.downloadingEngine !== null;
		const update = async (action: () => Promise<void>) => {
			if (this.changingDictionary || this.changingModels || this.changingSynonyms || this.downloadingEngine !== null) return;
			this.changingDictionary = true;
			this.dictionaryErrors[kind] = "";
			this.update();
			try { await action(); }
			catch (error) { this.dictionaryErrors[kind] = error instanceof Error ? error.message : String(error); }
			finally { this.changingDictionary = false; this.update(); }
		};
		new Setting(container).setName("Dictionnaire")
			.setDesc(this.dictionaryErrors[kind] || (options.length ? "" : "Aucun dictionnaire installé."))
			.addDropdown(dropdown => {
				for (const option of options) dropdown.addOption(option.path, option.name);
				dropdown.setValue(this.plugin.settings.wordDictionaryPaths?.[kind] ?? "").setDisabled(busy || !options.length)
					.onChange(path => update(async () => { await store?.select(kind, path); }));
			});
		if (isPublicDictionaryKind(kind)) {
			const finition = new Setting(container).setName("Finition")
				.addButton(button => button.setButtonText(this.plugin.isLinguisticEngineInstalled(kind) ? "Recharger" : "Charger").setDisabled(busy)
					.onClick(() => update(async () => {
						await this.downloadResources(kind, "Téléchargement du dictionnaire…");
					})));
			this.describeResource(finition, publicDictionaryMetadata);
		}
		for (const option of options.filter(option => option.path)) {
			const row = new Setting(container).setName(option.name)
				.addButton(button => button.setButtonText("Effacer").setDestructive().setDisabled(busy).onClick(() => {
					if (container.ownerDocument.defaultView?.confirm(`Effacer le dictionnaire « ${option.name} » du plugin ?`)) return update(async () => { await store?.remove(kind, option.path); });
				}));
			this.describeResource(row, option);
		}
		const browseDictionary = () => this.openFilePicker(false, files => {
			const file = files[0];
			if (!file) return;
			void update(async () => {
				if (file.size > synonymFileLimit) throw new Error("Choisis un dictionnaire JSON de 128 Mio maximum.");
				await store!.import(kind, await file.arrayBuffer());
			});
		});
		const loader = new Setting(container).setName("Charger un dictionnaire")
			.setClass("finition-import-setting")
			.addText(text => {
				text.setValue(this.pendingDictionaryPaths[kind] ?? "").setPlaceholder("Chemin du fichier JSON").setDisabled(busy)
					.onChange(value => { this.pendingDictionaryPaths[kind] = value; });
				text.inputEl.setAttribute("aria-label", `Chemin du dictionnaire ${dictionaryLabels[kind]}`);
			})
			.addButton(button => button.setButtonText("Charger").setDisabled(busy || !store).onClick(() => {
				const path = this.pendingDictionaryPaths[kind]?.trim();
				if (path) return update(async () => {
					await this.plugin.setWordDictionaryPath(kind, path);
					this.pendingDictionaryPaths[kind] = "";
				});
				browseDictionary();
			}))
			.addButton(button => button.setButtonText("Parcourir…").setDisabled(busy || !store).onClick(browseDictionary));
		loader.descEl.createEl("a", { text: "JSON au format Finition", href: dictionaryDocumentation, attr: { target: "_blank", rel: "noopener noreferrer" } });
		loader.settingEl.appendChild(loader.descEl);
	}

	private displayLexicons(container: HTMLElement, busy: boolean): void {
		const store = this.plugin.lexiconDictionaries;
		const options = store?.options ?? [];
		const update = async (action: () => Promise<void>) => {
			if (this.changingModels || this.changingSynonyms || this.changingDictionary || this.downloadingEngine !== null) return;
			this.changingModels = true;
			this.lexiconError = "";
			this.update();
			try { await action(); }
			catch (error) { this.lexiconError = error instanceof Error ? error.message : String(error); }
			finally { this.changingModels = false; this.update(); }
		};
		new Setting(container).setName("Lexique")
			.setDesc(this.lexiconError || (!options.length ? "Aucun lexique installé." : !store?.available ? "Lexique sélectionné absent." : ""))
			.addDropdown(dropdown => {
				for (const option of options) dropdown.addOption(option.path, option.name);
				dropdown.setValue(this.plugin.settings.lexiconDictionaryPath).setDisabled(busy || !options.length)
					.onChange(path => update(() => this.plugin.setLexicon(path)));
			});
		const installed = options.some(option => option.path === "");
		const finition = new Setting(container).setName("Dictionnaire Finition")
			.addButton(button => button.setButtonText(installed ? "Recharger" : "Charger").setDisabled(busy).onClick(() => update(async () => {
				await this.downloadResources("lexique", "Téléchargement du lexique…");
			})));
		this.describeResource(finition, publicLexiconMetadata);
		for (const option of options.filter(option => option.path)) {
			const row = new Setting(container).setName(option.name)
				.addButton(button => button.setButtonText("Effacer").setDestructive().setDisabled(busy).onClick(() => {
					if (container.ownerDocument.defaultView?.confirm(`Effacer le lexique « ${option.name} » du plugin ?`)) return update(() => this.plugin.removeLexicon(option.path));
				}));
			this.describeResource(row, option);
		}
		const browse = () => this.openFilePicker(false, files => {
			const file = files[0];
			if (!file) return;
			void update(async () => {
				if (file.size > synonymFileLimit) throw new Error("Choisis un lexique JSON de 128 Mio maximum.");
				await this.plugin.importLexicon(await file.arrayBuffer());
			});
		});
		const loader = new Setting(container).setName("Charger un lexique").setClass("finition-import-setting")
			.addText(text => {
				text.setValue(this.pendingLexiconPath).setPlaceholder("Chemin du fichier JSON").setDisabled(busy)
					.onChange(value => { this.pendingLexiconPath = value; });
				text.inputEl.setAttribute("aria-label", "Chemin du lexique JSON");
			})
			.addButton(button => button.setButtonText("Charger").setDisabled(busy).onClick(() => {
				if (!this.pendingLexiconPath.trim()) return browse();
				return update(async () => { await this.plugin.setLexiconPath(this.pendingLexiconPath); this.pendingLexiconPath = ""; });
			}))
			.addButton(button => button.setButtonText("Parcourir…").setDisabled(busy).onClick(browse));
		loader.descEl.createEl("a", { text: "Lexique au format Finition", href: lexiconDocumentation, attr: { target: "_blank", rel: "noopener noreferrer" } });
		loader.settingEl.appendChild(loader.descEl);
	}
	private displayPunctuation(containerEl: HTMLElement): void {
		containerEl = this.section(containerEl, "Ponctuation");
		new Setting(containerEl).setName("Apostrophes validées automatiquement")
			.setDesc("Remplace directement les apostrophes droites par des apostrophes typographiques. Sinon, demande validation.")
			.addToggle(toggle => toggle.setValue(this.plugin.settings.apostrophesAutoApply).onChange(async value => {
				this.plugin.settings.apostrophesAutoApply = value;
				await this.plugin.saveSettings();
			}));
		new Setting(containerEl).setName("Autres ponctuations validées automatiquement")
			.setDesc("Applique directement les autres corrections de ponctuation. Sinon, demande validation. Indépendant du mode debug.")
			.addToggle(toggle => toggle.setValue(this.plugin.settings.punctuationAutoApply).onChange(async value => {
				this.plugin.settings.punctuationAutoApply = value;
				await this.plugin.saveSettings();
			}));
	}

	private displayCorrections(containerEl: HTMLElement): void {
		containerEl = this.section(containerEl, "Corrections");
		const installed = resourceEngines.filter(engine => this.plugin.isLinguisticEngineInstalled(engine));
		const models = this.plugin.neuralModelOptions;
		const busy = this.changingModels || this.changingSynonyms || this.changingDictionary || this.downloadingEngine !== null;
		const update = async (action: () => Promise<void>) => {
			if (this.changingModels || this.changingSynonyms || this.changingDictionary || this.downloadingEngine !== null) return;
			this.changingModels = true;
			this.modelError = "";
			this.update();
			try { await action(); }
			catch (error) { this.modelError = error instanceof Error ? error.message : String(error); }
			finally { this.changingModels = false; this.update(); }
		};
		this.displayLexicons(containerEl, busy);
		for (const engine of resourceEngines) {
			const installed = this.plugin.isLinguisticEngineInstalled(engine);
			const setting = new Setting(containerEl).setName(engine === "finition-corrector" ? "CamemBERT" : resourceLabels[engine]);
			if (engine === "grammalecte") setting.addDropdown(dropdown => {
				if (installed) dropdown.addOption("fr-classic", "Classique").addOption("fr-reform", "Réforme 1990");
				dropdown.setValue(this.plugin.settings.grammalecteDictionary).setDisabled(!installed || busy)
					.onChange(value => update(async () => {
						if (value !== "fr-classic" && value !== "fr-reform") return;
						this.plugin.settings.grammalecteDictionary = value;
						await this.plugin.setSpellingEngine("grammalecte");
					}));
			});
			this.describeResource(setting, { name: engine, documentation: engine === "grammalecte" ? "https://grammalecte.net/" : "https://huggingface.co/almanach/camembertv2-base" });
			setting.addButton(button => button.setButtonText(this.downloadingEngine === engine ? "Téléchargement…" : installed ? "Recharger" : "Charger")
					.setDisabled(busy).onClick(async () => {
						this.downloadingEngine = engine;
						this.update();
						try {
							if (await this.downloadResources(engine, "Téléchargement des ressources…")) new Notice("Ressources installées. Utilisation hors ligne disponible.");
						} catch (error) {
							new Notice(error instanceof Error ? error.message : String(error), 10000);
						} finally {
							this.downloadingEngine = null;
							this.update();
						}
					}));
		}

		for (const model of models) {
			const row = new Setting(containerEl).setName(model.name)
				.addButton(button => button.setButtonText("Effacer").setDestructive().setDisabled(busy).onClick(() => {
					if (containerEl.ownerDocument.defaultView?.confirm(`Effacer le modèle « ${model.name} » du plugin ?`)) return update(() => this.plugin.removeNeuralModel(model.id));
				}));
			this.describeResource(row, model);
		}
		const browseModel = () => this.openFilePicker(true, selected => {
			const files = new Map(selected.map(file => [file.webkitRelativePath.split("/").slice(1).join("/"), file]));
			void update(() => this.plugin.importNeuralModel(async path => {
				const file = files.get(path);
				if (!file || file.size > (path === "pack.json" ? 16384 : neuralFileLimit)) throw new Error("Fichier du modèle absent ou trop volumineux.");
				return file.arrayBuffer();
			}));
		});
		const loader = new Setting(containerEl).setName("Charger un modèle neuronal")
			.setClass("finition-import-setting")
			.addText(text => {
				text.setValue(this.pendingModelPath).setPlaceholder("Chemin du dossier ou de pack.json").setDisabled(busy)
					.onChange(value => { this.pendingModelPath = value; });
				text.inputEl.setAttribute("aria-label", "Chemin du modèle neuronal");
			})
			.addButton(button => button.setButtonText("Charger").setDisabled(busy).onClick(() => {
				if (this.pendingModelPath.trim()) return update(async () => {
					await this.plugin.setNeuralModelPath(this.pendingModelPath);
					this.pendingModelPath = "";
				});
				browseModel();
			}))
			.addButton(button => button.setButtonText("Parcourir…").setDisabled(busy).onClick(browseModel));
		loader.descEl.createEl("a", { text: "Modèle au format Finition", href: neuralDocumentation, attr: { target: "_blank", rel: "noopener noreferrer" } });
		loader.descEl.createSpan({ text: " · Dossiers cachés sur macOS : ⌘⇧." });
		loader.settingEl.appendChild(loader.descEl);

		new Setting(containerEl).setName("Correcteur neuronal par défaut")
			.setDesc(this.modelError || (installed.includes("finition-corrector") ? "" : "Aucun correcteur neuronal installé."))
			.addDropdown(dropdown => {
				if (installed.includes("finition-corrector")) {
					dropdown.addOption("finition-corrector", "CamemBERT");
					for (const model of models) dropdown.addOption(model.id, model.name);
				}
				const selected = this.plugin.settings.neuralModel;
				const model = selected === "auto" ? models[0]?.id : selected;
				dropdown.setValue(model || "finition-corrector").setDisabled(!installed.includes("finition-corrector") || busy)
					.onChange(value => update(async () => {
						if (value !== "finition-corrector" && !models.some(model => model.id === value)) return;
						await this.plugin.setNeuralModel(value === "finition-corrector" ? "" : value);
						this.plugin.settings.spellingNeural = true;
						await this.plugin.setSpellingEngine("finition-corrector");
					}));
			});

		new Setting(containerEl).setName("Moteur d’analyse")
			.setDesc("Pour la structure, les tricolons et la cadence syntaxique.")
			.addDropdown(dropdown => {
				for (const engine of installed) dropdown.addOption(engine, resourceLabels[engine]);
				dropdown.setValue(this.plugin.settings.analysisEngine).setDisabled(busy || !installed.length)
					.onChange(value => update(async () => {
						if (value !== "grammalecte" && value !== "finition-corrector") return;
						await this.plugin.setAnalysisEngine(value);
					}));
			});


		new Setting(containerEl)
			.setName("Dictionnaire personnel")
			.setDesc(
				"Mots à accepter, séparés par des espaces ou des virgules. La liste se complète aussi lorsqu’un mot est ajouté depuis une correction."
			)
			.setClass("finition-stopwords-setting")
			.addTextArea((textArea) => {
				textArea.inputEl.rows = 5;
				textArea.inputEl.addClass("finition-stop-words-textarea");
				textArea.setValue(this.plugin.settings.grammalecteCustomDictionary);
				textArea.onChange(async (value) => {
					this.plugin.settings.grammalecteCustomDictionary = value;
					await this.plugin.saveSettings();
					// Retire immédiatement les surlignages déjà affichés pour les
					// mots qu'on vient d'ajouter à la main (sans attendre un
					// nouveau lancement de Grammalecte) — même filtrage que
					// addWordToGrammalecteDictionary(), juste sans y ajouter de
					// mot supplémentaire.
					const dictionary = parseGrammalecteDictionary(value);
					this.plugin.grammalecteErrors = this.plugin.grammalecteErrors.filter(
						(err) => !(err.sType === "orthographe" && err.sValue && dictionary.has(err.sValue.toLowerCase()))
					);
					this.plugin.grammalecteErrorsVersion++;
					this.plugin.refreshAllEditors();
					// Pas de this.update() ici, même raison que "Longueur
					// minimale d'un mot" plus haut : onChange se déclenche à
					// chaque frappe, un update() ferait perdre le focus.
				});
			});
	}

	private async loadCodexModels(): Promise<void> {
		if (this.disposed || this.loadingCodexModels) return;
		this.loadingCodexModels = true;
		this.codexModelError = "";
		this.update();
		const configured = this.plugin.settings.codexPath;
		try {
			const models = await listCodexModels(configured);
			if (configured === this.plugin.settings.codexPath) this.codexModels = models;
		} catch (error) {
			if (configured === this.plugin.settings.codexPath) {
				this.codexModels = [];
				this.codexModelError = error instanceof Error ? error.message : String(error);
			}
		}
		finally { this.loadingCodexModels = false; if (!this.disposed) this.update(); }
		if (this.codexAvailable && this.codexModels === null && configured !== this.plugin.settings.codexPath) await this.loadCodexModels();
	}

	private async detectCodex(): Promise<void> {
		if (this.disposed || this.checkingCodex || this.testingCodex) return;
		const configured = this.plugin.settings.codexPath;
		this.checkingCodex = true;
		this.detectedCodexPath = null;
		this.codexStatus = "Recherche de Codex…";
		this.update();
		try {
			const path = await findCodex(configured);
			if (this.disposed || configured !== this.plugin.settings.codexPath) return;
			this.detectedCodexPath = path;
			this.codexModels = null;
			this.codexModelError = "";
			this.codexStatus = path ? `Détecté : ${path}` : "Codex introuvable. Renseigne son chemin ou installe Codex CLI.";
		} catch (error) {
			this.codexStatus = error instanceof Error ? error.message : String(error);
		} finally {
			this.checkingCodex = false;
			if (!this.disposed) this.update();
		}
		if (this.codexAvailable) await this.loadCodexModels();
	}

	private async testCodexConnection(): Promise<void> {
		if (this.disposed || this.testingCodex || this.checkingCodex) return;
		const controller = new AbortController();
		const progress = new LoadingNotice("Codex : vérification de la connexion…", () => controller.abort());
		this.testingCodex = true;
		this.codexStatus = "Vérification de la connexion…";
		this.update();
		try {
			const version = await testCodex(this.plugin.settings.codexPath, controller.signal);
			this.codexStatus = `Connexion disponible · Codex ${version}`;
		} catch (error) {
			this.codexStatus = error instanceof Error ? error.message : String(error);
		} finally {
			progress.hide();
			this.testingCodex = false;
			if (!this.disposed) this.update();
		}
	}

	private async loadClaudeCodeModels(): Promise<void> {
		if (this.disposed || this.loadingClaudeCodeModels) return;
		this.loadingClaudeCodeModels = true;
		this.claudeCodeModelError = "";
		this.update();
		const configured = this.plugin.settings.claudeCodePath;
		try {
			const models = await listClaudeCodeModels(configured);
			if (configured === this.plugin.settings.claudeCodePath) this.claudeCodeModels = models;
		} catch (error) {
			if (configured === this.plugin.settings.claudeCodePath) {
				this.claudeCodeModels = [];
				this.claudeCodeModelError = error instanceof Error ? error.message : String(error);
			}
		}
		finally { this.loadingClaudeCodeModels = false; if (!this.disposed) this.update(); }
		if (this.claudeCodeAvailable && this.claudeCodeModels === null && configured !== this.plugin.settings.claudeCodePath) await this.loadClaudeCodeModels();
	}

	private async detectClaudeCode(): Promise<void> {
		if (this.disposed || this.checkingClaudeCode || this.testingClaudeCode) return;
		const configured = this.plugin.settings.claudeCodePath;
		this.checkingClaudeCode = true;
		this.detectedClaudeCodePath = null;
		this.claudeCodeStatus = "Recherche de Claude Code…";
		this.update();
		try {
			const path = await findClaudeCode(configured);
			if (this.disposed || configured !== this.plugin.settings.claudeCodePath) return;
			this.detectedClaudeCodePath = path;
			this.claudeCodeModels = null;
			this.claudeCodeModelError = "";
			this.claudeCodeStatus = path ? `Détecté : ${path}` : "Claude Code introuvable. Renseigne son chemin ou installe Claude Code.";
		} catch (error) {
			if (configured === this.plugin.settings.claudeCodePath) this.claudeCodeStatus = error instanceof Error ? error.message : String(error);
		} finally {
			this.checkingClaudeCode = false;
			if (!this.disposed) this.update();
		}
		if (this.claudeCodeAvailable) await this.loadClaudeCodeModels();
	}

	private async testClaudeCodeConnection(): Promise<void> {
		if (this.disposed || this.testingClaudeCode || this.checkingClaudeCode) return;
		const configured = this.plugin.settings.claudeCodePath;
		const controller = new AbortController();
		const progress = new LoadingNotice("Claude Code : vérification de la connexion…", () => controller.abort());
		this.testingClaudeCode = true;
		this.claudeCodeStatus = "Vérification de la connexion…";
		this.update();
		try {
			const version = await testClaudeCode(configured, controller.signal);
			if (configured === this.plugin.settings.claudeCodePath) this.claudeCodeStatus = `Connexion configurée · Claude Code ${version}`;
		} catch (error) {
			if (configured === this.plugin.settings.claudeCodePath) this.claudeCodeStatus = error instanceof Error ? error.message : String(error);
		} finally {
			progress.hide();
			this.testingClaudeCode = false;
			if (!this.disposed) this.update();
		}
	}

	private displayCLIModel(containerEl: HTMLElement, cli: { label: "Codex" | "Claude code"; modelKey: "codexModel" | "claudeCodeModel"; effortKey: "codexEffort" | "claudeCodeEffort"; models: Model[] | null; loading: boolean; error: string; reload: () => Promise<void> }): void {
		const { label, modelKey, effortKey, models, loading } = cli;
		const settings = this.plugin.settings;
		new Setting(containerEl).setName(`${label} : modèle`)
			.setDesc(cli.error || (loading ? `Chargement des modèles ${label}…` : `Pour corrections et synonymes quand ${label} est choisi. Le réglage de ${label} sur la machine reste inchangé.`))
			.addDropdown(dropdown => {
				dropdown.addOption("", "Modèle configuré par défaut");
				for (const model of models ?? []) dropdown.addOption(model.value, model.label);
				const selected = settings[modelKey];
				if (selected && !models?.some(model => model.value === selected)) {
					// Claude Code accepte aussi des alias et identifiants absents de sa liste.
					const claude = modelKey === "claudeCodeModel";
					dropdown.addOption(selected, claude ? selected : `${selected} (indisponible)`);
					if (!claude) dropdown.selectEl.lastElementChild?.setAttribute("disabled", "");
				}
				dropdown.setValue(selected).setDisabled(loading).onChange(async value => {
					settings[modelKey] = value;
					const efforts = models?.find(model => model.value === value)?.efforts;
					if (efforts?.length && !efforts.includes(settings[effortKey])) settings[effortKey] = efforts.includes("low") ? "low" : efforts[0];
					await this.plugin.saveSettings();
					this.update();
				});
			})
			.addButton(button => button.setButtonText("Recharger").setDisabled(loading).onClick(() => cli.reload()));
		const efforts = models?.find(model => model.value === settings[modelKey])?.efforts ?? ["low", "medium", "high", "xhigh", "max"];
		new Setting(containerEl).setName(`${label} : effort de raisonnement`)
			.setDesc(efforts.length ? "Faible pour une correction rapide ; moyen pour une révision plus approfondie. S’applique aux corrections et synonymes IA. La configuration de la machine reste inchangée." : "Ce modèle ne propose pas de réglage d’effort.")
			.addDropdown(dropdown => {
				const labels: Record<string, string> = { none: "Aucun", minimal: "Minimal", low: "Faible", medium: "Moyen", high: "Élevé", xhigh: "Très élevé", max: "Maximum", ultra: "Ultra" };
				for (const effort of efforts) dropdown.addOption(effort, labels[effort] ?? effort);
				const selected = settings[effortKey];
				if (!efforts.includes(selected)) {
					dropdown.addOption(selected, `${labels[selected] ?? selected} (indisponible)`);
					dropdown.selectEl.lastElementChild?.setAttribute("disabled", "");
				}
				dropdown.setValue(selected).setDisabled(loading || !efforts.length).onChange(async value => {
					settings[effortKey] = value;
					await this.plugin.saveSettings();
				});
			});
	}

	private displayAICorrections(containerEl: HTMLElement): void {
		containerEl = this.section(containerEl, "Corrections IA");
		const prompts = getPromptLibrary(this.plugin.settings.savedPrompts);
		if (this.detectedCodexPath === undefined) {
			this.detectedCodexPath = null;
			queueMicrotask(() => { void this.detectCodex(); });
		}
		if (this.detectedClaudeCodePath === undefined) {
			this.detectedClaudeCodePath = null;
			queueMicrotask(() => { void this.detectClaudeCode(); });
		}
		const models = [...AI_MODEL_PRESETS];
		if (this.codexAvailable || this.plugin.settings.aiModel === CODEX_MODEL || this.pendingPromptModel === CODEX_MODEL || prompts.some(prompt => prompt.model === CODEX_MODEL)) models.push({ value: CODEX_MODEL, label: this.codexAvailable ? "Codex" : "Codex (indisponible)" });
		if (this.claudeCodeAvailable || this.plugin.settings.aiModel === CLAUDE_CODE_MODEL || this.pendingPromptModel === CLAUDE_CODE_MODEL || prompts.some(prompt => prompt.model === CLAUDE_CODE_MODEL)) models.push({ value: CLAUDE_CODE_MODEL, label: this.claudeCodeAvailable ? "Claude Code" : "Claude Code (indisponible)" });

		const apiKeyDesc = createFragment();
		apiKeyDesc.appendChild(
			document.createTextNode(
				"Pour utiliser Claude avec Corrections IA et Synonymes IA. Choisir ou créer une clé dans le gestionnaire de secrets d’Obsidian. Inutile avec un serveur local. "
			)
		);
		const apiKeyLink = createEl("a");
		apiKeyLink.textContent = "Comment obtenir une clé API";
		apiKeyLink.href = "https://platform.claude.com/docs/en/get-api-key";
		apiKeyLink.target = "_blank";
		apiKeyLink.rel = "noopener";
		apiKeyDesc.appendChild(apiKeyLink);
		const anthropicReference = createEl("code", { text: this.plugin.settings.anthropicSecretId || "Aucune" });
		apiKeyDesc.append(createEl("br"), "Référence Obsidian : ", anthropicReference);

		new Setting(containerEl)
			.setName("Clé API Anthropic")
			.setDesc(apiKeyDesc)
			.addComponent(el => new SecretComponent(this.app, el)
				.setValue(this.plugin.settings.anthropicSecretId)
				.onChange(async id => {
					this.plugin.settings.anthropicSecretId = id ?? "";
					anthropicReference.setText(id || "Aucune");
					await this.plugin.saveSettings();
				}));

		const openaiKeyDesc = createFragment();
		openaiKeyDesc.appendChild(
			document.createTextNode("Utilisée à la place de la clé Anthropic quand le modèle choisi ci-dessous est un modèle GPT. ")
		);
		const openaiKeyLink = createEl("a");
		openaiKeyLink.textContent = "Créer une clé API OpenAI";
		openaiKeyLink.href = "https://platform.openai.com/api-keys";
		openaiKeyLink.target = "_blank";
		openaiKeyLink.rel = "noopener";
		openaiKeyDesc.appendChild(openaiKeyLink);
		const openaiReference = createEl("code", { text: this.plugin.settings.openaiSecretId || "Aucune" });
		openaiKeyDesc.append(createEl("br"), "Référence Obsidian : ", openaiReference);

		new Setting(containerEl)
			.setName("Clé API OpenAI")
			.setDesc(openaiKeyDesc)
			.addComponent(el => new SecretComponent(this.app, el)
				.setValue(this.plugin.settings.openaiSecretId)
				.onChange(async id => {
					this.plugin.settings.openaiSecretId = id ?? "";
					openaiReference.setText(id || "Aucune");
					await this.plugin.saveSettings();
				}));

		new Setting(containerEl)
			.setName("Serveur local")
			.setDesc("Ollama ou serveur compatible OpenAI, par exemple http://localhost:11434. Active les corrections et synonymes IA locaux, sans clé API ni repli vers le cloud. Vider pour utiliser Claude/GPT.")
			.addText(text => text.setPlaceholder("Adresse du serveur").setValue(this.plugin.settings.localAIServer).onChange(async value => {
				this.plugin.settings.localAIServer = value.trim();
				await this.plugin.saveSettings();
			}));
		new Setting(containerEl)
			.setName("Modèle local")
			.setDesc("Identifiant exact du modèle servi localement. Obligatoire quand le serveur local est renseigné. Aucun modèle n’est téléchargé par Finition.")
			.addText(text => text.setPlaceholder("Identifiant du modèle local").setValue(this.plugin.settings.localAIModel).onChange(async value => {
				this.plugin.settings.localAIModel = value.trim();
				await this.plugin.saveSettings();
			}));
		const codexConnection = new Setting(containerEl).setName("Codex : connexion")
			.setDesc(`${this.codexStatus} Le test vérifie la connexion sans envoyer de texte ni lancer de génération.`)
			.addButton(button => button.setButtonText("Détecter").setDisabled(this.checkingCodex || this.testingCodex).onClick(() => this.detectCodex()))
			.addButton(button => button.setButtonText("Tester").setDisabled(!this.codexAvailable || this.checkingCodex || this.testingCodex).onClick(() => this.testCodexConnection()));
		codexConnection.descEl.setAttribute("role", "status");
		new Setting(containerEl).setName("Codex : chemin")
			.setDesc("Chemin absolu de l’exécutable. Laisser vide pour la détection automatique.")
			.addText(text => {
				text.setValue(this.plugin.settings.codexPath).setPlaceholder("Chemin de l’exécutable").onChange(async value => {
					this.plugin.settings.codexPath = value.trim();
					await this.plugin.saveSettings();
				});
				text.inputEl.onblur = () => { void this.detectCodex(); };
			});
		if (this.codexAvailable) {
			this.displayCLIModel(containerEl, { label: "Codex", modelKey: "codexModel", effortKey: "codexEffort", models: this.codexModels, loading: this.loadingCodexModels, error: this.codexModelError, reload: () => this.loadCodexModels() });
		}

		const claudeConnection = new Setting(containerEl).setName("Claude code : connexion")
			.setDesc(`${this.claudeCodeStatus} Le test vérifie la version et l’authentification enregistrée, sans envoyer de texte ni lancer de génération.`)
			.addButton(button => button.setButtonText("Détecter").setDisabled(this.checkingClaudeCode || this.testingClaudeCode).onClick(() => this.detectClaudeCode()))
			.addButton(button => button.setButtonText("Tester").setDisabled(!this.claudeCodeAvailable || this.checkingClaudeCode || this.testingClaudeCode).onClick(() => this.testClaudeCodeConnection()));
		claudeConnection.descEl.setAttribute("role", "status");
		new Setting(containerEl).setName("Claude code : chemin")
			.setDesc("Chemin absolu du binaire natif. Laisser vide pour la détection automatique.")
			.addText(text => {
				text.setValue(this.plugin.settings.claudeCodePath).setPlaceholder("Chemin de l’exécutable").onChange(async value => {
					this.plugin.settings.claudeCodePath = value.trim();
					await this.plugin.saveSettings();
				});
				text.inputEl.onblur = () => { void this.detectClaudeCode(); };
			});
		if (this.claudeCodeAvailable) {
			this.displayCLIModel(containerEl, { label: "Claude code", modelKey: "claudeCodeModel", effortKey: "claudeCodeEffort", models: this.claudeCodeModels, loading: this.loadingClaudeCodeModels, error: this.claudeCodeModelError, reload: () => this.loadClaudeCodeModels() });
		}

		const modelDesc = createFragment();
		modelDesc.appendChild(
			document.createTextNode(
				"Codex et Claude Code utilisent leur connexion sur cet ordinateur, sans clé API dans Finition. Sinon, le serveur local est prioritaire lorsqu’il est renseigné ; les modèles Claude et GPT utilisent leur clé API. "
			)
		);
		const modelLink = createEl("a");
		modelLink.textContent = "Modèles Claude";
		modelLink.href = "https://platform.claude.com/docs/en/models/overview";
		modelLink.target = "_blank";
		modelLink.rel = "noopener";
		modelDesc.appendChild(modelLink);
		modelDesc.appendChild(document.createTextNode(" · "));
		const openaiModelLink = createEl("a");
		openaiModelLink.textContent = "Modèles OpenAI";
		openaiModelLink.href = "https://developers.openai.com/api/docs/models";
		openaiModelLink.target = "_blank";
		openaiModelLink.rel = "noopener";
		modelDesc.appendChild(openaiModelLink);

		const CUSTOM_MODEL_VALUE = "__custom__";
		const isPreset = models.some((p) => p.value === this.plugin.settings.aiModel);

		new Setting(containerEl)
			.setName("Modèle par défaut")
			.setDesc(modelDesc)
			.addDropdown((dropdown) => {
				for (const preset of models) {
					dropdown.addOption(preset.value, preset.label);
					if (preset.value === CODEX_MODEL && !this.codexAvailable) dropdown.selectEl.lastElementChild?.setAttribute("disabled", "");
					if (preset.value === CLAUDE_CODE_MODEL && !this.claudeCodeAvailable) dropdown.selectEl.lastElementChild?.setAttribute("disabled", "");
				}
				dropdown.addOption(CUSTOM_MODEL_VALUE, "Autre (saisir un identifiant)…");
				dropdown
					.setValue(isPreset ? this.plugin.settings.aiModel : CUSTOM_MODEL_VALUE)
					.onChange(async (value) => {
						if (value !== CUSTOM_MODEL_VALUE) {
							this.plugin.settings.aiModel = value;
							await this.plugin.saveSettings();
						}
						this.update(); // affiche/masque le champ de saisie libre
					});
			});

		if (!isPreset) {
			new Setting(containerEl)
				.setName("Identifiant du modèle personnalisé")
				.setDesc("Identifiant exact fourni dans la documentation du fournisseur.")
				.addText((text) =>
					text
						.setPlaceholder(DEFAULT_SETTINGS.aiModel)
						.setValue(this.plugin.settings.aiModel)
						.onChange(async (value) => {
							this.plugin.settings.aiModel = value.trim() || DEFAULT_SETTINGS.aiModel;
							await this.plugin.saveSettings();
						})
				);
		}

		new Setting(containerEl)
			.setName("Taille des tronçons (caractères)")
			.setDesc("La sélection, ou toute la note sans sélection, est découpée par paragraphes entiers en tronçons d’environ cette taille avant l’envoi à l’IA.")
			.addText((text) => {
				text.inputEl.type = "number";
				text.inputEl.min = "500";
				text
					.setPlaceholder(String(DEFAULT_SETTINGS.aiChunkSize))
					.setValue(String(this.plugin.settings.aiChunkSize))
					.onChange(async (value) => {
						const parsed = Number(value);
						if (!Number.isNaN(parsed) && parsed > 0) {
							this.plugin.settings.aiChunkSize = parsed;
							await this.plugin.saveSettings();
						}
					});
			});

		const UNSAVED_VALUE = "__unsaved__";
		// Les prompts système proviennent des fichiers livrés, les autres des réglages locaux.
		const activeMatchesSaved =
			this.plugin.settings.activePromptName !== null &&
			prompts.some((p) => p.name === this.plugin.settings.activePromptName);

		new Setting(containerEl)
			.setName("Prompt enregistré")
			.setDesc("Choisis un prompt de la bibliothèque pour le charger dans la zone de texte ci-dessous.")
			.addDropdown((dropdown) => {
				if (!activeMatchesSaved) {
					dropdown.addOption(UNSAVED_VALUE, "Non enregistré");
				}
				for (const saved of prompts) {
					dropdown.addOption(saved.name, saved.name);
				}
				dropdown
					.setValue(activeMatchesSaved ? (this.plugin.settings.activePromptName as string) : UNSAVED_VALUE)
					.onChange(async (value) => {
						if (value === UNSAVED_VALUE) return; // option de simple affichage, rien à charger
						const saved = prompts.find((p) => p.name === value);
						if (saved) {
							this.plugin.settings.aiPrompt = saved.prompt;
							this.plugin.settings.activePromptName = saved.name;
							// Pas de modèle dédié (chaîne vide) : on laisse le
							// modèle par défaut actuellement réglé tel quel.
							if (saved.model) {
								this.plugin.settings.aiModel = saved.model;
							}
							// On vient de charger un prompt existant : on efface
							// toute saisie en cours dans "Enregistrer sous ce
							// nom" / "Modèle pour ce prompt", pour qu'ils
							// repartent de CE prompt plutôt que de garder une
							// saisie relative au prompt précédent.
							this.pendingPromptName = null;
							this.pendingPromptModel = null;
							this.promptModelCustom = false;
						}
						await this.plugin.saveSettings();
						this.update();
					});
			});

		new Setting(containerEl)
			.setName("Prompt de révision")
			.setDesc(
				"Instructions envoyées à l’IA pour chaque tronçon. Modifier ce champ change le prompt actif ; enregistrer pour mettre à jour la bibliothèque."
			)
			.setClass("finition-stopwords-setting")
			.addTextArea((textArea) => {
				textArea.inputEl.rows = 14;
				textArea.inputEl.addClass("finition-stop-words-textarea");
				textArea.setValue(this.plugin.settings.aiPrompt);
				textArea.onChange(async (value) => {
					this.plugin.settings.aiPrompt = value;
					// Le contenu diverge potentiellement du prompt nommé d'origine :
					// on délie le nom actif (il réapparaîtra à la prochaine ouverture
					// des réglages comme "(non enregistré)" tant qu'il n'est pas
					// ré-enregistré ou qu'un autre prompt n'est rechargé).
					// Pas de this.update() ici, pour la même raison que le champ
					// "Longueur minimale d'un mot" plus haut : ça ferait perdre le
					// focus à chaque frappe.
					this.plugin.settings.activePromptName = null;
					await this.plugin.saveSettings();
				});
			});

		// activeSavedEntry sert de valeur de repli tant que l'utilisateur n'a
		// pas encore touché aux champs "Enregistrer sous ce nom" / "Modèle
		// pour ce prompt" dans CETTE session de réglages (pendingPromptName /
		// pendingPromptModel valent alors encore null).
		const activeSavedEntry = activeMatchesSaved
			? prompts.find((p) => p.name === this.plugin.settings.activePromptName)
			: undefined;
		if (this.pendingPromptName === null) {
			this.pendingPromptName = this.plugin.settings.activePromptName ?? "";
		}
		if (this.pendingPromptModel === null) {
			this.pendingPromptModel = activeSavedEntry?.model ?? "";
		}
		const setPromptModel = async (value: string) => {
			this.pendingPromptModel = value;
			const settings = this.plugin.settings;
			const saved = prompts.find(prompt => prompt.name === settings.activePromptName && prompt.prompt === settings.aiPrompt && prompt.name === this.pendingPromptName?.trim());
			if (saved) {
				const local = settings.savedPrompts.find(prompt => prompt.name === saved.name || saved.builtin && getBuiltinPrompt(prompt.name)?.name === saved.name);
				if (local) local.model = value;
				else settings.savedPrompts.push({ ...saved, model: value });
			}
			if (value) settings.aiModel = value;
			await this.plugin.saveSettings();
		};
		const PROMPT_MODEL_DEFAULT_VALUE = "__model_default__";
		const PROMPT_MODEL_CUSTOM_VALUE = "__model_custom__";
		const promptModelIsPreset =
			this.pendingPromptModel === "" || models.some((p) => p.value === this.pendingPromptModel);

		new Setting(containerEl)
			.setName("Modèle pour ce prompt")
			.setDesc(
				"Modèle utilisé avec ce prompt. Sans modèle dédié, le modèle configuré plus haut est utilisé."
			)
			.addDropdown((dropdown) => {
				dropdown.addOption(PROMPT_MODEL_DEFAULT_VALUE, "Modèle par défaut");
				for (const preset of models) {
					dropdown.addOption(preset.value, preset.label);
					if (preset.value === CODEX_MODEL && !this.codexAvailable) dropdown.selectEl.lastElementChild?.setAttribute("disabled", "");
					if (preset.value === CLAUDE_CODE_MODEL && !this.claudeCodeAvailable) dropdown.selectEl.lastElementChild?.setAttribute("disabled", "");
				}
				dropdown.addOption(PROMPT_MODEL_CUSTOM_VALUE, "Autre (saisir un identifiant)…");
				dropdown
					.setValue(
						this.promptModelCustom
							? PROMPT_MODEL_CUSTOM_VALUE
							: this.pendingPromptModel === ""
							? PROMPT_MODEL_DEFAULT_VALUE
							: promptModelIsPreset
							? (this.pendingPromptModel as string)
							: PROMPT_MODEL_CUSTOM_VALUE
					)
					.onChange(async (value) => {
						this.promptModelCustom = value === PROMPT_MODEL_CUSTOM_VALUE;
						if (this.promptModelCustom) {
							this.pendingPromptModel = promptModelIsPreset ? "" : this.pendingPromptModel;
						} else {
							await setPromptModel(value === PROMPT_MODEL_DEFAULT_VALUE ? "" : value);
						}
						this.update(); // affiche/masque le champ de saisie libre, comme pour le modèle global
					});
			});

		const promptModelShowCustomField =
			this.promptModelCustom || (this.pendingPromptModel !== "" && !models.some((p) => p.value === this.pendingPromptModel));

		if (promptModelShowCustomField) {
			new Setting(containerEl)
				.setName("Identifiant du modèle pour ce prompt")
				.addText((text) =>
					text
						.setPlaceholder("Identifiant du modèle")
						.setValue(this.pendingPromptModel as string)
						.onChange(value => setPromptModel(value.trim()))
				);
		}

		new Setting(containerEl)
			.setName("Enregistrer sous ce nom")
			.setDesc("Enregistre ou remplace un prompt personnel. Les noms des prompts d’origine sont réservés.")
			.addText((text) => {
				text.setPlaceholder("Littéraire, sobre, journalistique…").setValue(this.pendingPromptName as string);
				text.onChange((value) => {
					this.pendingPromptName = value;
				});
			})
			.addButton((button) =>
				button
					.setButtonText("Enregistrer")
					.setCta()
					.onClick(async () => {
						const name = (this.pendingPromptName ?? "").trim();
						if (!name) return;
						if (getBuiltinPrompt(name)) {
							new Notice("Ce nom est réservé à un prompt d’origine. Choisis un autre nom.");
							return;
						}
						const existingIndex = this.plugin.settings.savedPrompts.findIndex((p) => p.name === name);
						const entry = {
							name,
							prompt: this.plugin.settings.aiPrompt,
							model: this.pendingPromptModel ?? "",
							builtin: false,
						};
						if (existingIndex >= 0) {
							this.plugin.settings.savedPrompts[existingIndex] = entry;
						} else {
							this.plugin.settings.savedPrompts.push(entry);
						}
						this.plugin.settings.activePromptName = name;
						this.pendingPromptName = null;
						this.pendingPromptModel = null;
						this.promptModelCustom = false;
						await this.plugin.saveSettings();
						this.update();
					})
			);

		// Recharge le premier prompt système, indépendamment des copies enregistrées.
		const resetToFactoryDefault = () => {
			const factory = prompts.find((p) => p.name === DEFAULT_SETTINGS.activePromptName);
			this.plugin.settings.aiPrompt = factory ? factory.prompt : DEFAULT_SETTINGS.aiPrompt;
			this.plugin.settings.activePromptName = factory ? factory.name : null;
			this.pendingPromptName = null;
			this.pendingPromptModel = null;
			this.promptModelCustom = false;
		};

		// Un prompt système (builtin) n'est jamais supprimable depuis les
		// réglages — seuls les prompts créés par l'utilisateur le sont.
		if (activeMatchesSaved && activeSavedEntry && !activeSavedEntry.builtin) {
			new Setting(containerEl).addButton((button) =>
				button
					.setButtonText(`Supprimer « ${this.plugin.settings.activePromptName} »`)
					.setDestructive()
					.onClick(async () => {
						const name = this.plugin.settings.activePromptName;
						this.plugin.settings.savedPrompts = this.plugin.settings.savedPrompts.filter((p) => p.name !== name);
						resetToFactoryDefault();
						await this.plugin.saveSettings();
						this.update();
					})
			);
		}

		new Setting(containerEl).addButton((button) =>
			button
				.setButtonText("Réinitialiser le prompt")
				.setTooltip("Restaurer le prompt d’origine sans modifier la bibliothèque")
				.onClick(async () => {
					resetToFactoryDefault();
					await this.plugin.saveSettings();
					this.update();
				})
		);
	}

	private generalDefinitions(): SettingDefinitionRender[] {
		return [
			{
				name: "Barre latérale gauche",
				desc: "Afficher le bouton pour masquer ou réafficher la barre latérale gauche dans la barre d’état.",
				render: setting => {
					setting.addToggle(toggle => toggle.setValue(this.plugin.settings.showLeftSidebarToggle).onChange(async value => {
						this.plugin.settings.showLeftSidebarToggle = value;
						await this.plugin.saveSettings();
						this.plugin.updateStatusBarIcon();
					}));
				},
			},
			{
				name: "Compteur du document",
				desc: "À gauche de ♫. Signes : espaces compris.",
				render: setting => {
					setting.addDropdown(dropdown => dropdown
						.addOption("none", "Masqué")
						.addOption("words", "Mots")
						.addOption("characters", "Signes")
						.addOption("both", "Mots et signes")
						.setValue(this.plugin.settings.documentCountDisplay)
						.onChange(async value => {
							if (value !== "none" && value !== "words" && value !== "characters" && value !== "both") return;
							this.plugin.settings.documentCountDisplay = value;
							await this.plugin.saveSettings();
							this.plugin.updateDocumentCounts();
						}));
				},
			},
			{
				name: "Masquer le compteur de backlinks",
				desc: "Dans la barre d’état uniquement.",
				render: setting => {
					setting.addToggle(toggle => toggle.setValue(this.plugin.settings.hideBacklinksCount).onChange(async value => {
						this.plugin.settings.hideBacklinksCount = value;
						await this.plugin.saveSettings();
					}));
				},
			},
			{
				name: "Une seule note ouverte",
				desc: "Quand on travaille avec Hider et cache la tab bar, on risque d’accumuler des notes ouvertes qui restent invisibles. Une seule note est conservée par groupe d’onglets.",
				render: setting => {
					const description = createFragment();
					description.appendText("Quand on travaille avec ");
					description.createEl("a", { text: "Hider", href: "https://github.com/kepano/obsidian-hider", attr: { target: "_blank", rel: "noopener noreferrer" } });
					description.appendText(" et cache la tab bar, on risque d’accumuler des notes ouvertes qui restent invisibles. Une seule note est conservée par groupe d’onglets.");
					setting.setDesc(description).addToggle(toggle => toggle.setValue(this.plugin.settings.singleNoteOpen).onChange(async value => {
						this.plugin.settings.singleNoteOpen = value;
						await this.plugin.saveSettings();
						this.plugin.updateSingleNote();
					}));
				},
			},
			{
				name: "Taille maximale de document analysé",
				desc: "Nombre maximal de caractères analysés depuis le début. Le reste de la note reste sans surlignage.",
				render: setting => {
					setting.addText(text => text.setValue(String(this.plugin.settings.maxDocumentLength)).onChange(async value => {
						const parsed = Number(value);
						if (!Number.isNaN(parsed) && parsed > 0) {
							this.plugin.settings.maxDocumentLength = parsed;
							await this.plugin.saveSettings();
							this.plugin.refreshAllEditors();
						}
					}));
				},
			},
			{
				name: "Mode debug",
				desc: "Afficher Structure dans le menu et la palette de commandes.",
				render: setting => {
					setting.addToggle(toggle => toggle.setValue(this.plugin.settings.debugMode).onChange(async value => {
						this.plugin.settings.debugMode = value;
						await this.plugin.saveSettings();
					}));
				},
			},
		];
	}

	private displayRepetitions(containerEl: HTMLElement): void {
		containerEl = this.section(containerEl, "Répétitions");
		new Setting(containerEl)
			.setName("Compteur des répétitions")
			.setDesc("Nombre de mots surlignés ou pourcentage des mots analysés, mots-outils inclus dans le total.")
			.addDropdown(dropdown => dropdown.addOption("count", "Nombre").addOption("percent", "Pourcentage")
				.setValue(this.plugin.settings.repetitionCountDisplay)
				.onChange(async value => {
					this.plugin.settings.repetitionCountDisplay = value === "percent" ? "percent" : "count";
					await this.plugin.saveSettings();
					this.plugin.refreshAllEditors();
				}));
		new Setting(containerEl)
			.setName("Empan de répétition (caractères)")
			.setDesc("Deux occurrences du même lemme séparées de moins de cette distance sont considérées comme une répétition.")
			.addText((text) => {
				text.inputEl.type = "number";
				text.inputEl.min = "1";
				text
					.setPlaceholder(String(DEFAULT_SETTINGS.span))
					.setValue(String(this.plugin.settings.span))
					.onChange(async (value) => {
						const parsed = Number(value);
						if (!Number.isNaN(parsed) && parsed > 0) {
							this.plugin.settings.span = parsed;
							await this.plugin.saveSettings();
							this.plugin.refreshAllEditors();
						}
					});
			});

		new Setting(containerEl)
			.setName("Longueur minimale d'un mot (caractères)")
			.setDesc("Un mot de cette longueur ou moins n'est jamais compté comme répétition, même s'il revient souvent (ex. \"et\", \"ou\", \"si\").")
			.addText((text) => {
				text.inputEl.type = "number";
				text.inputEl.min = "0";
				text
					.setPlaceholder(String(DEFAULT_SETTINGS.repetitionMinLength))
					.setValue(String(this.plugin.settings.repetitionMinLength))
					.onChange(async (value) => {
						const parsed = Number(value);
						if (!Number.isNaN(parsed) && parsed >= 0) {
							this.plugin.settings.repetitionMinLength = parsed;
							await this.plugin.saveSettings();
							this.plugin.refreshAllEditors();
							// Pas de this.update() ici : ça reconstruirait tout le
							// panneau à CHAQUE FRAPPE (onChange se déclenche sur
							// chaque caractère tapé), ce qui fait perdre le focus du
							// champ en cours de saisie et interrompt la frappe.
							// La liste des mots-outils filtrés par ce seuil se
							// met à jour à la prochaine ouverture des réglages.
						}
					});
			});

		new Setting(containerEl)
			.setName("Mots-outils")
			.setDesc(
				"Mots exclus de la détection de répétitions (articles, pronoms, prépositions...). Sépare-les par des espaces et/ou des virgules. Modifier cette liste remplace définitivement celle fournie par défaut."
			)
			.setClass("finition-stopwords-setting")
			.addTextArea((textArea) => {
				textArea.inputEl.rows = 6;
				textArea.inputEl.addClass("finition-stop-words-textarea");
				textArea.setValue(this.plugin.settings.customStopWords ?? this.plugin.stopWordsAsText());
				textArea.onChange(async (value) => {
					this.plugin.settings.customStopWords = value;
					this.plugin.functionWords = parseStopWords(value);
					await this.plugin.saveSettings();
					this.plugin.refreshAllEditors();
				});
			});

		new Setting(containerEl).addButton((button) =>
			button
				.setButtonText("Réinitialiser les mots-outils")
				.setTooltip("Revenir à la liste par défaut")
				.onClick(async () => {
					this.plugin.settings.customStopWords = null;
					await this.plugin.loadLexiconData();
					await this.plugin.saveSettings();
					this.plugin.refreshAllEditors();
					this.update();
				})
		);
	}

	private displayCadence(containerEl: HTMLElement): void {
		containerEl = this.section(containerEl, "Cadence");
		new Setting(containerEl)
			.setName("Empan de cadence (caractères)")
			.setDesc("Deux phrases de même structure rythmique séparées de moins de cette distance sont considérées comme une cadence.")
			.addText((text) => {
				text.inputEl.type = "number";
				text.inputEl.min = "1";
				text
					.setPlaceholder(String(DEFAULT_SETTINGS.cadenceSpan))
					.setValue(String(this.plugin.settings.cadenceSpan))
					.onChange(async (value) => {
						const parsed = Number(value);
						if (!Number.isNaN(parsed) && parsed > 0) {
							this.plugin.settings.cadenceSpan = parsed;
							await this.plugin.saveSettings();
							this.plugin.refreshAllEditors();
						}
					});
			});

		new Setting(containerEl)
			.setName("Moteur de cadence")
			.setDesc(
				"Rapide : longueur et ponctuation des phrases. Syntaxique : moteur choisi dans la section corrections."
			)
			.addDropdown((dropdown) => {
				dropdown
					.addOption("fast", "Rapide")
					.addOption("grammalecte", "Syntaxique")
					.setValue(this.plugin.settings.cadenceEngine)
					.onChange(async (value) => {
						this.plugin.settings.cadenceEngine = value as "fast" | "grammalecte";
						await this.plugin.saveSettings();
						this.plugin.refreshAllEditors();
					});
			});
	}

	private displayMonotony(containerEl: HTMLElement): void {
		containerEl = this.section(containerEl, "Monotonie");
		new Setting(containerEl)
			.setName("Longueur minimale d'une série (en phrases)")
			.setDesc("Nombre minimal de phrases consécutives de longueur proche pour former une série repérable.")
			.addText((text) => {
				text.inputEl.type = "number";
				text.inputEl.min = "2";
				text
					.setPlaceholder(String(DEFAULT_SETTINGS.burstThreshold))
					.setValue(String(this.plugin.settings.burstThreshold))
					.onChange(async (value) => {
						const parsed = Number(value);
						if (!Number.isNaN(parsed) && parsed >= 2) {
							this.plugin.settings.burstThreshold = parsed;
							await this.plugin.saveSettings();
							this.plugin.refreshAllEditors();
						}
					});
			});

		new Setting(containerEl)
			.setName("Tolérance (% de la longueur de phrase)")
			.setDesc(
				"Deux phrases voisines sont considérées proches si leur écart en mots ne dépasse pas ce pourcentage de leur longueur moyenne, avec un minimum de 1 mot."
			)
			.addText((text) => {
				text.inputEl.type = "number";
				text.inputEl.min = "1";
				text.inputEl.step = "1";
				text
					.setPlaceholder(String(DEFAULT_SETTINGS.burstTolerancePercent))
					.setValue(String(this.plugin.settings.burstTolerancePercent))
					.onChange(async (value) => {
						const parsed = Number(value);
						if (!Number.isNaN(parsed) && parsed > 0) {
							this.plugin.settings.burstTolerancePercent = parsed;
							await this.plugin.saveSettings();
							this.plugin.refreshAllEditors();
						}
					});
			});
	}

	private displayPalette(containerEl: HTMLElement): void {
		containerEl = this.section(containerEl, "Palette");
		const grid = containerEl.createDiv({ cls: "finition-palette-grid" });

		this.plugin.settings.palette.forEach((hex, index) => {
			const assigned = COLOR_FUNCTIONS.find((f) => this.plugin.settings[f.key] === index);
			const item = grid.createDiv({ cls: "finition-palette-item" });

			new ColorComponent(item).setValue(hex).onChange(async (value) => {
				this.plugin.settings.palette[index] = value;
				await this.plugin.saveSettings();
				this.plugin.refreshAllEditors();
			});

			const dropdown = new DropdownComponent(item);
			dropdown.addOption("none", "—");
			COLOR_FUNCTIONS.forEach((f) => {
				dropdown.addOption(f.key, f.label);
			});
			dropdown.setValue(assigned ? assigned.key : "none");
			dropdown.onChange(async (value) => {
				if (value === "none") return; // retrait : réassigne la fonction à une autre couleur à la place
				const key = value as ColorFunctionKey;
				const previous = this.plugin.settings[key];
				for (const assigned of COLOR_FUNCTIONS) {
					if (assigned.key !== key && this.plugin.settings[assigned.key] === index) this.plugin.settings[assigned.key] = previous;
				}
				this.plugin.settings[key] = index;
				await this.plugin.saveSettings();
				this.plugin.refreshAllEditors();
				this.update(); // réaffiche pour mettre à jour les autres menus déroulants (fonction réassignée)
			});
		});

		new Setting(containerEl).addButton((button) =>
			button
				.setButtonText("Réinitialiser la palette")
				.setTooltip("Revenir aux 16 couleurs par défaut, en progression chromatique")
				.onClick(async () => {
					this.plugin.settings.palette = [...DEFAULT_PALETTE];
					await this.plugin.saveSettings();
					this.plugin.refreshAllEditors();
					this.update();
				})
		);
	}

	private sectionDefinition(name: string, aliases: string[], render: (container: HTMLElement) => void): SettingDefinitionRender {
		return { name, aliases, render: setting => {
			setting.setClass("finition-settings-section-host");
			setting.settingEl.empty();
			render(setting.settingEl);
		} };
	}

	getSettingDefinitions(): SettingDefinitionRender[] {
		return [
			...this.generalDefinitions(),
			this.sectionDefinition("Ponctuation", ["Apostrophes validées automatiquement", "Autres ponctuations validées automatiquement", "Validation", "Automatique"], container => this.displayPunctuation(container)),
			this.sectionDefinition("Corrections", ["Lexique", "Charger un lexique", ...(this.plugin.lexiconDictionaries?.options.map(option => option.name) ?? []), "Dictionnaire Finition", "Moteur d’analyse", "Neuronal", "Structure", "Tricolons", "Grammalecte", "Correcteur neuronal par défaut", "CamemBERT", "Charger un modèle neuronal", "Dictionnaire personnel", ...this.plugin.neuralModelOptions.map(option => option.name)], container => this.displayCorrections(container)),
			this.sectionDefinition("Corrections IA", ["Clé API Anthropic", "Clé API OpenAI", "Serveur local", "Modèle local", "Modèle Codex", "Claude code : connexion", "Claude code : chemin", "Claude code : modèle", "Claude code : effort de raisonnement", "Modèle par défaut", "Identifiant du modèle personnalisé", "Taille des tronçons (caractères)", "Prompt enregistré", "Prompt de révision", "Modèle pour ce prompt", "Identifiant du modèle pour ce prompt", "Enregistrer sous ce nom"], container => this.displayAICorrections(container)),
			this.sectionDefinition("Synonymes", ["Dictionnaire", "Finition", "Charger un dictionnaire", ...this.plugin.synonymDictionaryOptions.map(option => option.name)], container => this.displaySynonyms(container)),
			...dictionaryCommands.map(kind => this.sectionDefinition(dictionaryLabels[kind], ["Dictionnaire", "Charger un dictionnaire", ...(this.plugin.wordDictionaries?.options.filter(option => option.kind === kind).map(option => option.name) ?? [])], container => this.displayWordDictionary(container, kind))),
			this.sectionDefinition("Répétitions", ["Compteur des répétitions", "Nombre", "Pourcentage", "Empan de répétition (caractères)", "Longueur minimale d'un mot (caractères)", "Mots-outils"], container => this.displayRepetitions(container)),
			this.sectionDefinition("Cadence", ["Empan de cadence (caractères)", "Moteur de cadence"], container => this.displayCadence(container)),
			this.sectionDefinition("Monotonie", ["Longueur minimale d'une série (en phrases)", "Tolérance (% de la longueur de phrase)"], container => this.displayMonotony(container)),
			this.sectionDefinition("Palette", [], container => this.displayPalette(container)),
		];
	}

	update(): void {
		const { containerEl } = this;
		const scrollTop = containerEl.scrollTop;
		for (const details of Array.from(containerEl.querySelectorAll<HTMLDetailsElement>("details[data-section]"))) {
			const title = details.dataset.section!;
			if (details.open) this.openSections.add(title);
			else this.openSections.delete(title);
		}
		super.update();
		window.setTimeout(() => { containerEl.scrollTop = scrollTop; }, 0);
	}
}
