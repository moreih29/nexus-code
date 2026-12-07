import type { ConnectionKeys } from "./features/agent-profiles/connection-keys";
import type { ChatHost } from "./features/chat/host";
import type { CliRemote } from "./features/cli/context";
import type { CliFeature } from "./features/cli/feature-options";
import type { PeerFileReader } from "./features/custom-protocols/nexus-workspace";
import type { AgentFsWatcher } from "./features/fs/bridge/agent-watch";
import type { AgentGitWatcher } from "./features/git/bridge/agent-watch";
import type { GitAutofetchScheduler } from "./features/git/domain/autofetch";
import type { GitHelpersIpcManager } from "./features/git/domain/helpers/ipc";
import type { GitRegistry } from "./features/git/domain/registry";
import type { StatusCoalescer } from "./features/git/domain/status-coalescer";
import type { KeychainControl } from "./features/keychain/gate";
import type { LspHostHandle } from "./features/lsp/host";
import type { registerRememberedVoices } from "./features/notes/remembered-voices";
import type { NotesFeature } from "./features/notes/support";
import type { PortForwards } from "./features/pty/forwards";
import type { PortWatcher } from "./features/pty/ports";
import type { PtyHostHandle } from "./features/pty/types";
import type { UpdatesDomainHandle } from "./features/updates";
import type { beginRun } from "./infra/run-log";

export interface Live {
  reopenAppWindow: (() => void) | null;
  quitStarted: boolean;
  quitReady: boolean;
  currentRun: ReturnType<typeof beginRun> | null;
  stopLoopMonitor: (() => void) | null;
  lspHost: LspHostHandle | null;
  agentPtyHost: PtyHostHandle | null;
  chatHost: ChatHost | null;
  agentProfiles: { dispose(): void } | null;
  profileConnectionKeys: ConnectionKeys | undefined;
  keychain: KeychainControl | undefined;
  keychainChannel: { dispose(): void } | undefined;
  remote: {
    themeChanged(): void;
    wake(): void;
    consentsChanged(): void;
    forgetWorkspace(workspaceId: string): void;
    cli: CliRemote;
    peerFiles: PeerFileReader;
    dispose(): void;
  } | null;
  rememberedVoices: ReturnType<typeof registerRememberedVoices> | undefined;
  notesFeature: NotesFeature | null;
  disposeClaudeFeature: (() => void) | null;
  cliFeature: CliFeature | null;
  portWatcher: PortWatcher | null;
  portForwards: PortForwards | null;
  gitRegistry: GitRegistry | null;
  gitWatcher: AgentGitWatcher | null;
  gitStatusCoalescer: StatusCoalescer | null;
  gitHelpersIpc: GitHelpersIpcManager | null;
  gitAutofetch: GitAutofetchScheduler | null;
  agentFsWatcher: AgentFsWatcher | null;
  updatesHandle: UpdatesDomainHandle | null;
}

export const live: Live = {
  reopenAppWindow: null,
  quitStarted: false,
  quitReady: false,
  currentRun: null,
  stopLoopMonitor: null,
  lspHost: null,
  agentPtyHost: null,
  chatHost: null,
  agentProfiles: null,
  profileConnectionKeys: undefined,
  keychain: undefined,
  keychainChannel: undefined,
  remote: null,
  rememberedVoices: undefined,
  notesFeature: null,
  disposeClaudeFeature: null,
  cliFeature: null,
  portWatcher: null,
  portForwards: null,
  gitRegistry: null,
  gitWatcher: null,
  gitStatusCoalescer: null,
  gitHelpersIpc: null,
  gitAutofetch: null,
  agentFsWatcher: null,
  updatesHandle: null,
};
