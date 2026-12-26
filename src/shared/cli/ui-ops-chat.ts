import type {
  ChatCommand,
  ChatConfig,
  ChatPage,
  ChatPeek,
  FileLinkSource,
  RpcParams,
  RpcResult,
} from "../../../packages/remote-protocol/src/rpc";
import type {
  ChatPanel,
  ChatWorkKind,
  ViewToolCall,
} from "../../../packages/remote-protocol/src/view";
import type { RelaySender, TerminalOpener } from "../chat/relay";
import type { ChatAgent } from "../sessions/task-agent";
import type {
  CliChatChoices,
  CliChatEntry,
  CliChatImage,
  CliChatInfo,
  CliChatSettings,
  CliChatTool,
  CliPastSession,
  CliPlacement,
  CliSessionEvent,
  CliSessionsSnapshotCursor,
  CliSessionTab,
} from "./ui";

export interface CliUiChatOps {
  "chat.open": {
    args: {
      workspaceId: string;
      agent: ChatAgent;
      cwd: string;
      prompt: string;
      placement: CliPlacement;
      settings?: CliChatSettings;
      profile?: string;
      instructions?: string;
      openedBy?: TerminalOpener;
      from?: RelaySender;
      user?: boolean;
      allowDangerousMode?: boolean;
    };
    result: { tabId: string; error?: string };
  };
  "chat.instructions": {
    args: { workspaceId: string; tabId: string; text?: string };
    result: Required<RpcResult<"chat.instructions">>;
  };
  "chat.profiles": {
    args: { agent?: ChatAgent; workspaceId?: string };
    result: {
      profiles: {
        id: string;
        name: string;
        agent: ChatAgent;
        isDefault: boolean;
        workspaceDefault?: boolean;
        path?: string;
      }[];
    };
  };
  "chat.usage": {
    args: Omit<RpcParams<"profiles.usage">, "from">;
    result: RpcResult<"profiles.usage">;
  };
  "chat.interrupt": {
    args: { workspaceId: string; tabId: string };
    result: Record<string, never>;
  };
  "chat.restart": {
    args: { workspaceId: string; tabId: string };
    result: Record<string, never>;
  };
  "chat.checkSignIn": {
    args: { workspaceId: string; tabId: string };
    result: { signedOut: boolean };
  };
  "chat.sandbox": {
    args: { workspaceId: string; tabId: string };
    result:
      | { agent: "codex"; current?: string; next?: string; running?: boolean }
      | { agent: "claude"; enabled: boolean }
      | null;
  };
  "chat.mode": {
    args: { workspaceId: string; tabId: string };
    result: { agent: ChatAgent; mode?: string } | null;
  };
  "chat.outsideFiles": {
    args: { workspaceId: string };
    result: { files: string[]; standing: string[]; agent: string[] };
  };
  "chat.fileLinks": {
    args: {
      workspaceId: string;
      tabId: string;
      links: { href: string; source: Exclude<FileLinkSource, { kind: "file" }> }[];
    };
    result: { candidates: (string[] | null)[] };
  };
  "chat.sourcesPresent": {
    args: { workspaceId: string; tabId: string; sources: FileLinkSource[] };
    result: { present: boolean[] };
  };
  "chat.settings": {
    args: {
      workspaceId: string;
      tabId: string;
      settings: CliChatSettings;
      expectedMode?: string;
      user?: boolean;
      allowDangerousMode?: boolean;
    };
    result: CliChatChoices;
  };
  "chat.history": {
    args: {
      workspaceId: string;
      agent: ChatAgent;
      query?: string;
      limit?: number;
      peer?: boolean;
      hideAgentOpened?: boolean;
    };
    result: { sessions: CliPastSession[] };
  };
  "chat.resume": {
    args: {
      workspaceId: string;
      agent: ChatAgent;
      sessionId: string;
      tabId?: string;
      emptyOnly?: true;
      openedBy?: TerminalOpener;
    };
    result: { tabId: string };
  };
  "chat.commands": {
    args: { workspaceId: string; tabId: string };
    result: { commands: ChatCommand[] };
  };
  "chat.fileSuggestions": {
    args: { workspaceId: string; tabId: string; query: string };
    result: { paths: string[] };
  };
  "chat.command": {
    args: { workspaceId: string; tabId: string; name: string; args?: string; from?: RelaySender };
    result: { message?: string; card?: boolean; tabId?: string };
  };
  "chat.profile": {
    args: {
      workspaceId: string;
      tabId: string;
      profile: string;
      fresh: boolean;
      dryRun?: boolean;
      stop?: boolean;
    };
    result: { from: string; to: string };
  };
  "chat.state": {
    args: {
      workspaceId: string;
      tabId: string;
      peek?: boolean;
      submissionId?: string;
      after?: number;
      includeWaitingId?: boolean;
    };
    result: CliChatInfo & { trackedSubmission?: boolean; waitingId?: string };
  };
  "chat.read": {
    args: {
      workspaceId: string;
      tabId: string;
      messages?: number;
      since?: number;
      subagents?: boolean;
    };
    result: CliChatInfo & { entries: CliChatEntry[]; end: number };
  };
  "chat.page": {
    args: { workspaceId: string; tabId: string; before?: number; limit?: number };
    result: ChatPage;
  };
  "chat.peek": {
    args: { workspaceId: string; tabId: string; turns?: number };
    result: ChatPeek;
  };
  "chat.runPage": {
    args: { workspaceId: string; tabId: string; runId: string; before?: number; limit?: number };
    result: ChatPage | null;
  };
  "chat.watch": {
    args: {
      workspaceId: string;
      tabId: string;
      watchId: string;
      limit?: number;
      appends?: boolean;
      work?: boolean;
    };
    result: ChatPage & { panel?: ChatPanel };
  };
  "chat.work": {
    args: {
      workspaceId: string;
      tabId: string;
      kind: ChatWorkKind;
      before?: number;
      limit?: number;
    };
    result: RpcResult<"chat.work">;
  };
  "chat.workItem": {
    args: { workspaceId: string; tabId: string; kind: ChatWorkKind; id: string };
    result: RpcResult<"chat.workItem"> | null;
  };
  "chat.rename": {
    args: { workspaceId: string; tabId: string; title: string };
    result: { title: string };
  };
  "chat.pageEntries": {
    args: { page: ChatPage; subagents?: boolean };
    result: { entries: CliChatEntry[] };
  };
  "chat.panel": {
    args: { workspaceId: string; tabId: string };
    result: ChatPanel;
  };
  "chat.stopTask": {
    args: { workspaceId: string; tabId: string; taskId: string };
    result: Record<string, never>;
  };
  "chat.rewindPreview": {
    args: { workspaceId: string; tabId: string; itemKey: string };
    result: {
      canRewind: boolean;
      error?: string;
      filesChanged: string[];
      insertions: number;
      deletions: number;
    };
  };
  "chat.rewind": {
    args: { workspaceId: string; tabId: string; itemKey: string; files: boolean };
    result: Record<string, never>;
  };
  "chat.fork": {
    args: { workspaceId: string; tabId: string; itemKey?: string; openedBy?: TerminalOpener };
    result: { tabId: string; draft?: string };
  };
  "chat.background": {
    args: { workspaceId: string; tabId: string; toolUseId: string };
    result: Record<string, never>;
  };
  "chat.mcp": {
    args: {
      workspaceId: string;
      tabId: string;
      server: string;
      action: "reconnect" | "enable" | "disable" | "signIn" | "signedIn";
      redirectUri?: string;
      callbackUrl?: string;
    };
    result: { authUrl?: string; back?: boolean };
  };
  "chat.config": {
    args: {
      workspaceId: string;
      tabId: string;
      set?: { changes: Record<string, boolean | string>; effort?: string };
    };
    result: { config?: ChatConfig };
  };
  "chat.remoteControl": {
    args: { workspaceId: string; tabId: string; enabled?: boolean };
    result: { enabled: boolean; url?: string };
  };
  "chat.unwatch": {
    args: { watchId: string };
    result: Record<string, never>;
  };
  "chat.image": {
    args: {
      workspaceId: string;
      tabId: string;
      runId?: string;
      ref:
        | { kind: "user"; itemKey: string; index: number }
        | { kind: "tool"; toolUseId: string; index: number }
        | { kind: "held"; id: string; index: number };
      maxChars: number;
      maxEdge?: number;
      versioned?: true;
      ifVersion?: string;
    };
    result: CliChatImage & { version?: string; notModified?: true };
  };
  "chat.fitImage": {
    args: { mediaType: string; data: string; maxChars: number; maxEdge?: number };
    result: CliChatImage;
  };
  "chat.toolCall": {
    args: {
      workspaceId: string;
      tabId: string;
      toolUseId: string;
      maxText: number;
      runId?: string;
    };
    result: ViewToolCall;
  };
  "chat.original": {
    args: { workspaceId: string; tabId: string; path: string };
    result: { found: boolean; before: string | null };
  };
  "chat.tool": {
    args: { workspaceId: string; tabId: string; ref: string; runId?: string };
    result: CliChatTool;
  };
  "events.read": {
    args: { since?: number; limit: number };
    result: { events: CliSessionEvent[]; cursor: number; more: boolean };
  };
  "sessions.results": {
    args: Record<string, never>;
    result: { unread: Record<string, Record<string, number>> };
  };
  "sessions.snapshot": {
    args: { workspaceIds: string[]; cursor?: CliSessionsSnapshotCursor };
    result: {
      revision: number;
      workspaces: { tabs?: CliSessionTab[] }[];
      unread?: Record<string, Record<string, number>>;
      next?: CliSessionsSnapshotCursor;
    };
  };
  "sessions.markSeen": {
    args: RpcParams<"sessions.markSeen">;
    result: RpcResult<"sessions.markSeen">;
  };
  "chat.send": {
    args: {
      workspaceId: string;
      tabId: string;
      text: string;
      from?: RelaySender;
      user?: boolean;
      images?: { mediaType: string; data: string }[];
      files?: { name: string; data: string }[];
      when?: "next" | "now" | "after";
      device?: string;
      submission?: { clientNonce: string; clientDeviceId: string };
      wait?: { receiptAt?: number };
    };
    result: {
      heldId?: string;
      itemKey?: string;
      rejected?: string;
      submissionId?: string;
      command?: { name: string; message?: string; tabId?: string };
    };
  };
  "chat.unqueue": {
    args: { workspaceId: string; tabId: string; id: string };
    result: { text: string };
  };
  "chat.editHeld": {
    args: {
      workspaceId: string;
      tabId: string;
      id: string;
      text: string;
      device?: string;
      from?: RelaySender;
    };
    result: Record<string, never>;
  };
  "chat.dropHeld": {
    args: { agentsOnly?: boolean };
    result: { dropped: number };
  };
  "chat.withdraw": {
    args: { workspaceId: string; tabId: string; itemKey: string };
    result: { withdrawn: boolean };
  };
  "chat.hurry": {
    args: { workspaceId: string; tabId: string };
    result: Record<string, never>;
  };
  "chat.export": {
    args: { workspaceId: string; tabId: string };
    result: { markdown: string };
  };
  "chat.entryItem": {
    args: { workspaceId: string; tabId: string; i: number };
    result: { itemKey: string; kind: string; text?: string };
  };
}
