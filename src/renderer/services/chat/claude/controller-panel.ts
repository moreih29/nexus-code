import { ipcCallResult, unwrapIpcResult } from "../../../ipc/client";
import { wantPlanUsage } from "../plan-usage";
import type { CommandCard } from "../store";
import { attachToTab } from "../tab-core";
import { backgroundIdOf, sandboxOn } from "./command-data";
import {
  configUsageOf,
  LISTED_KEYS_STORAGE,
  type ListedKey,
  parseConfigUsage,
  savedListedKeys,
  withListedKeys,
} from "./config";
import { ChatControllerLive } from "./controller-live";
import {
  CLAUDE_NOT_RUNNING,
  COMMAND_DONE_MS,
  CONTEXT_RETRY_MS,
  CONTROL_TIMEOUT_MS,
  GOAL_STOP_MS,
  listedConfigKeys,
  log,
  MCP_EMPTY_ASKS,
  MCP_EMPTY_RETRY_MS,
  nextRequestId,
  openSignInPage,
  PANEL_REQUESTS,
  type PanelPart,
  profileArg,
  SIDE_QUESTION_TIMEOUT_MS,
  signInPageOf,
  userMessageOf,
} from "./controller-support";
import { transcriptGoal } from "./history";
import { endGoal } from "./stream-model";
import { usageSkipsBehaviors } from "./versions";

export abstract class ChatControllerPanel extends ChatControllerLive {
  protected askPanel(part: PanelPart, subtype: string): void {
    if (!this.lineCanAsk()) return;
    this.request(subtype, this.panelParams(part))
      .then((body) => {
        const none = part === "mcp" && Array.isArray(body.mcpServers) && !body.mcpServers.length;
        if (!none || this.mcpEmptyAsks >= MCP_EMPTY_ASKS) return;
        this.mcpEmptyAsks += 1;
        setTimeout(() => this.askPanel(part, subtype), MCP_EMPTY_RETRY_MS);
      })
      .catch(() => {});
  }

  refreshUsageLine(): void {
    if (!this.lineCanAsk()) return;
    void this.initializing
      .catch(() => {})
      .then(() => {
        this.refreshContext();
        void wantPlanUsage(this.usageKey());
      });
  }

  protected lineCanAsk(): boolean {
    const { phase, model } = this.state;
    return !this.disposed && phase === "ready" && model.process === "running";
  }

  protected panelParams(part: PanelPart): Record<string, unknown> {
    const version = this.state.version ?? this.state.model.version;
    return part === "usage" && usageSkipsBehaviors(version) ? { skip_behaviors: true } : {};
  }

  protected refreshContext(retry = true): void {
    if (!this.lineCanAsk() || !this.supports(PANEL_REQUESTS.context)) return;
    this.contextAsks += 1;
    this.request(PANEL_REQUESTS.context, {}).then(
      () => {
        this.contextAsks -= 1;
      },
      () => {
        this.contextAsks -= 1;
        if (retry) setTimeout(() => this.refreshContext(false), CONTEXT_RETRY_MS);
      },
    );
  }

  protected askContextBase(): void {
    if (this.contextBaseAsked || this.contextAsks > 0) return;
    if (this.state.model.contextUsage !== undefined) return;
    if (!this.lineCanAsk() || !this.supports(PANEL_REQUESTS.context)) return;
    this.contextBaseAsked = true;
    this.refreshContext();
  }

  async mcpReconnect(serverName: string): Promise<void> {
    try {
      await this.request("mcp_reconnect", { serverName });
    } finally {
      this.refreshPanel(["mcp"]);
    }
  }

