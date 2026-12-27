import { z } from "zod";
import {
  IntegerSchema,
  NumberSchema,
  PositiveIntegerSchema,
} from "../../../packages/remote-protocol/src/validation";
import { BROWSER_FIND_TEXT_MAX } from "../browser/find";
import { BROWSER_LOGIN_FIELD_MAX } from "../browser/login";
import {
  RECORD_CHUNK_MAX_BYTES,
  RECORD_ENDINGS,
  RECORD_FRAMES_MAX_BYTES,
} from "../browser/recording";
import {
  DirEntrySchema,
  ExpectedFileStateSchema,
  FileReadBinaryResultSchema,
  FileReadResultSchema,
  FsChangedEventSchema,
  FsStatSchema,
  WriteFileResultSchema,
} from "../fs/types";
import {
  GitAutofetchIntervalMinSchema,
  GitAutofetchStateChangedSchema,
} from "../git/types-operations";
import { ReportedErrorSchema } from "../remote/bug-report";
import { SearchCompleteSchema, SearchProgressSchema, TextSearchQuerySchema } from "../search/types";
import { MediaPrivacyKindSchema, PrivacyItemSchema, PrivacyKindSchema } from "../system/privacy";
import { SystemStatsSchema } from "../system/stats";
import {
  ConnectionProfileFavoriteArgsSchema,
  ConnectionProfileIdArgsSchema,
  ConnectionProfileSaveArgsSchema,
  ConnectionProfileSchema,
  FolderBookmarkFavoriteArgsSchema,
  FolderBookmarkIdArgsSchema,
  FolderBookmarkRecordArgsSchema,
  FolderBookmarkSchema,
} from "../types/entry-points";
import { WorkspaceIdSchema as WorkspaceIdPrimitive, workspaceScoped } from "../types/workspace-id";
import { UrlSchema } from "../validation/string";

import { type ChannelDefinition, call, listen, stream } from "./contract-procedures";
import {
  FsMutationRelPathSchema,
  GitWorkspaceIdSchema,
  SystemAbsPathArgsSchema,
  SystemPathResultSchema,
} from "./contract-schemas";

