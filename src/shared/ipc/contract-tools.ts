import { z } from "zod";
import {
  IntegerSchema,
  NonnegativeIntegerSchema,
  PositiveIntegerSchema,
} from "../../../packages/remote-protocol/src/validation";
import { AgentProfilesSchema } from "../agent-profiles/profiles";
import {
  AgentInstructionsSchema,
  ChatInstructionHistorySchema,
  InstructionEditSchema,
} from "../chat/instructions";
import { FileReadResultSchema } from "../fs/types";
import {
  AskpassPromptSchema,
  BranchListSchema,
  CommitResultSchema,
  GitBlobChunkSchema,
  GitBlobCompleteSchema,
  GitCherryPickResultSchema,
  GitContinueOpResultSchema,
  GitFastForwardResultSchema,
  GitFetchAllResultSchema,
  GitIgnoreAppendResultSchema,
  GitMarkResolvedResultSchema,
  GitMergeResultSchema,
  GitOpenFileAtHeadResultSchema,
  GitRebaseResultSchema,
  GitStatusSchema,
  GitSyncResultSchema,
  PullResultSchema,
  PushResultSchema,
  RepoInfoSchema,
} from "../git/types";
import {
  AskpassRespondArgsSchema,
  CommitDetailSchema,
  CommitSearchResultSchema,
  DiffChunkSchema,
  DiffCompleteSchema,
  DiffSpecSchema,
  GitChangeStatsSchema,
  GitEditorPromptSchema,
  GitEditorSaveArgsSchema,
  GitHelperPromptIdArgsSchema,
  GitLogScopeSchema,
  GitPanelStateSchema,
  LogChunkSchema,
  LogCompleteSchema,
  RemoteTagSchema,
  StashEntrySchema,
  TagSchema,
} from "../git/types-operations";
import { CommandIdSchema } from "../keybindings/commands";
import { KeybindingOverridesSchema } from "../keybindings/overrides";
import {
  CompletionArgsSchema,
  CompletionItemSchema,
  CompletionListSchema,
  CompletionResolveArgsSchema,
  DocumentHighlightSchema,
  DocumentSymbolSchema,
  HoverResultSchema,
  LocationSchema,
  LspBootstrapProgressEventSchema,
  LspServerEventSchema,
  ReferencesArgsSchema,
  SemanticTokensArgsSchema,
  SemanticTokensResultSchema,
  SignatureHelpArgsSchema,
  SignatureHelpSchema,
  SymbolInformationSchema,
  TextDocumentPositionArgsSchema,
  WorkspaceSymbolArgsSchema,
} from "../lsp";
import { LspPresetLanguageIdSchema } from "../lsp/config";
import { LspLanguageSettingsSchema, LspSettingsSchema } from "../lsp/settings";
import { LspLogEntrySchema, LspServerMemorySchema, LspServerStatusSchema } from "../lsp/status";
import { RecordingSummarySettingsSchema } from "../notes/summary";
import { CustomShellSchema, ShellChoiceSchema } from "../pty/shell";
import { AppStateSchema } from "../types/app-state";
import {
  PanelGetViewOptionsArgsSchema,
  PanelSetViewOptionsArgsSchema,
  PanelViewOptionsSchema,
} from "../types/panel";
import { WorkspaceIdSchema as WorkspaceIdPrimitive } from "../types/workspace-id";
import { partialWithoutDefaults } from "../validation/partial";

import { type ChannelDefinition, call, listen, stream } from "./contract-procedures";
import {
  GitAddRemoteArgsSchema,
  GitBranchTargetArgsSchema,
  GitCherryPickArgsSchema,
  GitCommitSearchArgsSchema,
  GitCommitShaArgsSchema,
  GitCreateTagArgsSchema,
  GitDeleteRemoteBranchArgsSchema,
  GitDeleteRemoteTagArgsSchema,
  GitDiscardChangesArgsSchema,
  GitFastForwardBranchArgsSchema,
  GitListRemoteTagsArgsSchema,
  GitMarkResolvedArgsSchema,
  GitMergeArgsSchema,
  GitPushTagsArgsSchema,
  GitRebaseArgsSchema,
  GitRelPathArgsSchema,
  GitRelPathsArgsSchema,
  GitRemoteTargetArgsSchema,
  GitRenameBranchArgsSchema,
  GitResetSoftArgsSchema,
  GitSetPanelStateArgsSchema,
  GitSetUpstreamArgsSchema,
  GitStashGroupArgsSchema,
  GitStashIndexArgsSchema,
  GitTagTargetArgsSchema,
  GitWorkspaceIdSchema,
  LspApplyEditEventSchema,
  LspApplyEditResultArgsSchema,
  LspDiagnosticsEventSchema,
  LspDidChangeArgsSchema,
  LspDidOpenArgsSchema,
  LspDidSaveArgsSchema,
  LspWorkspaceResetEventSchema,
  LspWorkspaceScopedUriSchema,
} from "./contract-schemas";