  async mcpAuthenticate(serverName: string): Promise<void> {
    if (this.state.mcpSignIn) this.cancelMcpSignIn();
    const { id, redirectUri } = unwrapIpcResult(await ipcCallResult("chat", "oauthListen", {}));
    try {
      const page = signInPageOf(
        await this.request("mcp_authenticate", { serverName, redirectUri }),
      );
      const authUrl = page.authUrl;
      if (!authUrl) {
        void ipcCallResult("chat", "oauthCancel", { id });
        await this.request("mcp_reconnect", { serverName });
        return;
      }
      if (!page.back) {
        void ipcCallResult("chat", "oauthCancel", { id });
        openSignInPage(authUrl);
        return;
      }
      const back = ipcCallResult("chat", "oauthWait", { id });
      this.update((prev) => ({ ...prev, mcpSignIn: { serverName, authUrl, callbackId: id } }));
      openSignInPage(authUrl);
      const url = unwrapIpcResult(await back).url;
      if (url === null) return;
      await this.request("mcp_oauth_callback_url", { serverName, callbackUrl: url });
      await this.request("mcp_reconnect", { serverName });
    } catch (err) {
      void ipcCallResult("chat", "oauthCancel", { id });
      throw err;
    } finally {
      this.update((prev) =>
        prev.mcpSignIn?.callbackId === id ? { ...prev, mcpSignIn: undefined } : prev,
      );
      this.refreshPanel(["mcp"]);
    }
  }

  async mcpSignInFor(
    serverName: string,
    redirectUri: string,
  ): Promise<{ authUrl?: string; back: boolean }> {
    const page = signInPageOf(await this.request("mcp_authenticate", { serverName, redirectUri }));
    if (page.authUrl) return page;
    try {
      await this.request("mcp_reconnect", { serverName });
    } finally {
      this.refreshPanel(["mcp"]);
    }
    return { back: false };
  }

  async mcpSignedIn(serverName: string, callbackUrl: string): Promise<void> {
    try {
      await this.request("mcp_oauth_callback_url", { serverName, callbackUrl });
      await this.request("mcp_reconnect", { serverName });
    } finally {
      this.refreshPanel(["mcp"]);
    }
  }

  reopenMcpSignIn(): void {
    const signIn = this.state.mcpSignIn;
    if (signIn) openSignInPage(signIn.authUrl);
  }

  cancelMcpSignIn(): void {
    const signIn = this.state.mcpSignIn;
    if (!signIn) return;
    void ipcCallResult("chat", "oauthCancel", { id: signIn.callbackId });
    this.update((prev) => ({ ...prev, mcpSignIn: undefined }));
  }

  async askAside(question: string): Promise<string | null> {
    await this.settled();
    const body = await this.request("side_question", { question }, SIDE_QUESTION_TIMEOUT_MS);
    return typeof body.response === "string" ? body.response : null;
  }

  async applyFlags(settings: Record<string, unknown>): Promise<void> {
    await this.settled();
    await this.request("apply_flag_settings", { settings });
    this.flags = { ...this.flags, ...settings };
  }

  addedDirectories(): string[] {
    const permissions = this.flags.permissions as { additionalDirectories?: string[] } | undefined;
    return permissions?.additionalDirectories ?? [];
  }

  async backgroundTool(toolUseId: string): Promise<void> {
    await this.request("background_tasks", { tool_use_id: toolUseId });
  }

  async sendToBackground(prompt: string): Promise<string> {
    const { workspaceId, tabId, cwd } = this.target;
    const { model } = this.state;
    if (model.running) throw new Error("a turn is running");
    const sessionId = this.sessionId;
    if (!sessionId && !prompt) throw new Error("the tab has no conversation yet");
    if (model.process === "running") {
      await ipcCallResult("chat", "stop", { workspaceId, tabId });
    }
    const run = unwrapIpcResult(
      await ipcCallResult("chat", "cli", {
        workspaceId,
        cwd,
        ...profileArg(this.target.profileId),
        command: {
          kind: "background",
          ...(sessionId ? { sessionId } : {}),
          ...(model.model ? { model: model.model } : {}),
          ...(prompt ? { prompt } : {}),
        },
      }),
    );
    const id = backgroundIdOf(run.stdout);
    if (!id) {
      throw new Error(run.stderr.trim() || run.stdout.trim() || "claude --bg did not start");
    }
    return id;
  }

