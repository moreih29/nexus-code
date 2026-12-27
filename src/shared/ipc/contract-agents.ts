import { z } from "zod";
import { IntegerSchema } from "../../../packages/remote-protocol/src/validation";
import {
  BehaviorChangesSchema,
  BehaviorFileSchema,
  BehaviorWriteResultSchema,
} from "../agent-profiles/behavior";
import {
  ConnectionKeyChangeSchema,
  ConnectionKeyStatusSchema,
  ConnectionModelsResultSchema,
  ConnectionProbeSchema,
  ConnectionTestResultSchema,
} from "../agent-profiles/connection";
import { AgentProfileSchema, AgentProfilesSchema } from "../agent-profiles/profiles";
import { AgentProfileStatusSchema } from "../agent-profiles/status";
import { BrowserDownloadSchema } from "../browser/downloads";
import { SavedLoginListSchema, TabLoginsSchema } from "../browser/passwords";
import {
  BROWSER_BOOKMARK_TITLE_MAX,
  BROWSER_BOOKMARK_URL_MAX,
  BROWSER_PLACE_QUERY_MAX,
  BrowserBookmarkSchema,
  BrowserPlaceCountsSchema,
  BrowserPlaceSchema,
  BrowserVisitSchema,
  ChromeProfileIdSchema,
  ChromeProfileSchema,
  ChromeSignInsSchema,
} from "../browser/places";
import { BrowserProfileIdSchema } from "../browser/profiles";
import { InstructionTextSchema } from "../chat/instructions";
import {
  ACTIVITY_TEXT_MAX_CHARS,
  PermissionAnswerSchema,
  SessionActivitySchema,
} from "../claude/activity";
import { StatusEntrySchema } from "../claude/status";
import { CliUiRequestSchema, CliUiRespondArgsSchema, HeadlessBrowserSchema } from "../cli/ui";
import { KeychainStatusSchema } from "../keychain";
import { BrowserPermissionKindSchema } from "../security/browser-permissions";
import { TabActivityEntrySchema, TerminalWaitSchema } from "../sessions/agent-state";
import { MediaPrivacyKindSchema } from "../system/privacy";
import { ReleaseNotesResultSchema } from "../updates/release-notes";
import { UpdateProgressSchema, UpdateStatusSchema } from "../updates/status";
import { UrlSchema } from "../validation/string";

import { type ChannelDefinition, call, listen } from "./contract-procedures";

