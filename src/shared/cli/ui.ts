import { z } from "zod";
import type { RemoteConsent, RemoteSessionGoal } from "../../../packages/remote-protocol/src/rpc";
import type { RelaySender, TerminalOpener } from "../chat/relay";
import type { NoteStorageEntry } from "../notes/types";
import type { CustomShell } from "../pty/shell";
import type { ChatAgent } from "../sessions/task-agent";
import type {
  ProfileDefaultCopy,
  ProfileEditCopy,
  ProfileRemoveCopy,
  ProfileRuleCopy,
  SettingsEditCopy,
} from "./consent-copy";
import type { CliUiAppOps } from "./ui-ops-app";
import type { CliUiChatOps } from "./ui-ops-chat";
import type { CliUiViewOps } from "./ui-ops-view";

export const PROFILE_USAGE_REFRESH_TIMEOUT_MS = 120_000;
export const PEER_USAGE_REFRESH_TIMEOUT_MS = PROFILE_USAGE_REFRESH_TIMEOUT_MS + 10_000;

export interface CliPastSession {
  sessionId: string;
  title: string;
  at: number;
  bytes?: number;
  cwd: string;
  profile: string;
  firstPrompt?: string;
  gitBranch?: string;
  tabId?: string;
}

export interface CliChatImage {
  mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
  data: string;
  width?: number;
  height?: number;
}

export interface CliShellInfo {
  name: string;
  kind: "detected" | "custom";
  id: string;
  path: string;
  isDefault: boolean;
}

export type CliShellChange =
  | {
      readonly op: "add";
      readonly name: string;
      readonly program: string;
      readonly args: readonly string[];
    }
  | {
      readonly op: "edit";
      readonly shell: string;
      readonly name?: string;
      readonly program?: string;
      readonly args?: readonly string[];
    }
  | { readonly op: "remove"; readonly shell: string };

export interface CliShellPlan {
  readonly shell: CustomShell;
  readonly before?: CustomShell;
  readonly found?: string;
  readonly wasDefault: boolean;
  readonly snapshot: string;
  readonly saved: boolean;
}

export type CliNoteStorageEntry = NoteStorageEntry & { workspaceIds?: string[] };

export interface CliTabInfo {
  readonly id: string;
  readonly type: string;
  readonly title: string;
  readonly groupId: string;
  readonly shown: boolean;
  readonly session?: string;
  readonly cwd?: string;
  readonly filePath?: string;
  readonly url?: string;
  readonly dead?: boolean;
  readonly unstarted?: boolean;
  readonly openedBy?: TerminalOpener;
  readonly headless?: boolean;
  readonly unsaved?: boolean;
  readonly pinned?: boolean;
}

export interface CliPlacement {
  readonly background: boolean;
  readonly besideTabId?: string;
}

export interface CliSessionTab {
  readonly id: string;
  readonly type: string;
  readonly title: string;
  readonly dead?: boolean;
  readonly unstarted?: boolean;
  readonly openedBy?: TerminalOpener;
  readonly chat?: CliSessionChat;
}

export interface CliSessionChat {
  readonly state: CliChatState;
  readonly since?: number;
  readonly message?: string;
  readonly profile?: string;
  readonly cwd?: string;
  readonly waiting?: CliChatWaiting;
  readonly limitResume?: CliLimitResume;
  readonly waitingId?: string;
  readonly goal?: RemoteSessionGoal;
}

export interface CliSessionsSnapshotCursor {
  readonly workspace: number;
  readonly tab: number;
}

export type CliEditorView = "source" | "preview";

export type CliInputMode = "paste" | "keys";

export type CliBrowserAction = "goto" | "back" | "forward" | "reload";

export type CliLayoutNode =
  | {
      readonly kind: "group";
      readonly id: string;
      readonly tabIds: readonly string[];
      readonly shownTabId: string | null;
    }
  | {
      readonly kind: "split";
      readonly id: string;
      readonly direction: "columns" | "rows";
      readonly ratio: number;
      readonly first: CliLayoutNode;
      readonly second: CliLayoutNode;
    };

export type CliSplitSide = "left" | "right" | "up" | "down";

export type CliView = "agents" | "workspaces";

export interface CliViewAgent {
  readonly key: string;
  readonly workspaceId: string;
  readonly tabId: string;
  readonly title: string;
  readonly type: string;
}