export const toolContracts = {
  lsp: {
    call: {
      didOpen: call(LspDidOpenArgsSchema, z.void()),
      didChange: call(LspDidChangeArgsSchema, z.void()),
      didSave: call(LspDidSaveArgsSchema, z.void()),
      didClose: call(LspWorkspaceScopedUriSchema, z.void()),
      hover: call(TextDocumentPositionArgsSchema, HoverResultSchema.nullable()),
      definition: call(TextDocumentPositionArgsSchema, z.array(LocationSchema)),
      completion: call(CompletionArgsSchema, CompletionListSchema),
      completionResolve: call(CompletionResolveArgsSchema, CompletionItemSchema),
      signatureHelp: call(SignatureHelpArgsSchema, SignatureHelpSchema.nullable()),
      references: call(ReferencesArgsSchema, z.array(LocationSchema)),
      documentHighlight: call(TextDocumentPositionArgsSchema, z.array(DocumentHighlightSchema)),
      documentSymbol: call(LspWorkspaceScopedUriSchema, z.array(DocumentSymbolSchema)),
      workspaceSymbol: call(WorkspaceSymbolArgsSchema, z.array(SymbolInformationSchema)),
      semanticTokens: call(SemanticTokensArgsSchema, SemanticTokensResultSchema.nullable()),
      applyEditResult: call(LspApplyEditResultArgsSchema, z.void()),
      setEnabled: call(z.object({ enabled: z.boolean() }), z.void()),
      setLanguageSettings: call(
        z.object({ languageId: LspPresetLanguageIdSchema, settings: LspLanguageSettingsSchema }),
        z.void(),
      ),
      setMaxActiveWorkspaces: call(
        z.object({ count: LspSettingsSchema.shape.maxActiveWorkspaces }),
        z.void(),
      ),
      setWorkspaceLanguageEnabled: call(
        z.object({
          workspaceId: WorkspaceIdPrimitive,
          languageId: LspPresetLanguageIdSchema,
          enabled: z.boolean(),
        }),
        z.void(),
      ),
      restartServer: call(
        z.object({ workspaceId: WorkspaceIdPrimitive, languageId: LspPresetLanguageIdSchema }),
        z.void(),
      ),
      serverStatuses: call(z.void(), z.array(LspServerStatusSchema)),
      serverLog: call(
        z.object({
          workspaceId: WorkspaceIdPrimitive,
          languageId: z.string(),
          afterSeq: IntegerSchema.optional(),
        }),
        z.array(LspLogEntrySchema),
      ),
      serverMemory: call(
        z.object({ workspaceId: WorkspaceIdPrimitive }),
        z.array(LspServerMemorySchema),
      ),
    },
    listen: {
      diagnostics: listen(LspDiagnosticsEventSchema),
      applyEdit: listen(LspApplyEditEventSchema),
      serverEvent: listen(LspServerEventSchema),
      "bootstrap.progress": listen(LspBootstrapProgressEventSchema),
      workspaceReset: listen(LspWorkspaceResetEventSchema),
      settingsChanged: listen(LspSettingsSchema),
      serverStatus: listen(LspServerStatusSchema),
    },
  },

  dialog: {
    call: {
      showOpenFile: call(
        z.object({
          title: z.string().optional(),
          defaultPath: z.string().optional(),
          filters: z
            .array(z.object({ name: z.string(), extensions: z.array(z.string()) }))
            .optional(),
        }),
        z.object({ canceled: z.boolean(), filePaths: z.array(z.string()) }),
      ),
      showOpenDirectory: call(
        z.object({
          title: z.string().optional(),
          defaultPath: z.string().optional(),
        }),
        z.object({ canceled: z.boolean(), filePaths: z.array(z.string()) }),
      ),
      showSaveDialog: call(
        z
          .object({
            title: z.string().optional(),
            defaultPath: z.string().optional(),
            filters: z
              .array(z.object({ name: z.string(), extensions: z.array(z.string()) }))
              .optional(),
          })
          .optional(),
        z.object({ canceled: z.boolean(), filePath: z.string().optional() }),
      ),
    },
    listen: {},
  },

  settings: {
    call: {},
    listen: {},
  },

  appState: {
    call: {
      get: call(z.void(), AppStateSchema),
      set: call(
        partialWithoutDefaults(
          AppStateSchema.omit({
            rememberedVoices: true,
            keychainSignature: true,
            cliPreallowedWorkspaces: true,
            pickedNetworkFiles: true,
          }),
        ).extend({
          instructionEdits: z.array(InstructionEditSchema).optional(),
        }),
        z.void(),
      ),
    },
    listen: {
      languageChanged: listen(z.object({ language: z.enum(["en", "ko"]) })),
      noteSummaryChanged: listen(RecordingSummarySettingsSchema),
      keybindingsChanged: listen(z.object({ overrides: KeybindingOverridesSchema })),
      editorKeybindingsChanged: listen(z.object({ overrides: KeybindingOverridesSchema })),
      terminalShellsChanged: listen(
        z.object({
          shell: ShellChoiceSchema.optional(),
          customShells: z.array(CustomShellSchema),
        }),
      ),
      agentProfilesChanged: listen(
        z.object({
          config: AgentProfilesSchema,
          connectionChangedProfileId: z.string().max(64).optional(),
        }),
      ),
      agentInstructionsChanged: listen(z.object({ config: AgentInstructionsSchema })),
      chatInstructionHistoryChanged: listen(ChatInstructionHistorySchema),
    },
  },

  command: {
    call: {},
    listen: {
      invoke: listen(z.object({ id: CommandIdSchema })),
    },
  },

  panel: {
    call: {
      getViewOptions: call(PanelGetViewOptionsArgsSchema, PanelViewOptionsSchema),
      setViewOptions: call(PanelSetViewOptionsArgsSchema, z.void()),
    },
    listen: {},
  },

  askpass: {
    call: {
      respond: call(AskpassRespondArgsSchema, z.void()),
      cancel: call(GitHelperPromptIdArgsSchema, z.void()),
    },
    listen: {
      prompt: listen(AskpassPromptSchema),
      closed: listen(GitHelperPromptIdArgsSchema),
    },
  },

  editor: {
    call: {
      save: call(GitEditorSaveArgsSchema, z.void()),
      cancel: call(GitHelperPromptIdArgsSchema, z.void()),
    },
    listen: {
      prompt: listen(GitEditorPromptSchema),
      closed: listen(GitHelperPromptIdArgsSchema),
    },
  },

  git: {
    call: {
      getRepoInfo: call(GitWorkspaceIdSchema, RepoInfoSchema),
      refreshDetection: call(GitWorkspaceIdSchema, RepoInfoSchema),
      init: call(GitWorkspaceIdSchema, RepoInfoSchema),
      getStatus: call(GitWorkspaceIdSchema, GitStatusSchema),
      getChangeStats: call(
        GitWorkspaceIdSchema.extend({ base: z.string().min(1).optional() }),
        GitChangeStatsSchema,
      ),
      stage: call(GitRelPathsArgsSchema, z.void()),
      unstage: call(GitRelPathsArgsSchema, z.void()),
      stageContent: call(GitRelPathArgsSchema.extend({ content: z.string() }), z.void()),
      discardChanges: call(GitDiscardChangesArgsSchema, z.void()),
      commit: call(
        GitWorkspaceIdSchema.extend({
          message: z.string(),
          amend: z.boolean().optional(),
          sign: z.boolean().optional(),
          signoff: z.boolean().optional(),
          noVerify: z.boolean().optional(),
        }),
        CommitResultSchema,
      ),
      commitAmend: call(
        GitWorkspaceIdSchema.extend({
          message: z.string().optional(),
          sign: z.boolean().optional(),
          signoff: z.boolean().optional(),
          noVerify: z.boolean().optional(),
        }),
        CommitResultSchema,
      ),
      undoLastCommit: call(GitWorkspaceIdSchema, z.void()),
      commitEmpty: call(
        GitWorkspaceIdSchema.extend({
          message: z.string(),
          sign: z.boolean().optional(),
          signoff: z.boolean().optional(),
          noVerify: z.boolean().optional(),
        }),
        CommitResultSchema,
      ),
      checkout: call(GitWorkspaceIdSchema.extend({ ref: z.string().min(1) }), z.void()),
      checkoutTracking: call(
        GitWorkspaceIdSchema.extend({ remoteRef: z.string().min(1) }),
        z.void(),
      ),
      createBranch: call(
        GitWorkspaceIdSchema.extend({
          name: z.string().min(1),
          fromRef: z.string().min(1).optional(),
          checkout: z.boolean().optional(),
        }),
        z.void(),
      ),
      deleteBranch: call(
        GitBranchTargetArgsSchema.extend({
          force: z.boolean().optional(),
        }),
        z.void(),
      ),
      deleteRemoteBranch: call(GitDeleteRemoteBranchArgsSchema, z.void()),
      renameBranch: call(GitRenameBranchArgsSchema, z.void()),
      setUpstream: call(GitSetUpstreamArgsSchema, z.void()),
      fastForwardBranch: call(GitFastForwardBranchArgsSchema, GitFastForwardResultSchema),
      merge: call(GitMergeArgsSchema, GitMergeResultSchema),
      rebase: call(GitRebaseArgsSchema, GitRebaseResultSchema),
      cherryPick: call(GitCherryPickArgsSchema, GitCherryPickResultSchema),
      commitDetail: call(GitCommitShaArgsSchema, CommitDetailSchema),
      searchCommits: call(GitCommitSearchArgsSchema, CommitSearchResultSchema),
      checkoutDetached: call(GitCommitShaArgsSchema, z.void()),
      resetSoft: call(GitResetSoftArgsSchema, z.void()),
      abortOp: call(GitWorkspaceIdSchema, z.void()),
      continueOp: call(GitWorkspaceIdSchema, GitContinueOpResultSchema),
      markResolved: call(GitMarkResolvedArgsSchema, GitMarkResolvedResultSchema),
      addRemote: call(GitAddRemoteArgsSchema, z.void()),
      removeRemote: call(GitRemoteTargetArgsSchema, z.void()),
      listBranches: call(GitWorkspaceIdSchema, BranchListSchema),
      listTags: call(GitWorkspaceIdSchema, z.array(TagSchema)),
      listRemoteTags: call(GitListRemoteTagsArgsSchema, z.array(RemoteTagSchema)),
      createTag: call(GitCreateTagArgsSchema, z.void()),
      deleteTag: call(GitTagTargetArgsSchema, z.void()),
      deleteRemoteTag: call(GitDeleteRemoteTagArgsSchema, z.void()),
      pushTags: call(GitPushTagsArgsSchema, z.void()),
      fetch: call(GitWorkspaceIdSchema.extend({ remote: z.string().min(1).optional() }), z.void()),
      fetchAll: call(GitWorkspaceIdSchema, GitFetchAllResultSchema),
      pull: call(GitWorkspaceIdSchema, PullResultSchema),
      push: call(
        GitWorkspaceIdSchema.extend({
          force: z.boolean().optional(),
          publish: z.boolean().optional(),
        }),
        PushResultSchema,
      ),
      sync: call(GitWorkspaceIdSchema, GitSyncResultSchema),
      stash: call(GitWorkspaceIdSchema.extend({ message: z.string().optional() }), z.void()),
      stashPop: call(GitWorkspaceIdSchema, z.void()),
      stashList: call(GitWorkspaceIdSchema, z.array(StashEntrySchema)),
      stashApply: call(GitStashIndexArgsSchema, z.void()),
      stashDrop: call(GitStashIndexArgsSchema, z.void()),
      stashGroup: call(GitStashGroupArgsSchema, z.void()),
      getFileContent: call(
        GitWorkspaceIdSchema.extend({
          ref: z.string().min(1),
          relPath: z.string().min(1),
        }),
        FileReadResultSchema,
      ),
      openFileAtHead: call(GitRelPathArgsSchema, GitOpenFileAtHeadResultSchema),
      addToGitignore: call(GitRelPathArgsSchema, GitIgnoreAppendResultSchema),
      checkIgnore: call(GitRelPathsArgsSchema, z.object({ ignored: z.array(z.string()) })),
      getPanelState: call(GitWorkspaceIdSchema, GitPanelStateSchema),
      setPanelState: call(GitSetPanelStateArgsSchema, z.void()),
    },
    listen: {
      repoInfoChanged: listen(GitWorkspaceIdSchema.extend({ info: RepoInfoSchema })),
      statusChanged: listen(GitWorkspaceIdSchema.extend({ status: GitStatusSchema })),
    },
    stream: {
      log: stream(
        GitWorkspaceIdSchema.extend({
          ref: z.string().min(1).optional(),
          scope: GitLogScopeSchema.optional(),
          afterSha: z.string().min(1).optional(),
          grep: z.string().min(1).optional(),
          skip: NonnegativeIntegerSchema.optional(),
          limit: PositiveIntegerSchema.optional(),
        }),
        LogChunkSchema,
        LogCompleteSchema,
      ),
      diff: stream(
        GitWorkspaceIdSchema.extend({ spec: DiffSpecSchema }),
        DiffChunkSchema,
        DiffCompleteSchema,
      ),
      getFileBlob: stream(
        GitWorkspaceIdSchema.extend({
          ref: z.string().min(1),
          relPath: z.string().min(1),
        }),
        GitBlobChunkSchema,
        GitBlobCompleteSchema,
      ),
      stashShow: stream(GitStashIndexArgsSchema, DiffChunkSchema, DiffCompleteSchema),
    },
  },
} as const satisfies Record<string, ChannelDefinition>;
