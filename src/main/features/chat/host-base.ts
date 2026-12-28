import { connectionKeyTarget } from "../../../shared/agent-profiles/connection";
import {
  agentEnvValue,
  mergeAgentEnv,
  profileDirectory,
  profileVariables,
} from "../../../shared/agent-profiles/env";
import {
  type AgentProfile,
  defaultProfileId,
  PROFILE_DIR_ENV,
  SHAREABLE,
} from "../../../shared/agent-profiles/profiles";
import type { ChatAgent } from "../../../shared/sessions/task-agent";
import type { AgentChannel } from "../../infra/agent/channel";
import { editClaudeSettings } from "../agent-profiles/behavior";
import { claudeConnectionEnv } from "../agent-profiles/connection-launch";
import {
  AgentProfileSelectionError,
  type ChatHostOptions,
  COMMAND_REPLY_TIMEOUT_MS,
  COMMAND_TIMEOUT_MS,
  log,
  type PreparedLaunch,
  type PrintRunReader,
  type Subscription,
  type TabIntent,
  VERSION_TIMEOUT_MS,
  type WorkspaceChatClose,
} from "./host-support";
import { type ClaudeCommand, claudeCommandArgs, parseClaudeVersion } from "./launch";
import { OAuthCallbacks } from "./oauth-callback";

const SETTINGS_WRITE_TRIES = 3;

export abstract class ChatHostBase {
  readonly oauth = new OAuthCallbacks();

  protected readonly subscriptions = new Map<string, Subscription>();

  protected readonly tabIntents = new Map<string, TabIntent>();

  protected readonly claudeInstructions = new Map<
    string,
    { profileId?: string; instructions?: string }
  >();

  protected readonly claudeInstructionUpdates = new Map<
    string,
    { launch: string; sessionId?: string; digest: string | null }
  >();

  protected readonly codexProfiles = new Map<string, string>();

  protected readonly promptFiles = new Map<string, string>();

  protected readonly promptStarting = new Set<string>();

  protected readonly closingTabs = new Map<string, Promise<unknown>>();

  protected readonly printRunReaders = new Map<string, PrintRunReader>();

  protected readonly workspaces = new Set<string>();

  protected readonly attachRoots = new WeakMap<AgentChannel, Promise<string | null | undefined>>();

  protected readonly disposeProviderReady: () => void;

  protected disposed = false;

  constructor(protected readonly options: ChatHostOptions) {
    this.disposeProviderReady = options.workspaceManager.onProviderReady((workspaceId) => {
      if (!this.workspaces.has(workspaceId)) return;
      void this.options.workspaceManager
        .tryGetAgentChannel(workspaceId)
        .then(async (channel) => {
          if (!channel) return;
          await channel.ready;
          await this.options.workspaceManager.getSpawnHookInfo(workspaceId, channel);
          if (this.disposed || !this.workspaces.has(workspaceId)) return;
          this.subscribe(workspaceId, channel);
          this.options.broadcast("resync", { workspaceId });
        })
        .catch((err: unknown) => {
          log.warn(`resubscribe failed for ${workspaceId}: ${(err as Error).message}`);
        });
    });
  }

  async call(method: "stop" | "close" | "replay" | "attach", args: unknown): Promise<unknown> {
    const { workspaceId, tabId } = args as { workspaceId: string; tabId: string };
    if (method === "close") return this.closeTab(workspaceId, tabId);
    return (await this.channelFor(workspaceId)).call(`chat.${method}`, args);
  }

  async claudeConfig(workspaceId: string, profileId?: string): Promise<unknown> {
    const config = this.configDir(workspaceId, profileId);
    const channel = await this.channelFor(workspaceId);
    return channel.call("chat.claudeConfig", config);
  }

  async setClaudePermissionMode(
    workspaceId: string,
    mode: string,
    profileId?: string,
  ): Promise<void> {
    const config = this.configDir(workspaceId, profileId);
    const channel = await this.channelFor(workspaceId);
    for (let tries = 0; tries < SETTINGS_WRITE_TRIES; tries++) {
      const { text } = await channel.call<{ text: string | null }>("chat.claudeSettings", config);
      const next = editClaudeSettings(text ?? "", { permissionMode: mode });
      if (next === text) return;
      const { saved } = await channel.call<{ saved: boolean }>("chat.writeClaudeSettings", {
        ...config,
        before: text,
        text: next,
      });
      if (saved) return;
    }
    throw new Error("its settings file keeps changing");
  }

