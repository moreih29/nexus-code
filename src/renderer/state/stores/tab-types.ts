import type { EditorInput } from "@/services/editor/types";
import type { AppMessage, RelayedMessage, TerminalOpener } from "../../../shared/chat/relay";
import type { ShellChoice } from "../../../shared/pty/shell";
import type {
  ChatAttachments,
  ChatChosen,
  CodexFork,
  LimitResume,
  NoteTabProps,
  ProfileMove,
} from "../../../shared/types/layout";
import type {
  BrowserTabPayload,
  DiffTabPayload,
  GitCommitTabPayload,
} from "../../../shared/types/tab";
import type { PeerSubmission } from "../../services/chat/transport/submission";

export interface TerminalTabProps {
  cwd: string;
  shell?: ShellChoice;
  profile?: string;
  openedBy?: TerminalOpener;
  dead?: boolean;
}

export interface UntitledTabProps {
  untitledIndex: number;
}

export type EditorTabProps = EditorInput;
export type DiffTabProps = DiffTabPayload;
export type GitCommitTabProps = GitCommitTabPayload;
export type BrowserTabProps = BrowserTabPayload;
export type { NoteTabProps };

export interface ClaudeTabProps {
  cwd: string;
  openedBy?: TerminalOpener;
  instructions?: string;
  sessionId?: string;
  fork?: { sessionId: string; at?: string; title?: string; profileId?: string };
  profileId?: string;
  moves?: readonly ProfileMove[];
  relayed?: readonly RelayedMessage[];
  fromApp?: readonly AppMessage[];
  peerSubmissions?: Readonly<Record<string, PeerSubmission>>;
  chosen?: ChatChosen;
  limitResume?: LimitResume;
  attachments?: ChatAttachments;
}

export interface CodexTabProps {
  cwd: string;
  openedBy?: TerminalOpener;
  instructions?: string;
  threadId?: string;
  temporaryThread?: true;
  fork?: CodexFork;
  profileId?: string;
  moves?: readonly ProfileMove[];
  relayed?: readonly RelayedMessage[];
  fromApp?: readonly AppMessage[];
  peerSubmissions?: Readonly<Record<string, PeerSubmission>>;
  chosen?: ChatChosen;
  limitResume?: LimitResume;
  attachments?: ChatAttachments;
}

export interface TabBase {
  id: string;
  openedAt?: number;
  title: string;
  defaultTitle: string;
  customTitle?: string;
  processTitle?: string;
  isPreview: boolean;
  isPinned: boolean;
}

export function computeDisplayTitle(parts: {
  defaultTitle: string;
  customTitle?: string;
  processTitle?: string;
}): string {
  return parts.customTitle ?? parts.processTitle ?? parts.defaultTitle;
}

export interface EditorTab extends TabBase {
  type: "editor";
  props: EditorTabProps;
  viewMode?: "raw" | "preview";
}

export interface DiffTab extends TabBase {
  type: "editor.diff";
  props: DiffTabProps;
}

export interface TerminalTab extends TabBase {
  type: "terminal";
  props: TerminalTabProps;
}

export interface GitCommitTab extends TabBase {
  type: "git.commit";
  props: GitCommitTabProps;
}

export interface UntitledTab extends TabBase {
  type: "untitled";
  props: UntitledTabProps;
}

export interface BrowserTab extends TabBase {
  type: "browser";
  props: BrowserTabProps;
}

export interface NoteTab extends TabBase {
  type: "note";
  props: NoteTabProps;
}

export interface ClaudeTab extends TabBase {
  type: "claude";
  props: ClaudeTabProps;
}

export interface CodexTab extends TabBase {
  type: "codex";
  props: CodexTabProps;
}

export type Tab =
  | EditorTab
  | DiffTab
  | TerminalTab
  | GitCommitTab
  | UntitledTab
  | BrowserTab
  | NoteTab
  | ClaudeTab
  | CodexTab;

export type CreateTabArgs =
  | { type: "editor"; props: EditorTabProps }
  | { type: "editor.diff"; props: DiffTabProps }
  | { type: "git.commit"; props: GitCommitTabProps }
  | { type: "terminal"; props: TerminalTabProps }
  | { type: "untitled"; props: UntitledTabProps }
  | { type: "browser"; props: BrowserTabProps; id?: string }
  | { type: "note"; props: NoteTabProps }
  | { type: "claude"; props: ClaudeTabProps }
  | { type: "codex"; props: CodexTabProps };
