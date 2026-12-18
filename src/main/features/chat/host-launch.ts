import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { gte } from "semver";
import { connectionDefaultModel } from "../../../shared/agent-profiles/connection";
import { agentEnvValue, mergeAgentEnv } from "../../../shared/agent-profiles/env";
import { type AgentProfile, PROFILE_DIR_ENV } from "../../../shared/agent-profiles/profiles";
import type { ChatAgent } from "../../../shared/sessions/task-agent";
import { tryGetMainT } from "../../i18n";
import type { AgentChannel } from "../../infra/agent/channel";
import {
  claudeModelPicker,
  codexConnectionArgs,
  codexConnectionCatalog,
} from "../agent-profiles/connection-launch";
import type { WindowsAgentFiles } from "../pty/windows-shell-shim";
import { tabHookToken } from "../workspace/tab-token";
import {
  CUSTOM_CLAUDE_FROM,
  launchConnectionEnv,
  log,
  missingApiKeyMessage,
  type PreparedLaunch,
  type StartResult,
  type TabIntent,
} from "./host-support";
import { ChatHostTranscripts } from "./host-transcripts";
import { claudeInstructionLaunch, claudeResumeId } from "./instructions";
import {
  claudeTabArgs,
  claudeTabEnv,
  claudeTabPrompt,
  codexTabEnv,
  hostJoin,
  type ResumeOptions,
  takesAppendPromptFile,
  windowsCommandLineTooLong,
} from "./launch";