  async cli(
    workspaceId: string,
    cwd: string,
    command: ClaudeCommand,
    profileId?: string,
  ): Promise<{ code: number; stdout: string; stderr: string; timedOut?: boolean }> {
    const profile = this.profile("claude", profileId);
    const channel = await this.channelFor(workspaceId);
    const windows = this.windowsHost(workspaceId);
    const env = await this.commandEnv(channel, profile, windows);
    const found = await this.findBinary(channel, "claude", cwd, env, windows);
    if (!found.path) throw new Error("claude was not found on the PATH");
    return channel.call(
      "chat.exec",
      {
        cwd,
        program: found.path,
        args: claudeCommandArgs(command, cwd),
        env: mergeAgentEnv(windows, found.envPath ? { PATH: found.envPath } : {}, env),
        timeoutMs: COMMAND_TIMEOUT_MS,
      },
      { timeoutMs: COMMAND_REPLY_TIMEOUT_MS },
    );
  }

  async sessions(workspaceId: string, cwd: string, profileId?: string): Promise<unknown> {
    const config = this.configDir(workspaceId, profileId);
    const channel = await this.channelFor(workspaceId);
    return channel.call("chat.sessions", { cwd, ...config });
  }

  async deleteSession(
    workspaceId: string,
    cwd: string,
    sessionId: string,
    profileId?: string,
  ): Promise<unknown> {
    const config = this.configDir(workspaceId, profileId);
    const channel = await this.channelFor(workspaceId);
    return channel.call("chat.deleteSession", {
      cwd,
      sessionId,
      ...config,
    });
  }

  async fileSizes(workspaceId: string, paths: readonly string[]): Promise<unknown> {
    const channel = await this.channelFor(workspaceId);
    return channel.call("chat.fileSizes", { paths });
  }

  protected windowsHost(workspaceId: string): boolean {
    return (
      (process.platform === "win32" || this.options.windowsAgentFiles !== undefined) &&
      this.options.workspaceManager.isLocal?.(workspaceId) === true
    );
  }

  protected findBinary(
    channel: AgentChannel,
    agent: ChatAgent,
    cwd: string,
    env: Record<string, string>,
    windows: boolean,
  ): Promise<{ path: string; envPath?: string }> {
    const searchPath = agentEnvValue(env, "PATH", windows);
    return channel.call("lsp.findBinary", {
      name: agent,
      dir: cwd,
      ...(searchPath ? { searchPath } : {}),
    });
  }

  protected async probeVersion(
    channel: AgentChannel,
    agent: ChatAgent,
    cwd: string,
    program: string,
    env: Record<string, string>,
  ): Promise<string | null> {
    try {
      const run = await channel.call<{ code: number; stdout: string }>("chat.exec", {
        cwd,
        program,
        args: ["--version"],
        env,
        timeoutMs: VERSION_TIMEOUT_MS,
      });
      return run.code === 0 ? parseClaudeVersion(run.stdout) : null;
    } catch (error) {
      log.warn(`${agent} --version failed: ${(error as Error).message}`);
      return null;
    }
  }

  protected profile(agent: ChatAgent, profileId: string | undefined): AgentProfile {
    const id = profileId ?? defaultProfileId(agent);
    const profile = this.options.profile?.(id);
    if (profile?.agent === agent) return profile;
    if (!profile && id === defaultProfileId(agent)) {
      return { id, agent, dir: "", name: "", color: "" };
    }
    const error = new AgentProfileSelectionError(
      profile || id === defaultProfileId(agent === "claude" ? "codex" : "claude")
        ? `Profile ${id} does not belong to ${agent}`
        : `Profile ${id} was not found`,
    );
    log.warn(error.message);
    throw error;
  }

  protected instructionProfile(agent: ChatAgent, profileId: string | undefined): AgentProfile {
    const id = profileId ?? defaultProfileId(agent);
    const profile = this.options.profile?.(id);
    return profile?.agent === agent ? profile : { id, agent, dir: "", name: "", color: "" };
  }

  protected profileDir(
    workspaceId: string,
    agent: ChatAgent,
    profileId: string | undefined,
  ): string {
    return profileDirectory(this.profile(agent, profileId), this.windowsHost(workspaceId));
  }

