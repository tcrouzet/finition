
import { Platform } from "obsidian";
import { hasResponseText } from "./clean";
import { codexExecutable, findCodex as resolveCodex } from "./codex-executable";
export const findCodex = (configured="", extended=true): Promise<string|null> => Platform.isDesktop?resolveCodex(configured, extended):Promise.resolve(null);

export const CODEX_MODEL = "__codex__";
export interface CodexModel { value: string; label: string; efforts?: string[]; isDefault?: boolean; defaultEffort?: string }
export type CodexRpcObject = Record<string, unknown>;
export type CodexRpcId = string | number;
export interface CodexServerRequest { id: CodexRpcId; method: string; params: CodexRpcObject }
export interface CodexClientHandlers {
	notification: (method: string, params: CodexRpcObject) => void;
	request: (request: CodexServerRequest) => void;
	exit: (message: string) => void;
}
export interface CodexClientOptions {
	translate: (key: string, values?: Record<string, string | number>) => string;
	clientInfo: { name: string; title: string; version: string };
	desktopOnlyError: string;
	appServerArgs?: string[];
	configureThread?: (config: CodexRpcObject, files?: { url: string; token: string }) => CodexRpcObject;
}
export interface CodexConnectOptions { files?: { url: string; token: string }; environment?: Record<string, string> }
interface CodexLaunchOptions { executable?: string; signal?: AbortSignal }
interface CodexSessionOptions extends CodexLaunchOptions { system: string; model?: string; effort?: string; onModel?: (model: string) => void; onProgress?: (message: string) => void }
interface CodexCallOptions extends CodexSessionOptions { userText: string }
type CodexReply = { text: string | null; error: string | null };
export type CodexRevision = (chunk: string) => Promise<{ text: string; error: string | null }>;
type CodexTask = ({ kind: "models" } & CodexLaunchOptions) | ({ kind: "text" } & CodexCallOptions) | ({ kind: "session"; work: (revise: CodexRevision) => Promise<void> } & CodexSessionOptions);
interface CodexResult { text: string | null; error: string | null; models?: CodexModel[]; version?: string }
type ObjectValue = Record<string, unknown>;
const object = (value: unknown): ObjectValue => value !== null && typeof value === "object" && !Array.isArray(value) ? value as ObjectValue : {};
const cancellations = new Set<() => void>();

export class CodexClient {
	private child: import("child_process").ChildProcessWithoutNullStreams | null = null;
	private hostProcess: typeof import("process") | undefined;
	private buffer = "";
	private nextId = 0;
	private stopping = false;
	private closed = Promise.resolve();
	private threadConfig: CodexRpcObject = {};
	private version = "";
	private readonly handlers: CodexClientHandlers;
	private readonly options: CodexClientOptions;
	private readonly pending = new Map<number, { method: string; resolve: (result: CodexRpcObject) => void; reject: (error: Error) => void; timer: number }>();

	constructor(handlers: CodexClientHandlers, options: CodexClientOptions) { this.handlers = handlers; this.options = options; }

