import type { RpcResult } from "../../../packages/remote-protocol/src/rpc";
import type { InstructionScope } from "../chat/instructions";
import type { ParticipantCount } from "../notes/transcript";
import type { ChatAgent } from "../sessions/task-agent";
import type { UpdateProgress, UpdateStatus } from "../updates/status";
import type { SettingsPage } from "./settings";
import type {
  CliChange,
  CliConsentAnswer,
  CliKeyBinding,
  CliKeyChange,
  CliNoteStorageEntry,
  CliRecorder,
  CliSettingInfo,
  CliSettingValue,
  CliSpeakerChange,
  CliVoiceSuggestionAction,
} from "./ui";

export interface CliUiAppOps {
  "task.remove": {
    args: { taskId: string; force: boolean; deleteBranch: boolean | "merged" };
    result: { keptBranch?: string | null; deletedBranch?: string | null };
  };
  "note.show": {
    args: { workspaceId: string; noteId: string; title?: string };
    result: Record<string, never>;
  };
  "note.recorder": {
    args: {
      action: "status" | "start" | "pause" | "resume" | "stop";
      workspaceId?: string;
      noteId?: string;
      participants?: ParticipantCount;
    };
    result: CliRecorder;
  };
  "editor.newUntitled": {
    args: { workspaceId: string };
    result: { tabId: string };
  };
  "editor.encoding": {
    args: { workspaceId: string; tabId: string; reopen?: string; saveAs?: string };
    result: {
      encoding: string;
      dirty: boolean;
      readOnly: boolean;
      choices: { id: string; name: string }[];
    };
  };
  "workspace.dismissNotifications": {
    args: { workspaceId: string };
    result: Record<string, never>;
  };
  "settings.lspStatus": {
    args: { workspaceId: string };
    result: {
      enabled: boolean;
      maxActiveWorkspaces: number;
      servers: { language: string; state: string }[];
    };
  };
  "settings.updateStatus": {
    args: Record<string, never>;
    result: { status: UpdateStatus | null; progress: UpdateProgress | null };
  };
  "settings.updateCheck": {
    args: Record<string, never>;
    result: { status: UpdateStatus | null; progress: UpdateProgress | null };
  };
  "settings.logsPath": {
    args: Record<string, never>;
    result: { path: string };
  };
  "note.rename": {
    args: { workspaceId: string; noteId: string; title: string };
    result: { title: string };
  };
  "note.storage": {
    args: Record<string, never>;
    result: { entries: CliNoteStorageEntry[] };
  };
  "note.storage.remove": {
    args: { location: string; approved?: true; before?: string };
    result: { entry: CliNoteStorageEntry; snapshot: string; removed: boolean };
  };
  "note.speakers": {
    args: { workspaceId: string; noteId: string; recording?: string; change: CliSpeakerChange };
    result: { recordingId: string };
  };
  "note.voiceSuggestions": {
    args: {
      workspaceId: string;
      noteId: string;
      recording?: string;
      action: CliVoiceSuggestionAction;
    };
    result: { recordingId: string; suggestions: { speaker: string; name: string }[] };
  };
  "note.voiceNames": {
    args: { action: { op: "list" } | { op: "delete"; name?: string } };
    result: { names: string[] };
  };
  "settings.instructions": {
    args: { workspaceId: string; agent: ChatAgent; profileId?: string };
    result: RpcResult<"settings.instructions">;
  };
  "settings.keys": {
    args: Record<string, never>;
    result: { bindings: CliKeyBinding[] };
  };
  "browser.permissions.revoke": {
    args:
      | { scope: "global"; permission: string }
      | { scope: "site"; workspaceId: string; origin: string; permission: string };
    result: { revoked: string[] };
  };
  "settings.keys.set": {
    args: { change: CliKeyChange };
    result: { bindings: CliKeyBinding[]; warnings: string[] };
  };
  "settings.instructions.set": {
    args: { scope: InstructionScope; text: string };
    result: Record<string, never>;
  };
  "settings.list": {
    args: { key?: string };
    result: { settings: CliSettingInfo[] };
  };
  "settings.set": {
    args: { key: string; value: string | null; approved?: true; expected?: CliSettingValue };
    result: { setting: CliSettingInfo };
  };
  "settings.open": {
    args: { page?: SettingsPage };
    result: Record<string, never>;
  };
  "workspace.remove": {
    args: { workspaceId: string };
    result: Record<string, never>;
  };
  "chat.answer": {
    args: {
      workspaceId: string;
      tabId: string;
      decision: "allow" | "deny";
      message?: string;
      expect: string;
      byAgent?: true;
      updatedInput?: Record<string, unknown>;
      stop?: boolean;
      always?: number[];
      planMode?: "acceptEdits" | "default";
    };
    result: Record<string, never>;
  };
  "consent.ask": {
    args: {
      fromWorkspaceId: string;
      fromTabId: string;
      toWorkspaceId: string;
      change: CliChange;
      timeoutMs?: number;
      crossWorkspace?: boolean;
      fromDevice?: string;
      fromDeviceId?: string;
      fromName?: string;
      id?: string;
    };
    result: { answer: CliConsentAnswer };
  };
  "consent.settle": {
    args: { id: string; answer: "once" | "session" | "deny"; by?: string };
    result: { settled: boolean };
  };
}