  async reloadPlugins(): Promise<void> {
    if (this.state.model.process !== "running" || !this.supports("reload_plugins")) return;
    await this.request("reload_plugins", {});
  }

  protected async settled(): Promise<void> {
    if (!(await this.ensureRunning())) throw new Error(CLAUDE_NOT_RUNNING);
    await this.initializing;
  }

  async cliSandbox() {
    if (this.state.phase !== "ready" || this.state.model.process !== "running") return null;
    const settings = await this.request("get_settings", {});
    return { agent: "claude" as const, enabled: sandboxOn(settings) };
  }

  async ask(subtype: string): Promise<Record<string, unknown>> {
    await this.settled();
    return this.request(subtype, {});
  }

  async readConfig(): Promise<{
    effective: Record<string, unknown>;
    global: Record<string, unknown>;
    model?: string;
  }> {
    const [settings, global] = await Promise.all([
      this.ask("get_settings"),
      ipcCallResult("chat", "claudeConfig", {
        workspaceId: this.target.workspaceId,
        ...profileArg(this.target.profileId),
      })
        .then((result) => unwrapIpcResult(result).values)
        .catch((err: Error) => {
          log.warn(`Claude Code's global config not read: ${err.message}`);
          return {};
        }),
    ]);
    const effective = settings.effective;
    const applied = settings.applied as { model?: unknown } | undefined;
    return {
      effective:
        typeof effective === "object" && effective !== null
          ? (effective as Record<string, unknown>)
          : {},
      global,
      model: typeof applied?.model === "string" ? applied.model : undefined,
    };
  }

  cliVersion(): string {
    return this.state.version ?? this.state.model.version ?? "";
  }

  protected configKeysPlace(): { place: string; version: string } {
    const { workspaceId, profileId } = this.target;
    return {
      place: [workspaceId, profileId ?? ""].join("\n"),
      version: this.cliVersion(),
    };
  }

  savedConfigKeys(): ListedKey[] | null {
    const { place, version } = this.configKeysPlace();
    try {
      return savedListedKeys(localStorage.getItem(LISTED_KEYS_STORAGE), place, version);
    } catch {
      return null;
    }
  }

  listConfigKeys(): Promise<ListedKey[] | null> {
    const { workspaceId, cwd, profileId } = this.target;
    const { place, version } = this.configKeysPlace();
    const key = [place, version].join("\n");
    let listed = listedConfigKeys.get(key);
    if (!listed) {
      listed = ipcCallResult("chat", "cli", {
        workspaceId,
        cwd,
        ...profileArg(profileId),
        command: { kind: "configUsage" },
      })
        .then((result) => {
          const keys = parseConfigUsage(configUsageOf(unwrapIpcResult(result).stdout));
          if (keys.length === 0) throw new Error("no keys in its answer");
          if (version) {
            try {
              const saved = localStorage.getItem(LISTED_KEYS_STORAGE);
              localStorage.setItem(
                LISTED_KEYS_STORAGE,
                withListedKeys(saved, place, version, keys),
              );
            } catch (err) {
              log.warn(`/config's keys not kept: ${(err as Error).message}`);
            }
          }
          return keys;
        })
        .catch((err: Error) => {
          log.warn(`/config's keys not listed: ${err.message}`);
          listedConfigKeys.delete(key);
          return null;
        });
      listedConfigKeys.set(key, listed);
    }
    return listed;
  }

  async applyConfig(
    messages: readonly string[],
    after: { model?: string; effort?: string } = {},
  ): Promise<void> {
    await this.sendCommands(messages, true);
    if (after.model) await this.setModel(after.model);
    if (after.effort) {
      await this.request("update_settings", {
        source: "userSettings",
        settings: { effortLevel: after.effort },
      });
      await this.setEffort(after.effort);
    }
  }

  async sendCommands(texts: readonly string[], waitForLast = false): Promise<void> {
    for (const [index, text] of texts.entries()) {
      if (!(await this.ensureRunning())) throw new Error(CLAUDE_NOT_RUNNING);
      await this.initializing;
      await this.refreshFreshInstructions();
      const message = userMessageOf(text, []);
      await this.write(message);
      if (waitForLast || index < texts.length - 1) {
        await this.commandDone(message.uuid as string);
      }
    }
  }