export abstract class ChatHostLaunch extends ChatHostTranscripts {
  async start(
    workspaceId: string,
    tabId: string,
    cwd: string,
    resume: ResumeOptions,
    profileId?: string,
    instructions?: string,
  ): Promise<StartResult> {
    const launch = await this.prepareLaunch("claude", workspaceId, tabId, cwd, { profileId });
    if (!launch.ok) return launch;
    const { key, intent, channel, profile, windows, profileEnv, path, version } = launch;
    const { program: claude, env: launchEnv } = launch;
    const { workspaceManager } = this.options;
    const withoutWrapper = windows && this.options.windowsAgentFiles !== undefined;

    if (resume.usageOnly) {
      try {
        const result = await this.spawn(key, intent, channel, {
          workspaceId,
          tabId,
          cwd,
          program: claude,
          args: claudeTabArgs(resume),
          env: launchEnv,
        });
        return { ok: true, pid: result.pid, attached: result.attached === true, version };
      } catch (err) {
        return { ok: false, reason: "failed", message: (err as Error).message };
      }
    }

    if (profile.connection?.method === "custom" && version && !gte(version, CUSTOM_CLAUDE_FROM)) {
      return {
        ok: false,
        reason: "failed",
        message:
          tryGetMainT()?.("settings:profiles.connection.errors.claudeVersion", {
            version: CUSTOM_CLAUDE_FROM,
          }) ?? `Custom API addresses require Claude Code ${CUSTOM_CLAUDE_FROM} or later.`,
      };
    }
    const wrapperBinDir = workspaceManager.getWrapperBinDir(workspaceId);
    const agentBin = workspaceManager.getWrapperAgentBin(workspaceId);
    let program = claude;
    let agentFiles: WindowsAgentFiles | null | undefined;
    let gitBash: { wrapperDir: string; bashEnv: string } | undefined;
    if (withoutWrapper) {
      agentFiles = await this.options.windowsAgentFiles?.();
      const shimDir = workspaceManager.getWrapperShimDir(workspaceId);
      if (agentFiles && shimDir !== null) {
        gitBash = { wrapperDir: agentFiles.binDir, bashEnv: hostJoin(shimDir, "bashenv", true) };
      }
    } else if (wrapperBinDir !== null) {
      program = hostJoin(wrapperBinDir, "claude", false);
    }
    try {
      await this.closingTabs.get(key);
      const hookInfo = await workspaceManager.getSpawnHookInfo(workspaceId, channel);
      const hooksSettings = hookInfo
        ? agentFiles?.settingsPath
        : agentFiles?.serverlessSettingsPath;
      const env = claudeTabEnv({
        workspaceId,
        tabId,
        path,
        wrapperBinDir,
        agentBin,
        agentSocket: hookInfo?.socketPath,
        hookToken: hookInfo ? tabHookToken(hookInfo, workspaceId, tabId) : undefined,
        withoutWrapper,
        ...(gitBash ? { gitBash } : {}),
      });
      if (program !== claude) env.NEXUS_CLAUDE_PROGRAM = claude;
      const combined = this.options.instructions?.(workspaceId, profile, instructions) ?? "";
      const sourceId = resume.fork ? claudeResumeId(resume.resume) : undefined;
      const sourceDigest = sourceId
        ? this.options.claudeInstructionDigests?.get(workspaceId, sourceId)
        : undefined;
      env.NEXUS_CHAT_INSTRUCTION_LAUNCH = claudeInstructionLaunch(
        combined,
        sourceId && sourceDigest !== undefined
          ? { sessionId: sourceId, digest: resume.resumeAt === undefined ? sourceDigest : null }
          : undefined,
      );
      this.claudeInstructions.set(key, { profileId, instructions });
      const modelPicker = claudeModelPicker(profile.connection);
      let settings = hooksSettings;
      if (modelPicker) {
        if (program !== claude) {
          env.NEXUS_CLAUDE_MODEL_PICKER = JSON.stringify(modelPicker);
        } else {
          const hooks = hooksSettings ? JSON.parse(await readFile(hooksSettings, "utf8")) : {};
          settings = JSON.stringify({ ...hooks, modelPicker });
        }
      }
      let promptFile: string | undefined;
      const files = this.options.promptFiles;
      if (windows && files && combined !== "" && takesAppendPromptFile(version)) {
        this.promptStarting.add(key);
        await this.removePromptFile(key);
        try {
          promptFile = await files.write(tabId, claudeTabPrompt(combined));
          this.promptFiles.set(key, promptFile);
        } catch {
          log.warn("instructions file could not be written");
          this.promptStarting.delete(key);
        }
      }
      const args = claudeTabArgs(resume, settings, version, combined, promptFile);
      const defaultModel = connectionDefaultModel(profile);
      if (defaultModel) args.push(`--model=${defaultModel}`);
      if (windows && windowsCommandLineTooLong(program, args)) {
        this.promptStarting.delete(key);
        await this.removePromptFile(key);
        return {
          ok: false,
          reason: "failed",
          message:
            tryGetMainT()?.("errors:chat.commandLineTooLong") ??
            "The instructions are too long for Windows to start Claude Code. Shorten them and try again.",
        };
      }
      let result: { pid: number; attached?: boolean };
      try {
        result = await this.spawn(key, intent, channel, {
          workspaceId,
          tabId,
          cwd,
          program,
          args,
          env: mergeAgentEnv(windows, profileEnv, env),
          ...(resume.resetLog ? { resetLog: true } : {}),
          ...(resume.connectionChanged ? { connectionChanged: true } : {}),
          ...(resume.resume !== undefined ? { resumed: true } : {}),
        });
      } catch (err) {
        await this.removePromptFile(key);
        throw err;
      } finally {
        this.promptStarting.delete(key);
      }
      if (result.attached === true) await this.removePromptFile(key);
      return { ok: true, pid: result.pid, attached: result.attached === true, version };
    } catch (err) {
      return { ok: false, reason: "failed", message: (err as Error).message };
    }
  }

  protected async removePromptFile(key: string): Promise<void> {
    const file = this.promptFiles.get(key);
    if (file === undefined) return;
    this.promptFiles.delete(key);
    await this.options.promptFiles?.remove(file);
  }