export type CliViewHeldTab = {
  readonly key: string;
  readonly workspaceId: string;
  readonly title: string;
} & (
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "remote-file"; readonly device: string; readonly path: string }
  | { readonly kind: "remote-session"; readonly device: string; readonly path?: string }
);

export type CliAgentGrouping = "status" | "workspace";

export interface CliAgentView {
  readonly view: CliView;
  readonly grouping: CliAgentGrouping;
  readonly root: CliLayoutNode;
  readonly activePanelId: string;
  readonly agents: readonly CliViewAgent[];
  readonly held: readonly CliViewHeldTab[];
}

export type CliPanel = "sidebar" | "files";

export type CliFilesMode = "tree" | "search" | "git" | "agents" | "notes";

export interface CliPanels {
  readonly sidebar: { readonly visible: boolean; readonly width: number };
  readonly files: {
    readonly visible: boolean;
    readonly width: number;
    readonly mode: CliFilesMode;
  };
}

export interface CliProblem {
  readonly filePath: string;
  readonly line: number;
  readonly column: number;
  readonly severity: "error" | "warning" | "info" | "hint";
  readonly message: string;
  readonly source?: string;
  readonly code?: string;
}

export interface CliSettingInfo {
  readonly key: string;
  readonly summary: string;
  readonly type: CliSettingType;
  readonly choices?: readonly string[];
  readonly min?: number;
  readonly max?: number;
  readonly value: CliSettingValue;
  readonly changed: boolean;
  readonly readOnly?: boolean;
  readonly unavailable?: string;
}

export type CliSettingType = "boolean" | "integer" | "number" | "choice" | "text";
export type CliSettingValue = string | number | boolean;

export interface CliRecorder {
  readonly phase: string;
  readonly workspaceId?: string;
  readonly noteId?: string;
  readonly elapsedMs?: number;
  readonly voice: "unknown" | "signed-out" | "unavailable" | "ready";
}

export type CliSpeakerChange =
  | { op: "rename"; speaker: string; name: string }
  | { op: "merge"; from: string; into: string }
  | { op: "move"; first: string; last: string; into: string }
  | { op: "regroup"; participants: number | "auto" };

export type CliVoiceSuggestionAction =
  | { op: "list" }
  | { op: "accept" | "reject"; speaker: string; name: string };

export interface CliKeyBinding {
  readonly command: string;
  readonly area: "app" | "editor";
  readonly primary: string | null;
  readonly chord?: readonly [string, string];
  readonly when?: string;
}

export type CliKeyChange =
  | { readonly op: "set"; readonly command: string; readonly keys: readonly string[] }
  | { readonly op: "unbind"; readonly command: string }
  | { readonly op: "reset"; readonly command?: string };

export type CliChangeKind =
  | "open"
  | "diff"
  | "commit"
  | "terminalNew"
  | "terminalInput"
  | "fileWrite"
  | "fileWriteTree"
  | "fileMkdir"
  | "fileRead"
  | "fileReadTree"
  | "chatNew"
  | "chatInput"
  | "chatInterrupt"
  | "chatSettings"
  | "instructionsEdit"
  | "chatMode"
  | "chatProfile"
  | "chatProfileNew"
  | "profileAdd"
  | "profileEdit"
  | "profileRemove"
  | "profileDefault"
  | "profileRule"
  | "chatRewind"
  | "chatRewindFiles"
  | "chatFork"
  | "chatBackground"
  | "chatTaskStop"
  | "chatRemoteControlToggle"
  | "chatRemoteControlOn"
  | "chatRemoteControlOff"
  | "noteNew"
  | "noteWrite"
  | "noteSpeakers"
  | "voiceNamesDelete"
  | "noteRecord"
  | "noteRecordStop"
  | "tabClose"
  | "tabSave"
  | "tabRevert"
  | "browserOpen"
  | "browserNavigate"
  | "browserControl"
  | "portForward"
  | "layout"
  | "groupClose"
  | "tabRename"
  | "tabPin"
  | "worktreeNew"
  | "worktreeRemove"
  | "worktreeRemoveBranch"
  | "workspaceRemove"
  | "workspaceEdit"
  | "workspacePin"
  | "workspaceMove"
  | "permissionAllow"
  | "permissionDeny"
  | "sandboxExecution"
  | "settingTurnOn"
  | "browserPermissionRevoke"
  | "shellAdd"
  | "shellEdit"
  | "shellRemove"
  | "lspPath"
  | "noteStorageRemove";