export const agentContracts = {
  keychain: {
    call: {
      status: call(z.void(), KeychainStatusSchema),
      claimPrompt: call(z.void(), z.object({ prompt: z.boolean(), status: KeychainStatusSchema })),
      answer: call(z.object({ open: z.boolean() }), KeychainStatusSchema),
      open: call(z.void(), KeychainStatusSchema),
    },
    listen: { changed: listen(KeychainStatusSchema) },
  },

  app: {
    call: {
      restart: call(z.object({ reason: z.string().min(1).max(120) }), z.void()),
    },
    listen: {},
  },

  claude: {
    call: {
      snapshot: call(z.object({}), z.array(StatusEntrySchema)),
      setActiveContext: call(
        z.object({
          workspaceId: z.string().nullable(),
          tabId: z.string().nullable(),
        }),
        z.void(),
      ),
      markSeen: call(
        z.object({
          workspaceId: z.string(),
          tabId: z.string(),
          completedAt: z.number().optional(),
          resultAt: z.number().optional(),
        }),
        z.void(),
      ),
      clearWorkspace: call(z.object({ workspaceId: z.string() }), z.void()),
      activity: call(
        z.object({ workspaceIds: z.array(z.string()) }),
        z.array(SessionActivitySchema),
      ),
      answerPermission: call(
        z.object({
          workspaceId: z.string(),
          tabId: z.string(),
          askId: z.string(),
          answer: PermissionAnswerSchema,
          message: z.string().max(ACTIVITY_TEXT_MAX_CHARS).optional(),
        }),
        z.boolean(),
      ),
      answeredInChat: call(
        z.object({ workspaceId: z.string(), tabId: z.string(), stopped: z.boolean() }),
        z.void(),
      ),
      stopPrintRun: call(
        z.object({ workspaceId: z.string(), tabId: z.string(), agentId: z.string() }),
        z.boolean(),
      ),
    },
    listen: {
      status: listen(StatusEntrySchema),
      cleared: listen(z.object({ workspaceId: z.string(), tabId: z.string() })),
    },
  },
  updates: {
    call: {
      check: call(z.object({ trigger: z.enum(["auto", "manual"]) }), z.void()),
      setIgnoredVersion: call(z.object({ version: z.string().nullable() }), z.void()),
      install: call(z.void(), z.void()),
      restart: call(z.void(), z.void()),
      openReleasePage: call(z.object({ url: UrlSchema }), z.void()),
      getStatus: call(
        z.void(),
        z.object({
          status: UpdateStatusSchema.nullable(),
          progress: UpdateProgressSchema.nullable(),
        }),
      ),
      openStorePage: call(z.void(), z.void()),
      releaseNotes: call(z.void(), ReleaseNotesResultSchema),
    },
    listen: {
      statusChanged: listen(UpdateStatusSchema),
      progress: listen(UpdateProgressSchema),
    },
  },
  browserPermission: {
    call: {
      respond: call(
        z.object({
          promptId: z.string(),
          decision: z.enum(["allow", "block"]),
          remember: z.boolean(),
        }),
        z.void(),
      ),
      cancel: call(z.object({ promptId: z.string() }), z.void()),
      listRemembered: call(
        z.object({ workspaceId: z.string().optional() }),
        z.array(
          z.object({
            workspaceId: z.string(),
            origin: z.string(),
            permission: BrowserPermissionKindSchema,
            decision: z.enum(["allow", "block"]),
            profile: z.string(),
          }),
        ),
      ),
      revoke: call(
        z.object({
          workspaceId: z.string(),
          origin: z.string(),
          permission: BrowserPermissionKindSchema,
          profile: z.string().max(20).optional(),
        }),
        z.void(),
      ),
    },
    listen: {
      prompt: listen(
        z.object({
          promptId: z.string(),
          workspaceId: z.string(),
          origin: z.string(),
          permissions: z.array(BrowserPermissionKindSchema),
        }),
      ),
      dismissed: listen(z.object({ promptId: z.string() })),
      rememberedChanged: listen(z.object({ workspaceId: z.string() })),
      systemDenied: listen(z.object({ kind: MediaPrivacyKindSchema })),
    },
  },

  browserProfiles: {
    call: {
      clear: call(z.object({ id: BrowserProfileIdSchema }), z.void()),
    },
    listen: {},
  },

  browserPlaces: {
    call: {
      search: call(
        z.object({
          query: z.string().max(BROWSER_PLACE_QUERY_MAX),
          profile: BrowserProfileIdSchema.optional(),
        }),
        z.array(BrowserPlaceSchema),
      ),
      counts: call(
        z.object({ profile: BrowserProfileIdSchema.optional() }),
        BrowserPlaceCountsSchema,
      ),
      clear: call(z.object({ profile: BrowserProfileIdSchema.optional() }), z.void()),
      chromeProfiles: call(z.void(), z.array(ChromeProfileSchema)),
      chromeBlocked: call(z.void(), z.boolean()),
      importChrome: call(
        z.object({ profile: ChromeProfileIdSchema, into: BrowserProfileIdSchema.optional() }),
        BrowserPlaceCountsSchema,
      ),
      bookmarks: call(
        z.object({ profile: BrowserProfileIdSchema.optional() }),
        z.array(BrowserBookmarkSchema),
      ),
      setBookmarked: call(
        z.object({
          url: z.string().max(BROWSER_BOOKMARK_URL_MAX),
          title: z.string().max(BROWSER_BOOKMARK_TITLE_MAX),
          on: z.boolean(),
          icon: z.string().max(BROWSER_BOOKMARK_URL_MAX).optional(),
          profile: BrowserProfileIdSchema.optional(),
        }),
        z.void(),
      ),
      removeBookmark: call(
        z.object({ id: z.string().max(100), profile: BrowserProfileIdSchema.optional() }),
        z.void(),
      ),
      renameBookmark: call(
        z.object({
          id: z.string().max(100),
          title: z.string().max(BROWSER_BOOKMARK_TITLE_MAX),
          profile: BrowserProfileIdSchema.optional(),
        }),
        z.void(),
      ),
      addBookmarkFolder: call(
        z.object({
          title: z.string().max(BROWSER_BOOKMARK_TITLE_MAX),
          parentId: z.string().max(100).nullable(),
          profile: BrowserProfileIdSchema.optional(),
        }),
        z.void(),
      ),
      moveBookmark: call(
        z.object({
          id: z.string().max(100),
          parentId: z.string().max(100).nullable(),
          beforeId: z.string().max(100).nullable(),
          profile: BrowserProfileIdSchema.optional(),
        }),
        z.void(),
      ),
      history: call(
        z.object({
          query: z.string().max(BROWSER_PLACE_QUERY_MAX),
          profile: BrowserProfileIdSchema.optional(),
        }),
        z.array(BrowserVisitSchema),
      ),
      removeVisit: call(
        z.object({
          url: z.string().max(BROWSER_BOOKMARK_URL_MAX),
          profile: BrowserProfileIdSchema.optional(),
        }),
        z.void(),
      ),
      clearVisits: call(
        z.object({ since: z.number().nonnegative(), profile: BrowserProfileIdSchema.optional() }),
        z.void(),
      ),
      chromeSignInsAvailable: call(z.void(), z.boolean()),
      chromeSyncChanged: call(z.void(), z.void()),
      importChromeSignIns: call(
        z.object({ profile: ChromeProfileIdSchema, into: BrowserProfileIdSchema.optional() }),
        ChromeSignInsSchema,
      ),
    },
    listen: {
      bookmarksChanged: listen(z.object({ profile: BrowserProfileIdSchema.optional() })),
    },
  },

  browserPasswords: {
    call: {
      available: call(z.void(), z.boolean()),
      chromeAvailable: call(z.void(), z.boolean()),
      unlock: call(z.void(), z.boolean()),
      list: call(z.void(), SavedLoginListSchema),
      forTab: call(z.object({ tabId: z.string().max(100) }), TabLoginsSchema),
      fill: call(z.object({ tabId: z.string().max(100), id: z.string().max(100) }), z.boolean()),
      saveFromTab: call(z.object({ tabId: z.string().max(100) }), z.boolean()),
      remove: call(z.object({ id: z.string().max(100) }), z.void()),
      importChrome: call(
        z.object({ profile: ChromeProfileIdSchema, into: BrowserProfileIdSchema.optional() }),
        z.object({ logins: z.number() }),
      ),
    },
    listen: {
      changed: listen(z.object({})),
    },
  },

  browserDownloads: {
    call: {
      list: call(z.void(), z.array(BrowserDownloadSchema)),
      cancel: call(z.object({ id: z.string().max(100) }), z.void()),
      open: call(z.object({ id: z.string().max(100) }), z.boolean()),
      show: call(z.object({ id: z.string().max(100) }), z.void()),
      clear: call(z.object({ partition: z.string().max(200) }), z.void()),
    },
    listen: {
      changed: listen(z.object({ downloads: z.array(BrowserDownloadSchema) })),
    },
  },

  cli: {
    call: {
      uiRespond: call(CliUiRespondArgsSchema, z.void()),
      workspaceGrants: call(
        z.void(),
        z.object({
          preallowed: z.array(z.guid()),
          sessions: z.array(
            z.object({
              id: z.guid(),
              workspaceId: z.guid(),
              fromWorkspaceId: z.guid(),
              fromTabId: z.guid(),
            }),
          ),
        }),
      ),
      setWorkspaceGrant: call(z.object({ workspaceId: z.guid(), allowed: z.boolean() }), z.void()),
      revokeSessionGrant: call(z.object({ id: z.guid() }), z.void()),
      sessionsChanged: call(z.object({ revision: z.number().int().nonnegative() }), z.void()),
      activity: call(z.object({}), z.array(TabActivityEntrySchema)),
      waits: call(z.object({}), z.array(TerminalWaitSchema)),
      pickElement: call(
        z.object({ tabId: z.guid() }),
        z.union([z.object({ text: z.string() }), z.object({ cancelled: z.string() })]),
      ),
      cancelPick: call(z.object({ tabId: z.guid() }), z.void()),
      headlessBrowsers: call(z.object({}), z.array(HeadlessBrowserSchema)),
    },
    listen: {
      uiRequest: listen(CliUiRequestSchema),
      headlessBrowsersChanged: listen(z.object({ pages: z.array(HeadlessBrowserSchema) })),
    },
  },

  agentProfiles: {
    call: {
      home: call(
        z.void(),
        z.object({
          home: z.string(),
          defaultDirs: z.object({ claude: z.string(), codex: z.string() }),
        }),
      ),
      connectionKeyStatus: call(
        z.object({
          profileId: z.string().max(64).optional(),
          target: z.string().max(4200).optional(),
        }),
        ConnectionKeyStatusSchema,
      ),
      connectionSave: call(
        z.object({
          profile: AgentProfileSchema,
          key: ConnectionKeyChangeSchema.optional(),
          instructions: InstructionTextSchema.optional(),
        }),
        AgentProfilesSchema,
      ),
      connectionDiscover: call(ConnectionProbeSchema, ConnectionModelsResultSchema),
      connectionTest: call(
        ConnectionProbeSchema.extend({ model: z.string().trim().min(1).max(256) }),
        ConnectionTestResultSchema,
      ),
      status: call(z.object({ profileId: z.string().max(64) }), AgentProfileStatusSchema),
      prepare: call(
        z.object({ profileId: z.string().max(64) }),
        z.object({ dir: z.string(), linked: z.array(z.string()), failed: z.array(z.string()) }),
      ),
      inspect: call(
        z.object({ agent: z.enum(["claude", "codex"]), dir: z.string().max(4096) }),
        z.object({ exists: z.boolean(), linked: z.array(z.string()) }),
      ),
      loginStart: call(
        z.object({ profileId: z.string().max(64) }),
        z.object({ id: z.string(), command: z.string() }),
      ),
      loginInput: call(z.object({ id: z.string().max(64), text: z.string().max(4096) }), z.void()),
      loginCancel: call(z.object({ id: z.string().max(64) }), z.void()),
      openUrl: call(z.object({ url: UrlSchema.max(8192) }), z.void()),
      readBehavior: call(
        z.object({ profileId: z.string().max(64), prepare: z.boolean().optional() }),
        BehaviorFileSchema,
      ),
      writeBehavior: call(
        z.object({
          profileId: z.string().max(64),
          version: z.string().max(128),
          changes: BehaviorChangesSchema,
        }),
        BehaviorWriteResultSchema,
      ),
      unshareBehavior: call(
        z.object({ profileId: z.string().max(64) }),
        z.object({ path: z.string() }),
      ),
    },
    listen: {
      loginOutput: listen(z.object({ id: z.string(), text: z.string() })),
      loginExit: listen(z.object({ id: z.string(), code: IntegerSchema.nullable() })),
    },
  },
} as const satisfies Record<string, ChannelDefinition>;