  protected async commandDone(uuid: string): Promise<void> {
    const deadline = Date.now() + COMMAND_DONE_MS;
    while (!this.disposed && Date.now() < deadline) {
      this.flushNow();
      const { running, items } = this.state.model;
      if (!running && items.some((item) => item.kind === "user" && item.sentUuid === uuid)) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  protected async syncGoal(latestPage = false): Promise<void> {
    const sessionId = this.state.model.sessionId ?? this.sessionId;
    if (this.disposed || this.state.model.goal?.status !== "active" || !sessionId) return;
    try {
      const result = unwrapIpcResult(
        await ipcCallResult("chat", latestPage ? "transcriptPage" : "transcript", {
          workspaceId: this.target.workspaceId,
          sessionId,
          ...profileArg(this.target.profileId),
        }),
      );
      const told = result.found ? transcriptGoal(result.lines) : undefined;
      if (!told || told.status === "active") return;
      this.update((prev) => {
        const model = endGoal(prev.model, told);
        return model === prev.model ? prev : { ...prev, model };
      });
    } catch (err) {
      log.warn(`goal of ${sessionId} not read: ${(err as Error).message}`);
    }
  }

  async clearGoal(): Promise<void> {
    if (this.state.model.running) {
      await this.interrupt().catch(() => {});
      const deadline = Date.now() + GOAL_STOP_MS;
      while (!this.disposed && this.state.model.running && Date.now() < deadline) {
        this.flushNow();
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    await this.sendCommands(["/goal clear"], true);
  }

  showCard(card: Omit<CommandCard, "id">): string {
    const id = nextRequestId();
    this.update((prev) => ({ ...prev, card: { ...card, id } }));
    return id;
  }

  updateCard(id: string, patch: Partial<Omit<CommandCard, "id">>): void {
    this.update((prev) =>
      prev.card?.id === id ? { ...prev, card: { ...prev.card, ...patch } } : prev,
    );
  }

  closeCard(): void {
    this.update((prev) => (prev.card ? { ...prev, card: undefined } : prev));
  }

  async mcpToggle(serverName: string, enabled: boolean): Promise<void> {
    try {
      await this.request("mcp_toggle", { serverName, enabled });
    } finally {
      this.refreshPanel(["mcp"]);
    }
  }

  async fileSuggestions(query: string): Promise<string[]> {
    const { phase, model } = this.state;
    if (phase !== "ready" || model.process !== "running") return [];
    if (!this.supports("file_suggestions")) return [];
    const body = await this.request("file_suggestions", { query });
    if (!Array.isArray(body.suggestions)) return [];
    return body.suggestions.flatMap((raw) => {
      const path = (raw as { path?: unknown } | null)?.path;
      return typeof path === "string" && path ? [path] : [];
    });
  }

  attach(name: string, data: string): Promise<string> {
    return attachToTab(this.target, name, data);
  }

  setRemoteControl(enabled?: boolean): Promise<{ enabled: boolean; url?: string }> {
    const deadline = performance.now() + 45_000;
    const change = this.remoteControlChange.then(async () => {
      const left = deadline - performance.now();
      if (left <= 0) throw new Error("Remote Control was not changed in time");
      this.flushNow();
      const next = enabled ?? this.state.model.remoteControl?.enabled !== true;
      const answer = await this.request(
        "remote_control",
        { enabled: next },
        Math.min(CONTROL_TIMEOUT_MS, left),
      );
      const url = next && typeof answer.session_url === "string" ? answer.session_url : undefined;
      this.update((state) => ({
        ...state,
        model: { ...state.model, remoteControl: { enabled: next, sessionUrl: url } },
      }));
      if (next) this.retellName();
      return { enabled: next, ...(url ? { url } : {}) };
    });
    this.remoteControlChange = change.catch(() => {});
    return change;
  }
}
