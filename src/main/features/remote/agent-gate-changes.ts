import { RpcErrorCode } from "../../../../packages/remote-protocol/src";
import { consentProfileLayer } from "../../../shared/cli/consent-copy";
import type { CliChange } from "../../../shared/cli/ui";
import { CHAT_MODES, chatModeNamed, loosens } from "../../../shared/sessions/chat-modes";
import { shortId } from "../../../shared/util/short-id";
import type { CliServices } from "../cli/context";
import type { AgentRequest } from "./agent-gate";
import { filePathRules } from "./file-io";
import { findNote } from "./notes";
import { RpcFailure } from "./room";
import { unavailable } from "./serving/common";

export const FILE_CONSENT_IDLE_MS = 120_000;
export const MAX_FILE_GRANTS = 256;

export interface FileConsent {
  path: string;
  tree: boolean;
  workspaceRoot: string;
}

export interface FileGrant {
  readonly key: string;
  readonly path: string;
  readonly tree: boolean;
  expiresAt: number;
}

export function covers(grant: FileGrant, target: string): boolean {
  const { sep } = filePathRules(grant.path);
  return (
    target === grant.path ||
    (grant.tree && target.startsWith(grant.path.endsWith(sep) ? grant.path : grant.path + sep))
  );
}

export const forbidden = (message: string) => new RpcFailure(RpcErrorCode.Forbidden, message);

export const AGENT_NAMES: Record<string, string> = { claude: "Claude", codex: "Codex" };

async function tabTitle(services: CliServices, workspaceId: string, tabId: string) {
  const { tabs } = await services.ui("tabs.list", { workspaceId }).catch(() => ({ tabs: [] }));
  return tabs.find((t) => t.id === tabId)?.title ?? shortId(tabId);
}

export type Approval = "policy" | "session" | "once";

export async function operationApproval(
  services: CliServices,
  { method, params }: AgentRequest,
): Promise<{ approval: Approval; expectedMode?: string }> {
  if (
    method === "notes.voiceNames.delete" ||
    (method === "settings.instructions.set" && params.layer !== "workspace")
  )
    return { approval: "once" };
  if (method === "chat.rewind") return { approval: "session" };
  if (typeof params.permissionMode === "string") {
    if (method === "chat.new") {
      const agent = params.agent === "codex" ? "codex" : "claude";
      const next = chatModeNamed(agent, params.permissionMode);
      if (next && loosens(agent, CHAT_MODES[agent].fallback, next)) return { approval: "session" };
    }
    if (method === "chat.configure" && params.tabId) {
      const current = await services.ui("chat.settings", {
        workspaceId: params.workspaceId,
        tabId: params.tabId,
        settings: {},
      });
      const next = chatModeNamed(current.agent, params.permissionMode);
      return {
        approval: next && loosens(current.agent, current.mode, next) ? "session" : "policy",
        expectedMode: current.mode,
      };
    }
  }
  return { approval: "policy" };
}