	async connect(executable: string, cwd: string, options: CodexConnectOptions = {}): Promise<string> {
		if (!Platform.isDesktop) throw new Error(this.options.desktopOnlyError);
		if (this.child) throw new Error(this.options.translate("aCodexConnectionIsAlreadyOpen"));
		this.stopping = false;
		this.buffer = "";
		this.version = this.options.translate("notProvided");
		this.threadConfig = {};
		const binary = await codexExecutable(executable);
		if (this.stopping) throw new Error(this.options.translate("codexConnectionClosed"));
		if (this.child) throw new Error(this.options.translate("aCodexConnectionIsAlreadyOpen"));
		const childProcess = await import("child_process");
		const process = this.hostProcess = await import("process");
		const child = childProcess.spawn(binary, ["app-server", "--listen", "stdio://", ...(this.options.appServerArgs ?? [])], {
			cwd, stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32",
			env: options.environment ? { ...process.env, ...options.environment } : process.env,
		});
		this.child = child;
		let stderr = "";
		child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-4000); });
		child.stdout.setEncoding("utf8").on("data", (chunk: string) => this.receive(chunk));
		child.stdin.on("error", error => this.fail(error));
		child.once("error", error => this.fail(error));
		child.once("close", code => { if (this.child === child) this.fail(new Error(this.options.translate("codexStoppedCode", { value1: code ?? "inconnu", value2: stderr.trim() }))); });
		try {
			const initialized = await this.request("initialize", { clientInfo: this.options.clientInfo, capabilities: { experimentalApi: false } });
			if (typeof initialized.userAgent !== "string" || !initialized.userAgent.trim()) throw new Error(this.options.translate("invalidCodexInitializationResponseMissingServerIdentification"));
			this.version = initialized.userAgent.match(/\b\d+\.\d+\.\d+(?:-[\da-zA-Z.-]+)?(?:\+[\da-zA-Z.-]+)?\b/)?.[0] ?? this.options.translate("notProvided");
			this.write({ method: "initialized" });
			const account = await this.request("account/read", { refreshToken: false });
			if (account.requiresOpenaiAuth === true && !account.account) throw new Error(this.options.translate("codexIsNotSignedInRunCodexLoginIn"));
			const { config } = await this.request("config/read", { cwd, includeLayers: false });
			if (config === null || typeof config !== "object" || Array.isArray(config)) throw new Error(this.options.translate("codexInvalidServerConfigurationUpdateCodexAndOrelius", { value1: this.version }));
			this.threadConfig = this.options.configureThread?.(object(config), options.files) ?? {};
			const models = await this.request("model/list", { limit: 1 });
			if (!Array.isArray(models.data)) throw new Error(this.options.translate("codexInvalidModelCatalogUpdateCodexAndOrelius", { value1: this.version }));
			return this.version;
		} catch (error) { await this.stop(); throw error; }
	}

	request(method: string, params: CodexRpcObject): Promise<CodexRpcObject> {
		if (method === "thread/start" || method === "thread/resume") params = { ...params, config: { ...object(params.config), ...this.threadConfig } };
		const id = ++this.nextId;
		return new Promise((resolve, reject) => {
			const timer = window.setTimeout(() => {
				this.pending.delete(id);
				const error = new Error(this.options.translate("codexIsNotRespondingToCheckItsAvailabilityThen", { value1: this.version, value2: method }));
				reject(error); this.fail(error);
			}, 30000);
			this.pending.set(id, { method, resolve, reject, timer });
			try { this.write({ id, method, params }); }
			catch (error) { window.clearTimeout(timer); this.pending.delete(id); reject(error instanceof Error ? error : new Error(String(error))); }
		});
	}

	respond(id: CodexRpcId, result: CodexRpcObject): void { this.write({ id, result }); }
	rejectRequest(id: CodexRpcId): void { this.write({ id, error: { code: -32601, message: this.options.translate("thisRequestIsNotSupportedByOrelius") } }); }

	stop(): Promise<void> {
		this.stopping = true;
		const child = this.child;
		this.child = null;
		this.rejectPending(new Error(this.options.translate("codexConnectionClosed")));
		const process = this.hostProcess;
		if (!child || !process) return this.closed;
		this.closed = child.pid && child.exitCode === null && child.signalCode === null ? new Promise<void>(resolve => { child.once("close", () => resolve()); }) : Promise.resolve();
		child.stdin.destroy();
		const signal = (name: "SIGTERM" | "SIGKILL") => {
			try { if (process.platform !== "win32" && child.pid) process.kill(-child.pid, name); else child.kill(name); }
			catch (error) { if (object(error).code !== "ESRCH") console.error(this.options.translate("oreliusUnableToStopTheProcess"), error); }
		};
		signal("SIGTERM");
		const fallback = window.setTimeout(() => signal("SIGKILL"), 1500);
		child.once("close", () => window.clearTimeout(fallback));
		return this.closed;
	}

	private write(message: CodexRpcObject): void {
		if (!this.child || this.child.stdin.destroyed) throw new Error(this.options.translate("codexIsNotConnected"));
		this.child.stdin.write(`${JSON.stringify(message)}\n`);
	}

	private receive(chunk: string): void {
		this.buffer += chunk;
		let end: number;
		while ((end = this.buffer.indexOf("\n")) >= 0) {
			const line = this.buffer.slice(0, end); this.buffer = this.buffer.slice(end + 1);
			if (!line.trim()) continue;
			if (line.length > 16 * 1024 * 1024) { this.fail(new Error(this.options.translate("codexResponseTooLarge"))); return; }
			try {
				const message = object(JSON.parse(line));
				if (typeof message.method === "string") {
					const params = object(message.params);
					if (typeof message.id === "number" || typeof message.id === "string") this.handlers.request({ id: message.id, method: message.method, params });
					else this.handlers.notification(message.method, params);
				} else if (typeof message.id === "number") {
					const pending = this.pending.get(message.id); if (!pending) continue;
					window.clearTimeout(pending.timer); this.pending.delete(message.id);
					if (message.error) {
						const error = object(message.error), detail = error.code === -32601 ? this.options.translate("featureUnavailable") : typeof error.message === "string" ? error.message : this.options.translate("codexError");
						const advice = typeof error.code === "number" && ([-32601, -32602].includes(error.code) || error.code === -32600 && /unknown (variant|method)|method not found/i.test(String(error.message))) ? this.options.translate("updateCodexOrOrelius") : "";
						pending.reject(new Error(this.options.translate("codex2", { value1: this.version, value2: pending.method, value3: detail, value4: advice })));
					} else pending.resolve(object(message.result));
				}
			} catch (error) { this.fail(new Error(this.options.translate("invalidCodexExchange", { value1: error instanceof Error ? error.message : String(error) }))); return; }
		}
		if (this.buffer.length > 16 * 1024 * 1024) this.fail(new Error(this.options.translate("codexResponseTooLarge")));
	}

	private rejectPending(error: Error): void { for (const pending of this.pending.values()) { window.clearTimeout(pending.timer); pending.reject(error); } this.pending.clear(); }
	private fail(error: Error): void { if (this.stopping) return; this.rejectPending(error); void this.stop(); this.handlers.exit(error.message); }
}