  protected profileDirs(workspaceId: string, agent: ChatAgent): string[] {
    const windows = this.windowsHost(workspaceId);
    const listed = (this.options.profiles?.() ?? []).filter((profile) => profile.agent === agent);
    const profiles = listed.length > 0 ? listed : [this.instructionProfile(agent, undefined)];
    return [...new Set(profiles.map((profile) => profileDirectory(profile, windows)))];
  }

  protected configDir(workspaceId: string, profileId: string | undefined): { configDir?: string } {
    const configDir = this.profileDir(workspaceId, "claude", profileId);
    return configDir ? { configDir } : {};
  }

  async terminalProfileEnv(
    workspaceId: string,
    profileId: string | undefined,
    defaultAgent: ChatAgent = "claude",
  ): Promise<Record<string, string> | null> {
    const profile =
      profileId === undefined
        ? this.profile(defaultAgent, undefined)
        : this.options.profile?.(profileId);
    if (!profile) {
      log.warn(`Profile ${profileId} was not found for terminal spawn`);
      return null;
    }
    const channel = await this.options.workspaceManager.getAgentChannel(workspaceId);
    await channel.ready;
    return this.commandEnv(channel, profile, this.windowsHost(workspaceId));
  }

  protected async commandEnv(
    channel: AgentChannel,
    profile: AgentProfile,
    windows: boolean,
  ): Promise<Record<string, string>> {
    const connectionEnv =
      profile.agent === "claude"
        ? claudeConnectionEnv(profile.connection, await this.profileConnectionKey(profile))
        : {};
    return this.profileEnv(channel, profile, windows, connectionEnv);
  }

  protected async profileEnv(
    channel: AgentChannel,
    profile: AgentProfile,
    windows: boolean,
    connectionEnv: Record<string, string>,
  ): Promise<Record<string, string>> {
    const { agent } = profile;
    const key = PROFILE_DIR_ENV[agent];
    const env = mergeAgentEnv(windows, profileVariables(profile.env, windows), connectionEnv);
    let dir = profileDirectory(profile, windows);
    if (profile.dir.trim() !== "") {
      const result = await channel.call<{ dir: string; failed?: string[] }>("chat.profileDir", {
        agent,
        dir,
        shared: profile.shared ?? [],
        shareable: SHAREABLE[agent],
      });
      if (result.failed && result.failed.length > 0) {
        log.warn(`profile ${profile.id}: could not link ${result.failed.join(", ")}`);
      }
      dir = result.dir;
    }
    if (!dir) {
      return Object.fromEntries(
        Object.entries(env).filter(([name]) => (windows ? name.toUpperCase() : name) !== key),
      );
    }
    return mergeAgentEnv(windows, env, { [key]: dir });
  }

  protected profileConnectionKey(profile: AgentProfile): Promise<string | undefined> | undefined {
    if (!profile.connection || profile.connection.method === "account") return;
    return this.options.connectionKey?.(
      profile.id,
      connectionKeyTarget(profile.agent, profile.connection),
    );
  }

  protected async channelFor(workspaceId: string): Promise<AgentChannel> {
    const channel = await this.options.workspaceManager.getAgentChannel(workspaceId);
    await channel.ready;
    this.workspaces.add(workspaceId);
    this.subscribe(workspaceId, channel);
    return channel;
  }

  protected async channelForStart(
    workspaceId: string,
    key: string,
    intent: TabIntent,
  ): Promise<AgentChannel> {
    try {
      return await this.channelFor(workspaceId);
    } catch (error) {
      if (this.tabIntents.get(key) === intent && intent.starts.size === 0)
        this.tabIntents.delete(key);
      throw error;
    }
  }

  protected abstract closeTab(
    workspaceId: string,
    tabId: string,
    removal?: WorkspaceChatClose,
  ): Promise<unknown>;
  protected abstract prepareLaunch(
    agent: ChatAgent,
    workspaceId: string,
    tabId: string,
    cwd: string,
    options: { profileId?: string; home?: string; probeVersion?: boolean; connection?: boolean },
  ): Promise<PreparedLaunch>;
  protected abstract spawn(
    key: string,
    intent: TabIntent,
    channel: AgentChannel,
    params: Record<string, unknown>,
  ): Promise<{ pid: number; attached?: boolean; canonicalCwd?: string }>;
  protected abstract subscribe(workspaceId: string, channel: AgentChannel): void;
}