export interface CliChange extends Pick<RemoteConsent["change"], "instructionEdit" | "profileAdd"> {
  readonly profileEdit?: ProfileEditCopy;
  readonly profileRemove?: ProfileRemoveCopy;
  readonly settingsEdit?: SettingsEditCopy;
  readonly profileDefault?: ProfileDefaultCopy;
  readonly profileRule?: ProfileRuleCopy;
  readonly kind: CliChangeKind;
  readonly detail?: string;
  readonly body?: string;
  readonly eachTime?: boolean;
  readonly terminal?: boolean;
}

export function isTerminalChange(change: CliChange): boolean {
  return (
    change.kind === "terminalInput" ||
    change.kind === "terminalNew" ||
    change.kind === "groupClose" ||
    change.terminal === true
  );
}

export interface CliChatSettings {
  readonly model?: string;
  readonly effort?: string;
  readonly mode?: string;
}

export interface CliChatChoices {
  readonly agent: ChatAgent;
  readonly model: string | null;
  readonly effort: string | null;
  readonly mode: string;
  readonly models: readonly { readonly value: string; readonly name: string }[];
  readonly efforts: readonly string[];
  readonly dangerousBlocked?: string;
}

export type CliConsentAnswer = "once" | "session" | "deny" | "timeout";

export type CliChatState = "working" | "asking" | "idle" | "error";

export interface CliChatInfo {
  readonly agent: ChatAgent;
  readonly state: CliChatState;
  readonly message?: string;
  readonly since?: number;
  readonly request?: CliChatRequest;
  readonly waiting?: CliChatWaiting;
  readonly profile?: string;
  readonly goal?: CliChatGoal;
  readonly cwd?: string;
  readonly failure?: "usage_limit" | "transient" | "auth" | "request" | "other";
  readonly limitResume?: CliLimitResume;
}

export interface CliLimitResume {
  readonly state: "waiting" | "unknown" | "cancelled" | "gave_up";
  readonly at?: number;
  readonly resetsAt?: number;
  readonly tries?: number;
}

export interface CliChatWaiting {
  readonly kind: "permission" | "question" | "plan";
  readonly text: string;
}

export interface CliChatGoal {
  readonly objective: string;
  readonly status: string;
  readonly reason?: string;
}

export interface CliChatRequest {
  readonly id: string;
  readonly tool: string;
  readonly input: string;
}

export interface CliChatEntry {
  readonly i: number;
  readonly role: "user" | "agent" | "tool" | "notice";
  readonly text: string;
  readonly toolUseId?: string;
  readonly status?: string;
  readonly parentToolUseId?: string;
  readonly from?: RelaySender;
}

export interface CliChatTool {
  readonly i: number;
  readonly toolUseId: string;
  readonly name: string;
  readonly status: string;
  readonly input: unknown;
  readonly result?: { readonly text: string; readonly isError: boolean };
  readonly parentToolUseId?: string;
}

export interface CliSessionEvent {
  readonly seq: number;
  readonly at: number;
  readonly workspaceId: string;
  readonly tabId: string;
  readonly title: string;
  readonly kind: "terminal" | "claude" | "codex";
  readonly agent?: string;
  readonly from: string | null;
  readonly to: string;
  readonly phase: string;
  readonly message?: string;
  readonly goal?: CliSessionGoal;
}

export interface CliSessionGoal {
  readonly objective: string;
  readonly from: string | null;
  readonly status: string;
}

export type CliTaskStart = { readonly agent: ChatAgent } | { readonly command: string };

export interface CliUiOps extends CliUiViewOps, CliUiChatOps, CliUiAppOps {}
export type CliUiOp = keyof CliUiOps;

export const HeadlessBrowserSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  ownerWorkspaceId: z.string(),
  ownerTabId: z.string(),
  url: z.string(),
  title: z.string(),
});
export type HeadlessBrowser = z.infer<typeof HeadlessBrowserSchema>;

export const CliUiRequestSchema = z.object({
  requestId: z.string().min(1),
  op: z.string().min(1),
  args: z.unknown().optional(),
});
export type CliUiRequest = z.infer<typeof CliUiRequestSchema>;

export const CliUiRespondArgsSchema = z.object({
  requestId: z.string().min(1),
  ok: z.boolean(),
  value: z.unknown().optional(),
  error: z.string().optional(),
});
export type CliUiRespondArgs = z.infer<typeof CliUiRespondArgsSchema>;