export function cancelCodex(): void { for (const cancel of cancellations) cancel(); }

export async function listCodexModels(executable = "", signal?: AbortSignal): Promise<CodexModel[]> {
	const result = await runCodex({ kind: "models", executable, signal });
	if (result.error || !result.models) throw new Error(result.error ?? "Liste des modèles Codex absente.");
	return result.models;
}

export async function testCodex(executable = "", signal?: AbortSignal): Promise<string> {
	const result = await runCodex({ kind: "models", executable, signal });
	if (result.error) throw new Error(result.error);
	if (!result.version) throw new Error("Codex : le serveur n’a pas fourni son identification. Mets Codex à jour.");
	return result.version;
}

export function callCodex(opts: CodexCallOptions): Promise<CodexResult> { return runCodex({ ...opts, kind: "text" }); }

export async function withCodexSession(opts: CodexSessionOptions, work: (revise: CodexRevision) => Promise<void>): Promise<void> {
	const result = await runCodex({ ...opts, kind: "session", work });
	if (result.error) throw new Error(result.error);
}

async function runCodex(opts: CodexTask): Promise<CodexResult> {
	if (!Platform.isDesktop) return { text: null, error: "Codex est disponible uniquement sur ordinateur." };
	const progress = (message: string): void => { if (opts.kind !== "models") opts.onProgress?.(message); };
	let hostProcess: typeof import("process") | undefined;
	let child: import("child_process").ChildProcessWithoutNullStreams | undefined;
	let buffer = "", threadId = "", answer = "";
	let turnId = "";
	const finishedTurns = new Set<string>();
	let nextId = 0, stopped = false;
	const pending = new Map<number, { resolve: (value: ObjectValue) => void; reject: (error: Error) => void }>();
	let complete: ((value: CodexReply) => void) | undefined;
	let failure: string | null = null;
	const fail = (message: string) => {
		stopped = true;
		failure = message;
		complete?.({ text: null, error: message });
		for (const request of pending.values()) request.reject(new Error(message));
		pending.clear();
	};
	const cancel = () => fail("Requête Codex annulée.");
	cancellations.add(cancel);
	opts.signal?.addEventListener("abort", cancel, { once: true });
	if (opts.signal?.aborted) cancel();
	const write = (value: ObjectValue) => {
		if (stopped || !child || child.stdin.destroyed) throw new Error("Connexion Codex fermée.");
		child.stdin.write(`${JSON.stringify(value)}\n`);
	};
	const request = (method: string, params: ObjectValue): Promise<ObjectValue> => new Promise((resolve, reject) => {
		const id = ++nextId;
		pending.set(id, { resolve, reject });
		try { write({ id, method, params }); }
		catch (error) { pending.delete(id); reject(error instanceof Error ? error : new Error(String(error))); }
	});
	try {
		progress("Connexion à Codex…");
		const childProcess = await import("child_process");
		const os = await import("os");
		const process = hostProcess = await import("process");
		if (stopped) return { text: null, error: failure };
		const executable = await findCodex(opts.executable);
		if (stopped) return { text: null, error: failure };
		if (!executable) throw new Error("Codex introuvable. Installe Codex CLI et connecte-le avant de réessayer.");
		// Les outils et intégrations ne sont pas nécessaires à une réponse éditoriale.
		const disabled = ["apps", "plugins", "hooks", "multi_agent", "multi_agent_v2", "shell_tool", "unified_exec", "code_mode", "code_mode_host", "computer_use", "browser_use", "image_generation", "view_image"];
		const binary = await codexExecutable(executable);
		if (stopped) return { text: null, error: failure };
		child = childProcess.spawn(binary, ["app-server", "--listen", "stdio://", "-c", "notify=[]", "-c", "project_doc_max_bytes=0", ...disabled.flatMap(feature => ["--disable", feature])], {
			cwd: os.tmpdir(), stdio: ["pipe", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32",
		});
		child.once("error", error => fail(`Impossible de lancer Codex : ${error.message}`));
		child.once("close", () => { if (!stopped) fail("La connexion Codex s’est arrêtée avant la fin de la réponse."); });
		child.stdin.on("error", error => fail(`Connexion Codex : ${error.message}`));
		child.stderr.resume();
		child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
			buffer += chunk;
			if (buffer.length > 4 * 1024 * 1024) { fail("Réponse Codex trop volumineuse."); return; }
			let end: number;
			while ((end = buffer.indexOf("\n")) >= 0) {
				const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
				if (!line.trim()) continue;
				try {
					const message = object(JSON.parse(line)), params = object(message.params);
					if (typeof message.method === "string") {
						if (stopped) continue;
						if (message.id !== undefined) { fail("Codex a demandé un outil ou une autorisation au lieu de répondre. Requête arrêtée."); return; }
						if (params.threadId !== threadId || !threadId || !complete) continue;
						const eventTurn = message.method.startsWith("turn/") ? object(params.turn).id : params.turnId;
						if (typeof eventTurn === "string") {
							if (finishedTurns.has(eventTurn) || turnId && eventTurn !== turnId) continue;
							turnId = eventTurn;
						}
						if (message.method === "item/started" || message.method === "item/completed") {
							const item = object(params.item);
							if (item.type === "reasoning" && message.method === "item/started") progress("Codex réfléchit…");
							else if (item.type === "agentMessage" && item.phase === "commentary" && message.method === "item/completed" && typeof item.text === "string" && item.text.trim()) progress(item.text.trim());
							else if (item.type === "agentMessage" && item.phase !== "commentary" && message.method === "item/started") progress("Rédaction de la note…");
							if (item.type === "agentMessage" && message.method === "item/completed" && item.phase !== "commentary" && typeof item.text === "string") answer = item.text;
							else if (item.type !== "agentMessage" && item.type !== "userMessage" && item.type !== "reasoning" && item.type !== "contextCompaction") { fail("Codex a tenté d’utiliser un outil. Requête arrêtée."); return; }
						} else if (message.method === "error" && params.willRetry === true) {
							progress("Codex reprend le travail…");
						} else if (message.method === "turn/completed") {
							const turn = object(params.turn);
							if (turn.status !== "completed") fail(typeof object(turn.error).message === "string" ? String(object(turn.error).message) : "Réponse Codex interrompue ou en échec.");
							else if (!hasResponseText(answer)) fail("Codex n’a renvoyé aucun texte.");
							else { if (turnId) finishedTurns.add(turnId); complete({ text: answer, error: null }); complete = undefined; }
						}
					} else if (typeof message.id === "number") {
						const response = pending.get(message.id);
						if (!response) continue;
						pending.delete(message.id);
						if (message.error) {
							const detail = object(message.error).message;
							response.reject(new Error(typeof detail === "string" ? detail : "Erreur Codex."));
						} else response.resolve(object(message.result));
					}
				} catch { fail("Réponse Codex invalide."); }
			}
		});
		const server = await request("initialize", { clientInfo: { name: "obsidian-toolbox", title: "Obsidian Toolbox", version: "1.0.0" } });
		write({ method: "initialized" });
		const account = await request("account/read", { refreshToken: false });
		if (account.requiresOpenaiAuth === true && !account.account) throw new Error("Codex n’est pas connecté. Lance « codex login » dans le terminal, puis réessaie.");
		if (opts.kind === "models") {
			const models = new Map<string, CodexModel>(), cursors = new Set<string>();
			let cursor: string | null = null;
			do {
				if (cursor && cursors.has(cursor)) throw new Error("Pagination des modèles Codex invalide.");
				if (cursor) cursors.add(cursor);
				const page: ObjectValue = await request("model/list", { limit: 100, includeHidden: false, cursor });
				if (!Array.isArray(page.data) || (page.nextCursor != null && typeof page.nextCursor !== "string")) throw new Error("Liste des modèles Codex invalide.");
				for (const entry of page.data) {
					const model = object(entry);
					if (model.hidden === true) continue;
					if (typeof model.model !== "string" || !model.model.trim() || model.model.length > 200 || typeof model.displayName !== "string" || !model.displayName.trim() || model.displayName.length > 200) throw new Error("Modèle Codex invalide.");
					const efforts = model.supportedReasoningEfforts;
					if (efforts !== undefined && !Array.isArray(efforts)) throw new Error("Efforts de raisonnement Codex invalides.");
					const values = Array.isArray(efforts) ? efforts.map((entry: unknown) => {
						const value = object(entry).reasoningEffort;
						if (typeof value !== "string" || !/^[a-z][a-z0-9_-]{0,31}$/u.test(value)) throw new Error("Effort de raisonnement Codex invalide.");
						return value;
					}) : undefined;
					const defaultEffort = model.defaultReasoningEffort;
					if (defaultEffort !== undefined && (typeof defaultEffort !== "string" || !values?.includes(defaultEffort))) throw new Error("Niveau par défaut Codex invalide.");
					models.set(model.model, { value: model.model, label: model.displayName, ...(values?.length ? { efforts: [...new Set(values)] } : {}), ...(model.isDefault === true ? { isDefault: true } : {}), ...(typeof defaultEffort === "string" ? { defaultEffort } : {}) });
				}
				cursor = typeof page.nextCursor === "string" ? page.nextCursor : null;
			} while (cursor);
			const version = typeof server.userAgent === "string" ? server.userAgent.match(/\b\d+\.\d+\.\d+(?:-[\da-zA-Z.-]+)?(?:\+[\da-zA-Z.-]+)?\b/u)?.[0] : undefined;
			return { text: null, error: null, models: [...models.values()], version };
		}
		const { config } = await request("config/read", { cwd: os.tmpdir(), includeLayers: false });
		if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("Configuration Codex incompatible. Mets Codex à jour.");
		const thread = await request("thread/start", {
			...(opts.model?.trim() ? { model: opts.model.trim() } : {}),
			cwd: os.tmpdir(), ephemeral: true, approvalPolicy: "never", sandbox: "read-only", baseInstructions: opts.system,
			developerInstructions: "Réponds uniquement avec le texte demandé, sans outils ni accès aux fichiers." + (opts.kind === "session" ? " Chaque message contient un nouveau tronçon : réponds uniquement avec ce tronçon, sans répéter les précédents." : ""),
			config: { project_doc_max_bytes: 0, web_search: "disabled", ...(opts.effort ? { model_reasoning_effort: opts.effort } : {}), mcp_servers: Object.fromEntries(Object.keys(object(object(config).mcp_servers)).map(name => [name, { enabled: false }])) },
		});
		threadId = typeof object(thread.thread).id === "string" ? String(object(thread.thread).id) : "";
		if (!threadId || object(thread.sandbox).type !== "readOnly" || thread.approvalPolicy !== "never" || object(thread.thread).ephemeral !== true) throw new Error("Codex n’a pas appliqué les restrictions demandées. Requête arrêtée.");
		if (typeof thread.model === "string" && thread.model.trim()) opts.onModel?.(thread.model);
		const runTurn = async (userText: string): Promise<CodexReply> => {
			if (stopped) return { text: null, error: failure };
			if (complete) throw new Error("Une requête Codex est déjà en cours.");
			answer = "";
			turnId = "";
			const completed = new Promise<CodexReply>(resolve => { complete = resolve; });
			try {
				progress("Codex travaille…");
				await request("turn/start", { threadId, input: [{ type: "text", text: userText, text_elements: [] }], ...(opts.effort ? { effort: opts.effort } : {}), sandboxPolicy: { type: "readOnly", networkAccess: false } });
				return await completed;
			} finally { complete = undefined; }
		};
		if (opts.kind === "text") return await runTurn(opts.userText);
		await opts.work(async chunk => codexRevision(chunk, await runTurn(chunk)));
		return { text: null, error: failure };
	} catch (error) {
		return { text: null, error: `Codex : ${error instanceof Error ? error.message : String(error)}` };
	} finally {
		stopped = true;
		cancellations.delete(cancel);
		opts.signal?.removeEventListener("abort", cancel);
		if (child && hostProcess && child.exitCode === null && child.signalCode === null) {
			const process = hostProcess;
			child.stdin.destroy();
			const running = child;
			const kill = (signal: "SIGTERM" | "SIGKILL") => {
				try { if (process.platform !== "win32" && running.pid) process.kill(-running.pid, signal); else running.kill(signal); }
				catch { /* Le processus peut déjà être arrêté. */ }
			};
			const fallback = window.setTimeout(() => kill("SIGKILL"), 1500);
			running.once("close", () => window.clearTimeout(fallback));
			kill("SIGTERM");
		}
	}
}

function codexRevision(chunk: string, result: CodexReply): { text: string; error: string | null } {
	return result.text && result.text.length >= 0.8 * chunk.length
		? { text: result.text, error: null }
		: { text: chunk, error: result.error ?? "Réponse Codex trop courte par rapport au texte d’origine." };
}

export async function reviseChunkWithCodex(chunk: string, system: string, opts?: Omit<CodexSessionOptions, "system">): Promise<{ text: string; error: string | null }> {
	return codexRevision(chunk, await callCodex({ system, userText: chunk, ...opts }));
}