  async startCodex(
    workspaceId: string,
    tabId: string,
    cwd: string,
    options: { resetLog?: boolean; connectionChanged?: boolean; profileId?: string },
  ): Promise<StartResult> {
    const launch = await this.prepareLaunch("codex", workspaceId, tabId, cwd, {
      profileId: options.profileId,
    });
    if (!launch.ok) return launch;
    const { key, intent, channel, profile, windows, apiKey, profileEnv, path, version } = launch;
    this.codexProfiles.set(key, profile.id);
    const { workspaceManager } = this.options;
    try {
      await this.closingTabs.get(key);
      const hookInfo = await workspaceManager.getSpawnHookInfo(workspaceId, channel);
      const env = codexTabEnv({
        workspaceId,
        tabId,
        path,
        wrapperBinDir: workspaceManager.getWrapperBinDir(workspaceId),
        agentBin: workspaceManager.getWrapperAgentBin(workspaceId),
        agentSocket: hookInfo?.socketPath,
        hookToken: hookInfo ? tabHookToken(hookInfo, workspaceId, tabId) : undefined,
        shimDir: windows ? null : workspaceManager.getWrapperShimDir(workspaceId),
      });
      const connection = profile.connection;
      const catalogPath =
        connection?.method === "custom"
          ? await channel.call<string>("chat.writeCodexCatalog", {
              catalog: codexConnectionCatalog(connection),
            })
          : undefined;
      const args = ["app-server", ...codexConnectionArgs(connection, apiKey, catalogPath)];
      const result = await this.spawn(key, intent, channel, {
        workspaceId,
        tabId,
        cwd,
        program: launch.program,
        args,
        env: mergeAgentEnv(windows, profileEnv, env),
        ...(options.resetLog ? { resetLog: true } : {}),
        ...(options.connectionChanged ? { connectionChanged: true } : {}),
      });
      return {
        ok: true,
        pid: result.pid,
        attached: result.attached === true,
        version,
        ...(result.canonicalCwd ? { canonicalCwd: result.canonicalCwd } : {}),
      };
    } catch (err) {
      return { ok: false, reason: "failed", message: (err as Error).message };
    }
  }

  protected async prepareLaunch(
    agent: ChatAgent,
    workspaceId: string,
    tabId: string,
    cwd: string,
    options: { profileId?: string; home?: string; probeVersion?: boolean; connection?: boolean },
  ): Promise<PreparedLaunch> {
    let profile: AgentProfile;
    try {
      profile = this.profile(agent, options.profileId);
    } catch (error) {
      return { ok: false, reason: "failed", message: (error as Error).message };
    }
    const key = `${workspaceId}:${tabId}`;
    const intent = this.openTab(key);
    const channel = await this.channelForStart(workspaceId, key, intent);
    const windows = this.windowsHost(workspaceId);
    let apiKey: string | undefined;
    let profileEnv: Record<string, string>;
    try {
      if (options.connection !== false) {
        apiKey = await this.profileConnectionKey(profile);
        if (profile.connection?.method === "api-key" && !apiKey) {
          throw new Error(missingApiKeyMessage());
        }
      }
      profileEnv = await this.profileEnv(
        channel,
        profile,
        windows,
        options.connection === false ? {} : launchConnectionEnv(profile, apiKey),
      );
    } catch (error) {
      return { ok: false, reason: "failed", message: (error as Error).message };
    }
    if (options.home !== undefined) {
      profileEnv = mergeAgentEnv(windows, profileEnv, { [PROFILE_DIR_ENV[agent]]: options.home });
    }
    const found = await this.findBinary(channel, agent, cwd, profileEnv, windows);
    if (!found.path) {
      return { ok: false, reason: "not-found", message: `${agent} was not found on the PATH` };
    }
    const path = agentEnvValue(profileEnv, "PATH", windows) ?? found.envPath;
    const env = mergeAgentEnv(windows, profileEnv, path === undefined ? {} : { PATH: path });
    const version =
      options.probeVersion === false
        ? null
        : await this.probeVersion(channel, agent, cwd, found.path, env);
    return {
      ok: true,
      key,
      intent,
      channel,
      profile,
      windows,
      apiKey,
      profileEnv,
      program: found.path,
      path,
      env,
      version,
    };
  }

  protected openTab(key: string): TabIntent {
    const known = this.tabIntents.get(key);
    if (known) return known;
    const intent = { generation: randomUUID(), starts: new Set<Promise<unknown>>() };
    this.tabIntents.set(key, intent);
    return intent;
  }

  protected async spawn(
    key: string,
    intent: TabIntent,
    channel: AgentChannel,
    params: Record<string, unknown>,
  ): Promise<{ pid: number; attached?: boolean; canonicalCwd?: string }> {
    if (this.tabIntents.get(key) !== intent) throw new Error("chat tab closed before it started");
    const run = channel.call<{ pid: number; attached?: boolean; canonicalCwd?: string }>(
      "chat.start",
      {
        ...params,
        tabGeneration: intent.generation,
      },
    );
    intent.starts.add(run);
    try {
      const started = await run;
      log.info(
        `a chat program started (tab=${key}, pid=${started.pid}${started.attached ? ", already running" : ""})`,
      );
      return started;
    } finally {
      intent.starts.delete(run);
    }
  }
}