export const appContracts = {
  autofetch: {
    call: {
      setSchedule: call(
        GitWorkspaceIdSchema.extend({ intervalMin: GitAutofetchIntervalMinSchema }),
        z.void(),
      ),
      pause: call(GitWorkspaceIdSchema, z.void()),
      resume: call(GitWorkspaceIdSchema, z.void()),
    },
    listen: {
      stateChanged: listen(GitAutofetchStateChangedSchema),
    },
  },

  fs: {
    call: {
      readdir: call(
        workspaceScoped({
          relPath: z.string(),
          includeHidden: z.boolean().optional(),
        }),
        z.array(DirEntrySchema),
      ),
      stat: call(
        workspaceScoped({ relPath: z.string(), followSymlink: z.boolean().optional() }),
        FsStatSchema,
      ),
      watch: call(
        workspaceScoped({ relPath: z.string(), panel: z.literal(true).optional() }),
        z.void(),
      ),
      unwatch: call(
        workspaceScoped({ relPath: z.string(), panel: z.literal(true).optional() }),
        z.void(),
      ),
      getExpanded: call(workspaceScoped({}), z.object({ relPaths: z.array(z.string()) })),
      setExpanded: call(workspaceScoped({ relPaths: z.array(z.string()) }), z.void()),
      readFile: call(workspaceScoped({ relPath: z.string() }), FileReadResultSchema),
      readBinary: call(workspaceScoped({ relPath: z.string() }), FileReadBinaryResultSchema),
      readRange: call(
        workspaceScoped({
          relPath: z.string(),
          offset: IntegerSchema.check(z.gte(0)),
          length: IntegerSchema.check(z.gte(0)),
        }),
        FileReadBinaryResultSchema,
      ),
      writeFile: call(
        workspaceScoped({
          relPath: z.string(),
          content: z.string(),
          bytes: z.string().optional(),
          expected: ExpectedFileStateSchema,
        }),
        WriteFileResultSchema,
      ),
      showItemInFolder: call(workspaceScoped({ relPath: z.string() }), z.void()),
      createFile: call(workspaceScoped({ relPath: z.string() }), z.void()),
      mkdir: call(
        workspaceScoped({
          relPath: z.string(),
          recursive: z.boolean().optional(),
        }),
        z.void(),
      ),
      unlink: call(workspaceScoped({ relPath: FsMutationRelPathSchema }), z.void()),
      rmdir: call(workspaceScoped({ relPath: FsMutationRelPathSchema }), z.void()),
      rename: call(
        workspaceScoped({
          fromRelPath: FsMutationRelPathSchema,
          toRelPath: FsMutationRelPathSchema,
          overwrite: z.boolean().optional(),
        }),
        z.void(),
      ),
      copyFile: call(
        workspaceScoped({
          fromRelPath: FsMutationRelPathSchema,
          toRelPath: FsMutationRelPathSchema,
          overwrite: z.boolean().optional(),
        }),
        z.void(),
      ),
      removeAll: call(workspaceScoped({ relPath: FsMutationRelPathSchema }), z.void()),
      trash: call(workspaceScoped({ relPath: FsMutationRelPathSchema }), z.void()),
      readExternal: call(workspaceScoped({ absolutePath: z.string() }), FileReadResultSchema),
      outsideExists: call(
        workspaceScoped({ absolutePath: z.string().min(1).max(4096) }),
        z.boolean(),
      ),
      grantOutside: call(
        workspaceScoped({
          owner: z.string().min(1).max(200),
          files: z.array(z.string().min(1).max(4096)).max(2000),
          dirs: z.array(z.string().min(1).max(4096)).max(200),
          opened: z.array(z.string().min(1).max(4096)).max(2000).optional(),
        }),
        z.void(),
      ),
    },
    listen: {
      changed: listen(FsChangedEventSchema),
    },
    stream: {
      searchText: stream(
        workspaceScoped({ query: TextSearchQuerySchema }),
        SearchProgressSchema,
        SearchCompleteSchema,
      ),
    },
  },

  system: {
    call: {
      openPathExternal: call(SystemAbsPathArgsSchema, SystemPathResultSchema),
      revealInOS: call(SystemAbsPathArgsSchema, SystemPathResultSchema),
      logsPath: call(z.void(), z.object({ path: z.string() })),
      openLogsFolder: call(z.void(), SystemPathResultSchema),
      openPrivacySettings: call(z.object({ kind: PrivacyKindSchema }), z.void()),
      privacyItems: call(z.void(), z.array(PrivacyItemSchema)),
      requestMediaAccess: call(z.object({ kind: MediaPrivacyKindSchema }), z.void()),
      folderBlocked: call(SystemAbsPathArgsSchema, z.boolean()),
      openNewWindow: call(z.void(), z.object({ ok: z.literal(true) })),
      stats: call(z.object({ workspaceId: z.string().optional() }), SystemStatsSchema.nullable()),
      fontNames: call(z.void(), z.object({ groups: z.array(z.array(z.string())) })),
      recordError: call(ReportedErrorSchema, z.void()),
    },
    listen: {
      woke: listen(z.object({ at: NumberSchema })),
      sleeping: listen(z.object({ at: NumberSchema })),
    },
  },

  window: {
    call: {
      minimize: call(z.void(), z.void()),
      toggleMaximize: call(z.void(), z.void()),
      close: call(z.void(), z.void()),
      closePrepared: call(
        z.object({
          attempt: PositiveIntegerSchema,
          saved: z.boolean(),
          notesUnsaved: z.boolean().optional(),
          recording: z.enum(["on", "paused"]).optional(),
          working: z.int().check(z.gte(0)).optional(),
        }),
        z.void(),
      ),
      isMaximized: call(z.void(), z.boolean()),
      showAppMenu: call(z.object({ x: NumberSchema, y: NumberSchema }), z.void()),
    },
    listen: {
      maximizedChanged: listen(z.object({ maximized: z.boolean() })),
      prepareClose: listen(
        z.object({ attempt: PositiveIntegerSchema, endRecording: z.boolean().optional() }),
      ),
    },
  },

  clipboard: {
    call: {
      writeText: call(z.object({ text: z.string() }), z.object({ ok: z.literal(true) })),
      writeImage: call(
        z.object({ pngDataUrl: z.string().startsWith("data:image/png;base64,") }),
        z.object({ ok: z.literal(true) }),
      ),
    },
    listen: {},
  },

  preview: {
    call: {
      putHtml: call(
        z.object({
          token: z.string().optional(),
          html: z.string(),
          scope: z.string().optional(),
          web: z.boolean(),
        }),
        z.object({ token: z.string(), url: z.string() }),
      ),
      openScope: call(
        z.object({
          workspaceId: z.string().min(1),
          dir: z.string().min(1).max(4096),
          page: z.string().max(4096),
          reads: z.boolean(),
        }),
        z.object({ scope: z.string(), base: z.string() }).nullable(),
      ),
      releaseHtml: call(z.object({ token: z.string() }), z.void()),
    },
    listen: {},
  },

  folderBookmark: {
    call: {
      list: call(z.void(), z.array(FolderBookmarkSchema)),
      record: call(FolderBookmarkRecordArgsSchema, z.void()),
      setFavorite: call(FolderBookmarkFavoriteArgsSchema, z.void()),
      remove: call(FolderBookmarkIdArgsSchema, z.void()),
    },
    listen: {},
  },

  connectionProfile: {
    call: {
      list: call(z.void(), z.array(ConnectionProfileSchema)),
      save: call(ConnectionProfileSaveArgsSchema, z.void()),
      setFavorite: call(ConnectionProfileFavoriteArgsSchema, z.void()),
      remove: call(ConnectionProfileIdArgsSchema, z.void()),
    },
    listen: {},
  },

  browser: {
    call: {
      create: call(
        z.object({
          tabId: z.guid(),
          viewId: z.guid(),
          workspaceId: WorkspaceIdPrimitive,
          url: UrlSchema,
          partition: z.string().min(1),
        }),
        z.void(),
      ),
      destroy: call(z.object({ tabId: z.guid(), viewId: z.guid() }), z.void()),
      setBounds: call(
        z.object({
          tabId: z.guid(),
          viewId: z.guid(),
          x: NumberSchema,
          y: NumberSchema,
          width: NumberSchema,
          height: NumberSchema,
        }),
        z.void(),
      ),
      setActive: call(
        z.object({ tabId: z.guid(), viewId: z.guid(), active: z.boolean() }),
        z.void(),
      ),
      navigate: call(z.object({ tabId: z.guid(), url: UrlSchema }), z.void()),
      goBack: call(z.object({ tabId: z.guid() }), z.void()),
      goForward: call(z.object({ tabId: z.guid() }), z.void()),
      reload: call(z.object({ tabId: z.guid(), ignoreCache: z.boolean().optional() }), z.void()),
      find: call(
        z.object({
          tabId: z.guid(),
          text: z.string().max(BROWSER_FIND_TEXT_MAX),
          forward: z.boolean(),
          next: z.boolean(),
        }),
        z.void(),
      ),
      answerLogin: call(
        z.object({
          tabId: z.guid(),
          id: z.guid(),
          username: z.string().max(BROWSER_LOGIN_FIELD_MAX).optional(),
          password: z.string().max(BROWSER_LOGIN_FIELD_MAX).optional(),
        }),
        z.void(),
      ),
      zoom: call(
        z.object({ tabId: z.guid(), direction: z.enum(["in", "out", "reset"]) }),
        z.void(),
      ),
      print: call(z.object({ tabId: z.guid() }), z.void()),
      openDevTools: call(z.object({ tabId: z.guid() }), z.void()),
      setDevToolsBounds: call(
        z.object({
          tabId: z.guid(),
          viewId: z.guid(),
          x: NumberSchema,
          y: NumberSchema,
          width: NumberSchema,
          height: NumberSchema,
        }),
        z.void(),
      ),
      recordChunk: call(
        z.object({
          recordingId: z.guid(),
          bytes: z.custom<Uint8Array>(
            (v) => v instanceof Uint8Array && v.byteLength <= RECORD_CHUNK_MAX_BYTES,
            "recording bytes",
          ),
        }),
        z.void(),
      ),
      recordFinish: call(
        z.object({
          recordingId: z.guid(),
          seconds: z.number().min(0),
          ended: z.enum(RECORD_ENDINGS),
          frames: z
            .custom<Uint8Array>(
              (v) => v instanceof Uint8Array && v.byteLength <= RECORD_FRAMES_MAX_BYTES,
              "frame sheet bytes",
            )
            .optional(),
        }),
        z.void(),
      ),
      suspendAll: call(z.object({ captureSnapshot: z.boolean() }), z.void()),
      resumeAll: call(z.object({}), z.void()),
    },
    listen: {
      navigated: listen(
        z.object({
          tabId: z.guid(),
          viewId: z.guid(),
          url: z.string(),
          canGoBack: z.boolean(),
          canGoForward: z.boolean(),
        }),
      ),
      loadingChanged: listen(
        z.object({ tabId: z.guid(), viewId: z.guid(), isLoading: z.boolean() }),
      ),
      loadFailureChanged: listen(
        z.object({
          tabId: z.guid(),
          viewId: z.guid(),
          failure: z
            .object({ url: z.string(), description: z.string(), code: z.number().optional() })
            .nullable(),
        }),
      ),
      refused: listen(
        z.object({
          tabId: z.guid(),
          viewId: z.guid(),
          url: z.string(),
          kind: z.string(),
          message: z.string(),
        }),
      ),
      closed: listen(z.object({ tabId: z.guid(), viewId: z.guid() })),
      titleUpdated: listen(z.object({ tabId: z.guid(), viewId: z.guid(), title: z.string() })),
      faviconUpdated: listen(
        z.object({
          tabId: z.guid(),
          viewId: z.guid(),
          favicons: z.array(z.string()).nullable(),
        }),
      ),
      snapshot: listen(
        z.discriminatedUnion("kind", [
          z.object({
            kind: z.literal("set"),
            tabId: z.guid(),
            viewId: z.guid(),
            dataUrl: z.string(),
          }),
          z.object({
            kind: z.literal("cleared"),
            tabId: z.guid(),
            viewId: z.guid(),
          }),
        ]),
      ),
      devtoolsToggled: listen(z.object({ tabId: z.guid(), viewId: z.guid(), open: z.boolean() })),
      focused: listen(z.object({ tabId: z.guid(), viewId: z.guid() })),
      focusUrl: listen(z.object({ tabId: z.guid(), viewId: z.guid() })),
      found: listen(
        z.object({ tabId: z.guid(), viewId: z.guid(), matches: z.number(), active: z.number() }),
      ),
      zoomChanged: listen(z.object({ tabId: z.guid(), viewId: z.guid(), percent: z.number() })),
      loginRequested: listen(
        z.object({
          tabId: z.guid(),
          viewId: z.guid(),
          request: z
            .object({ id: z.guid(), host: z.string(), realm: z.string(), proxy: z.boolean() })
            .nullable(),
        }),
      ),
      openTab: listen(
        z.object({
          tabId: z.guid(),
          viewId: z.guid(),
          url: UrlSchema,
          page: z.guid().optional(),
          private: z.boolean().optional(),
        }),
      ),
      downloaded: listen(z.object({ file: z.string() })),
    },
  },
} as const satisfies Record<string, ChannelDefinition>;