export async function changeOf(
  services: CliServices,
  { method, params }: AgentRequest,
  scope?: FileConsent,
  approval: Approval = "policy",
): Promise<CliChange> {
  const eachTime = approval === "once";
  const { workspaceId, tabId = "" } = params;
  const title = () => tabTitle(services, workspaceId, tabId);
  switch (method) {
    case "files.write.begin":
      return {
        kind: "fileWrite",
        detail: scope?.path ?? String(params.path),
        body: `${String(params.size)} B`,
        terminal: params.anywhere === true,
      };
    case "files.mkdir":
      return {
        kind: scope?.tree ? "fileWriteTree" : "fileMkdir",
        detail: scope?.path ?? String(params.path),
        terminal: params.anywhere === true,
      };
    case "files.list":
    case "files.read":
      return {
        kind:
          params.writeTarget === true ? "fileWriteTree" : scope?.tree ? "fileReadTree" : "fileRead",
        detail: scope?.path ?? String(params.path),
        terminal: true,
      };
    case "chat.send":
      return { kind: "chatInput", detail: await title(), body: String(params.text) };
    case "chat.unqueue":
    case "chat.withdraw":
      return { kind: "chatInput", detail: await title() };
    case "chat.editHeld":
      return { kind: "chatInput", detail: await title(), body: String(params.text) };
    case "chat.attach":
      return {
        kind: "chatInput",
        detail: await title(),
        body: `Attach a ${String(params.mediaType)} image`,
      };
    case "chat.upload.begin":
      return {
        kind: "chatInput",
        detail: await title(),
        body: `Attach ${String(params.name)} (${String(params.size)} B)`,
      };
    case "chat.command":
      return {
        kind: "chatInput",
        detail: await title(),
        body: [`/${String(params.name).replace(/^\//, "")}`, params.args].filter(Boolean).join(" "),
      };
    case "chat.instructions.set":
      return { kind: "chatSettings", detail: await title(), body: String(params.text) };
    case "chat.remoteControl":
      return {
        kind: params.enabled === true ? "chatRemoteControlOn" : "chatRemoteControlOff",
        detail: await title(),
      };
    case "chat.rename":
    case "terminal.rename":
      return {
        kind: "tabRename",
        detail: await title(),
        body: String(params.title),
        ...(method === "terminal.rename" ? { terminal: true } : {}),
      };
    case "chat.fork":
      return { kind: "chatFork", detail: await title() };
    case "chat.resume":
      return {
        kind: "chatNew",
        detail: tabId ? await title() : (AGENT_NAMES[String(params.agent)] ?? "Chat"),
      };
    case "chat.rewind": {
      const target = { workspaceId, tabId, itemKey: String(params.itemKey) };
      const preview =
        params.files === true ? await services.ui("chat.rewindPreview", target) : undefined;
      if (preview && !preview.canRewind)
        throw new RpcFailure(
          RpcErrorCode.InvalidParams,
          preview.error || "the files cannot be rewound",
        );
      return {
        kind: params.files === true ? "chatRewindFiles" : "chatRewind",
        detail: await title(),
        ...(preview ? { body: preview.filesChanged.join("\n") } : {}),
        ...(eachTime ? { eachTime: true } : {}),
      };
    }
    case "chat.profile": {
      const profiles = await services.ui("chat.profile", {
        workspaceId,
        tabId,
        profile: String(params.profile),
        fresh: params.fresh === true,
        dryRun: true,
      });
      return {
        kind: params.fresh === true ? "chatProfileNew" : "chatProfile",
        detail: `"${await title()}" (${profiles.from} → ${profiles.to})`,
      };
    }
    case "settings.instructions.set": {
      const { layer, profileId, text } = params;
      let target: NonNullable<CliChange["instructionEdit"]>["layer"];
      if (layer === "profile") {
        const { profiles } = await services.ui("chat.profiles", {}).catch(unavailable);
        const profile = profiles.find(({ id }) => id === profileId);
        if (!profile) throw new RpcFailure(RpcErrorCode.NotFound, "no such profile");
        target = consentProfileLayer(profile, profiles);
      } else {
        target =
          layer === "workspace"
            ? {
                kind: "workspace",
                name:
                  services.listWorkspaces().find((workspace) => workspace.id === workspaceId)
                    ?.name ?? shortId(workspaceId),
              }
            : layer === "claude" || layer === "codex"
              ? { kind: "agent", agent: layer }
              : { kind: "all" };
      }
      return {
        kind: "instructionsEdit",
        instructionEdit: { layer: target, clear: !text },
        body: String(text ?? ""),
        ...(eachTime ? { eachTime: true } : {}),
      };
    }
    case "notes.speakers": {
      const action = params.change as Record<string, unknown>;
      return {
        kind: "noteSpeakers",
        detail:
          (await findNote(services, workspaceId, String(params.note))).title.trim() ||
          "Untitled note",
        body: Object.values(action).join(" "),
      };
    }
    case "notes.voiceSuggestions.change": {
      const action = params.action as Record<string, unknown>;
      return {
        kind: "noteSpeakers",
        detail:
          (await findNote(services, workspaceId, String(params.note))).title.trim() ||
          "Untitled note",
        body: [action.op, action.speaker, action.name].join(" "),
      };
    }
    case "notes.voiceNames.delete":
      return {
        kind: "voiceNamesDelete",
        detail: String(params.name ?? "all remembered names"),
        ...(eachTime ? { eachTime: true } : {}),
      };
    case "browser.devtools":
      return {
        kind: "browserControl",
        detail: await title(),
        body: "Toggle browser developer tools",
      };
    case "layout.change":
    case "agentView.change": {
      const action = params.change as { op: string; path?: string };
      return {
        kind: method === "layout.change" && action.op === "close" ? "groupClose" : "layout",
        detail: action.path ?? services.listWorkspaces().find((w) => w.id === workspaceId)?.name,
      };
    }
    case "worktree.new": {
      const start = params.start as { command?: string } | undefined;
      return {
        kind: "worktreeNew",
        detail: String(params.name),
        body: [start?.command, params.prompt].filter(Boolean).join("\n\n"),
        ...(start?.command ? { terminal: true } : {}),
      };
    }
    case "worktree.remove":
      return {
        kind: params.deleteBranch === true ? "worktreeRemoveBranch" : "worktreeRemove",
        detail:
          services.listWorkspaces().find((workspace) => workspace.id === workspaceId)?.name ??
          "Worktree",
        ...(params.force === true ? { body: "Discard uncommitted changes" } : {}),
      };
    case "chat.new":
      if (approval === "session")
        return {
          kind: "chatMode",
          detail: `${AGENT_NAMES[String(params.agent)]} (${String(params.permissionMode)})`,
          ...(typeof params.prompt === "string" && params.prompt ? { body: params.prompt } : {}),
        };
      return {
        kind: "chatNew",
        detail: AGENT_NAMES[String(params.agent)] ?? String(params.agent),
        ...(typeof params.prompt === "string" && params.prompt.trim() !== ""
          ? { body: params.prompt }
          : {}),
      };
    case "chat.interrupt":
      return { kind: "chatInterrupt", detail: await title() };
    case "chat.configure":
      return typeof params.permissionMode === "string"
        ? {
            kind: "chatMode",
            detail: `"${await title()}" (${params.permissionMode})`,
            ...(eachTime ? { eachTime } : {}),
          }
        : { kind: "chatSettings", detail: await title() };
    case "chat.close":
      return { kind: "tabClose", detail: await title() };
    case "terminal.close":
      return { kind: "tabClose", detail: await title(), terminal: true };
    case "terminal.open":
      return {
        kind: "terminalNew",
        ...(typeof params.command === "string" ? { body: params.command } : {}),
      };
    case "terminal.input": {
      const typed = [
        typeof params.text === "string" ? params.text : "",
        ...(Array.isArray(params.keys) ? params.keys.map((k) => `<${String(k)}>`) : []),
        params.enter === true ? "<enter>" : "",
      ].join("");
      return { kind: "terminalInput", detail: await title(), ...(typed ? { body: typed } : {}) };
    }
    case "chat.answer": {
      const info = await services
        .ui("chat.state", { workspaceId, tabId, peek: true })
        .catch(() => null);
      const what = info?.waiting?.text ?? info?.request?.tool ?? (await title());
      return {
        kind: params.decision === "deny" ? "permissionDeny" : "permissionAllow",
        detail: what,
      };
    }
    case "terminal.answer": {
      const ask = services.claudeAsks(workspaceId, tabId).find((a) => a.id === params.requestId);
      const what = ask ? [ask.tool, ask.target].filter(Boolean).join(" ") : await title();
      return {
        kind: String(params.decision).startsWith("deny") ? "permissionDeny" : "permissionAllow",
        detail: what,
      };
    }
    default:
      throw forbidden(`${method} is not taken from agents`);
  }
}
