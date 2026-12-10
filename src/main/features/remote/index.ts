import { join } from "node:path";
import { app, shell } from "electron";
import { renderSVG } from "uqr";
import { RELAY_VERSION, RpcErrorCode } from "../../../../packages/remote-protocol/src";
import { createLogger } from "../../../shared/log/main";
import { remoteAccountKey } from "../../../shared/remote/account";
import { bugReportOsVersion } from "../../../shared/remote/bug-report";
import type { RoomState } from "../../../shared/remote/room";
import { broadcast, register } from "../../infra/ipc-router/index";
import { appErrors } from "../../infra/recent-errors";
import type { CliRemote } from "../cli/context";
import type { PeerFileReader } from "../custom-protocols/nexus-workspace";
import { SEALED_FILES } from "../keychain/files";
import { voiceCollector } from "../voice-terms";
import { showAppWindow } from "../window/app-windows";
import { RemoteAccount, SavedAccountSchema } from "./account";
import { accountCalls } from "./account-calls";
import { roomKeyOf } from "./account-key";
import { AccountKeys } from "./account-keys";
import { SavedKeySchema } from "./account-keys-support";
import { AgentGate } from "./agent-gate";
import { Attachments } from "./attachments";
import { BugReportDrafts, StoredBugReportDraftSchema } from "./bug-report-drafts";
import { BugReports } from "./bug-reports";
import { ChatWatches } from "./chat-watches";
import { FileGrants } from "./file-grants";
import { FileWrites } from "./file-writes";
import { untrackedReader } from "./files-real";
import { installIdAt } from "./install-id";
import { Pairing } from "./pairing";
import { peerCalls } from "./peer-calls";
import { PeerFileGrants } from "./peer-file-grants";
import { PeerFileReads } from "./peer-file-reads";
import { dropPeerHolds } from "./peer-holds";
import { PEER_READ_METHODS, peerReadCalls } from "./peer-read-calls";
import { PhonePush } from "./phone-push";
import { RelayConnection } from "./relay-connection";
import {
  askPeer,
  peerUpdates,
  type RemoteChannelOptions,
  roomDevices,
  shrinkImage,
  signInOptions,
} from "./remote-support";
import { SocketRetryAfter } from "./retry-after";
import { RemoteRoom, RpcFailure } from "./room";
import { returnToProxy } from "./route";
import { SealedFile } from "./sealed-file";
import { servesWith, serveWith } from "./serve";
import { remoteServer, remoteWays } from "./server";
import { snapshotSessions } from "./serving/sessions";
import { SessionWatches } from "./session-watches";
import { TaskGit } from "./task-git";
import { TerminalWatches } from "./terminal-watches";
import { askTicket } from "./ticket";
import { Uploads } from "./uploads";
import { VoiceSessions } from "./voice";
import { listedComputers, VoiceNames } from "./voice-names";

const log = createLogger("remote-index");

export async function registerRemoteChannel(options: RemoteChannelOptions): Promise<{
  account: RemoteAccount;
  keys: AccountKeys;
  themeChanged(): void;
  wake(): void;
  consentsChanged(): void;
  forgetWorkspace(workspaceId: string): void;
  cli: CliRemote;
  peerFiles: PeerFileReader;
  dispose(): void;
}> {
  const { keychain } = options;
  const box = keychain.box;
  if (!box) throw new Error("there is no keychain to seal the sign-in with");
  const store = new SealedFile(
    join(app.getPath("userData"), SEALED_FILES.remoteAccount),
    box,
    SavedAccountSchema,
  );
  let room: RemoteRoom | null = null;
  let disposed = false;
  let roomFor = "";
  let roomState: RoomState = { status: "off", peers: [] };
  const inRoom = (): RemoteRoom => {
    if (!room) throw new RpcFailure(RpcErrorCode.Unavailable, "not in the room");
    return room;
  };
  const peerGrants = new PeerFileGrants({
    grant: (deviceId, params, signal) =>
      inRoom().request(deviceId, "files.grant", params, undefined, signal),
    resolve: (deviceId, params, signal) =>
      inRoom().request(deviceId, "files.resolve", params, undefined, signal),
  });
  const peerFiles = new PeerFileReads(
    (deviceId, params, signal) =>
      inRoom().request(deviceId, PEER_READ_METHODS.peerFilesRead, params, undefined, signal),
    undefined,
    peerGrants,
  );
  const watches = new ChatWatches({
    services: options.services,
    notify: (to, update) => room?.notify(to, "chat.update", update) ?? Promise.resolve(false),
  });
  const agentGate = new AgentGate({ policy: () => options.agents.get() });
  const fileGrants = new FileGrants();
  const { gitStatus } = options;
  const taskGit = gitStatus ? new TaskGit(gitStatus) : null;
  const git = taskGit?.facts;
  const controls = () => ({
    chat: options.allowControl.get(),
    terminal: options.allowTerminal.get(),
  });
  const sessionWatches = new SessionWatches({
    snapshot: async (from) => {
      const services = options.services();
      if (!services) throw new RpcFailure(RpcErrorCode.Unavailable, "the app is still starting");
      const snapshot = await snapshotSessions(services, git, options.notes, "sessions.watch", from);
      return {
        ...snapshot,
        forDevice: () => snapshot.forDevice(controls()),
      };
    },
    notify: (to, update) => room?.notify(to, "sessions.update", update) ?? Promise.resolve(false),
  });
  const terminalWatches = new TerminalWatches({
    services: options.services,
    notify: (to, update) => room?.notify(to, "terminal.update", update) ?? Promise.resolve(false),
  });
  const setRoomState = (state: RoomState) => {
    peerFiles.updateRoom(state);
    if (state.status !== "online") {
      fileGrants.dropDevice();
      push.presenceLost();
      void watches.dropAll();
      sessionWatches.dropAll();
      void terminalWatches.dropAll();
    } else {
      const here = (id: string) => state.peers.some((p) => p.id === id && p.online);
      for (const id of watches.watchers()) if (!here(id)) void watches.dropDevice(id);
      for (const id of sessionWatches.watchers()) if (!here(id)) sessionWatches.dropDevice(id);
      for (const id of terminalWatches.watchers()) {
        if (!here(id)) void terminalWatches.dropDevice(id);
      }
    }
    roomState = state;
    broadcast("remote", "roomChanged", state);
  };
  let keys: AccountKeys | null = null;
  const recentErrors = appErrors;
  const relayFailed = (code: string, status?: number) => recentErrors.record("relay", code, status);
  const server = remoteServer(process.env, app.isPackaged, (message) => log.warn(message));
  const accountOwner = (): string | null => remoteAccountKey(account.state());
  const reportDrafts = new BugReportDrafts(
    new SealedFile(
      join(app.getPath("sessionData"), "Cache", "bug-report-draft.bin"),
      box,
      StoredBugReportDraftSchema,
    ),
    accountOwner,
  );
  const pruneReportDraft = (drop = false) =>
    (drop ? reportDrafts.drop() : reportDrafts.prune()).catch(() =>
      log.warn("Bug report draft could not be cleaned up"),
    );
  let reportOwner: string | null = null;
  const account = new RemoteAccount({
    server,
    ...remoteWays(process.env, app.isPackaged, server),
    store,
    openExternal: (url) => shell.openExternal(url),
    installId: () => installIdAt(join(app.getPath("userData"), "remote-install-id")),
    recordError: recentErrors.record,
    ...signInOptions(),
    onBrowserBack: () => {
      if (process.platform === "darwin") app.focus({ steal: true });
      showAppWindow();
    },
    onChange: (state) => {
      const owner = remoteAccountKey(state);
      if (owner !== reportOwner) {
        reportOwner = owner;
        bugReports.resetPending();
        void pruneReportDraft(owner === null);
      }
      push.accountChanged();
      broadcast("remote", "accountChanged", state);
      void keys?.accountChanged(state).catch(() => {});
      syncRoom();
    },
  });
  const bugReports = new BugReports({
    account,
    errors: recentErrors,
    facts: () => ({
      appVersion: app.getVersion(),
      osVersion: bugReportOsVersion(process.platform, process.getSystemVersion()),
      arch: process.arch,
    }),
  });
  const push = new PhonePush({
    account,
    services: options.services,
    controls,
    policy: options.phonePush.get,
    activity: options.phonePush.activity,
    onEnabledChanged: () => room?.announce(),
  });
  const accountKeys = new AccountKeys({
    account,
    store: new SealedFile(
      join(app.getPath("userData"), SEALED_FILES.remoteKey),
      box,
      SavedKeySchema,
    ),
    onChange: (state) => {
      broadcast("remote", "keyChanged", state);
      syncRoom();
    },
  });
  const socketRetryAfter = new SocketRetryAfter();
  const voiceNames = new VoiceNames({
    enabled: () => options.voiceNames?.() ?? false,
    workspaces: () =>
      options
        .services()
        ?.listWorkspaces()
        .map((w) => w.name) ?? [],
    computers: () => listedComputers(roomState),
    list: (deviceId, timeoutMs) => inRoom().request(deviceId, "sessions.list", {}, timeoutMs),
  });
  const names = () => voiceNames.collect();
  const voice = new VoiceSessions({
    account,
    names,
    retryAfter: socketRetryAfter,
    recordError: recentErrors.record,
    emit: (event) => broadcast("remote", "voiceEvent", event),
  });
  const noteVoice = new VoiceSessions({
    account,
    purpose: "note",
    names,
    retryAfter: socketRetryAfter,
    recordError: recentErrors.record,
    emit: (event) => broadcast("remote", "voiceEvent", event),
  });
  const sessionOf = (id: string) => (noteVoice.has(id) ? noteVoice : voice);
  const collector = voiceCollector(options.voiceCollect, app.getPath("userData"), account, voice);

  const relayUrl = async (signal: AbortSignal) => {
    const ticket = await askTicket(account, undefined, signal);
    signal.throwIfAborted();
    const url = account.route.url("/relay", { socket: true });
    url.search = new URLSearchParams({ v: String(RELAY_VERSION), ticket }).toString();
    return url.toString();
  };
  let relay: RelayConnection | null = null;
  const proxyProbe = returnToProxy({
    route: account.route,
    via: () => relay?.onlineRoute() ?? null,
    reconnect: () => relay?.reconnect(),
  });
  function syncRoom(): void {
    if (disposed) return;
    const signedIn = account.state();
    const key = keys?.key() ?? null;
    const want = signedIn.status === "signed-in" && key ? { signedIn, key } : null;
    const id = want
      ? JSON.stringify([want.signedIn.user.id, want.signedIn.device.id, want.key.kid])
      : "";
    if (room && id !== roomFor) {
      room.stop("room-changed");
      room = null;
      relay = null;
      setRoomState({ status: "off", peers: [] });
    }
    if (room || !want) return;
    const { device } = want.signedIn;
    roomFor = id;
    const fileWrites = new FileWrites();
    const attachments = new Attachments();
    const uploads = new Uploads(attachments);
    room = new RemoteRoom({
      self: { id: device.id, name: device.name, platform: device.platform },
      room: { kid: want.key.kid, key: roomKeyOf(want.key.key) },
      app: { name: "NexusCode", version: app.getVersion() },
      ...(options.theme ? { theme: options.theme } : {}),
      serves: () => {
        const serves = servesWith(
          options.allowControl.get(),
          options.allowTerminal.get(),
          options.agents.get() !== "deny",
          push.enabled(),
          options.fs !== undefined,
        );
        if (!serves.includes("files.grants") && fileGrants.size > 0) fileGrants.dropDevice();
        return serves;
      },
      connect: (handlers) => {
        relay = new RelayConnection({
          ...handlers,
          url: relayUrl,
          retryAfter: socketRetryAfter,
          unreachable: (url) => void account.route.unreachable(url),
          failed: relayFailed,
        });
        return relay;
      },
      serve: serveWith(options.services, {
        chats: watches,
        sessions: sessionWatches,
        terminals: terminalWatches,
        ...(git ? { git } : {}),
        ...(options.fs ? { files: { fs: options.fs, shrink: shrinkImage } } : {}),
        ...(options.stats ? { stats: options.stats } : {}),
        ...(options.repository && options.fs
          ? {
              repositories: {
                repository: options.repository,
                readUntracked: untrackedReader(
                  options.fs,
                  (id) =>
                    options
                      .services()
                      ?.listWorkspaces()
                      .find((w) => w.id === id)?.rootPath,
                ),
              },
            }
          : {}),
        ...(options.notes ? { notes: options.notes } : {}),
        ...(collector ? { dictated: (heard, sent) => void collector.record(heard, sent) } : {}),
        agents: agentGate,
        attachments,
        uploads,
        fileWrites,
        fileGrants,
        ...(options.legacyOutsideFiles ? { legacyOutsideFiles: options.legacyOutsideFiles } : {}),
        deviceName: (id) => room?.state().peers.find((p) => p.id === id)?.name,
        controls,
      }),
      onChange: setRoomState,
      onPresence: (peers) => push.presence(peers),
      onDisconnect: (peer) => {
        fileGrants.dropDevice(peer);
        dropPeerHolds(
          {
            chats: watches,
            sessions: sessionWatches,
            terminals: terminalWatches,
            fileWrites,
            uploads,
          },
          peer,
        );
      },
      onNotification: peerUpdates(voiceNames),
      onForeignKey: () => void keys?.refresh().catch(() => {}),
      onAccountEvent: () => void keys?.refresh().catch(() => {}),
      onPairFrame: (frame) => pairing.onRoomFrame(frame),
      onSignedOut: () => account.recheckSignIn(),
    });
    room.start();
  }

  const pairing = new Pairing({
    self: () => {
      const state = account.state();
      return state.status === "signed-in"
        ? { userId: state.user.id, deviceId: state.device.id }
        : null;
    },
    holdsKey: () => accountKeys.key() !== null,
    key: () => accountKeys.key(),
    adopt: (kid, key) => accountKeys.adopt(kid, key),
    room: () =>
      room && roomState.status === "online"
        ? {
            sendPair: (to, seal) => room?.sendPair(to, seal) ?? Promise.resolve(false),
            deviceName: (id) => roomState.peers.find((p) => p.id === id)?.name,
          }
        : null,
    connect: (handlers) =>
      new RelayConnection({
        ...handlers,
        url: relayUrl,
        retryAfter: socketRetryAfter,
        failed: relayFailed,
      }),
    qr: async (text) =>
      `data:image/svg+xml;base64,${Buffer.from(renderSVG(text, { border: 2 })).toString("base64")}`,
    onChange: (state) => broadcast("remote", "pairChanged", state),
  });

  const restored = keychain.whenOpen("remote", async () => {
    await account.restore();
    await pruneReportDraft();
    void account.syncDeviceName();
    keys = accountKeys;
    void accountKeys
      .restore()
      .catch((error: unknown) => log.warn(`the account key was not read: ${String(error)}`));
  });

  register("remote", {
    call: {
      ...accountCalls({
        options,
        keychain,
        restored: () => restored,
        account,
        accountKeys,
        accountOwner,
        bugReports,
        reportDrafts,
        push,
        pairing,
        voice,
        noteVoice,
        collector,
        sessionOf,
        peerFiles,
        roomState: () => roomState,
        announce: () => room?.announce(),
      }),
      ...peerCalls({
        inRoom,
        voiceNames,
        peerFiles,
        peerGrants,
        watches,
        terminalWatches,
        fileGrants,
        services: options.services,
        hasRoom: () => room !== null,
      }),
      ...peerReadCalls(inRoom, askPeer),
    },
    listen: {
      accountChanged: {},
      keyChanged: {},
      pairChanged: {},
      roomChanged: {},
    },
  });

  return {
    account,
    keys: accountKeys,
    themeChanged: () => room?.announce(),
    wake: () => relay?.wake(),
    consentsChanged: () => push.consentsChanged(),
    forgetWorkspace: (workspaceId) => taskGit?.forget(workspaceId),
    peerFiles: async (peer, absPath, offset, length, signal) => {
      try {
        return await peerFiles.openBytes(peer, absPath, offset, length, signal);
      } catch (error) {
        if (error instanceof RpcFailure && error.code === RpcErrorCode.NotFound) return "missing";
        throw error;
      }
    },
    cli: {
      inRoom: () => room !== null && roomState.status === "online",
      devices: (signal) =>
        roomDevices(
          () => room,
          () => roomState,
          account,
          signal,
        ),
      alias: (deviceId, alias) => account.setDeviceAlias(deviceId, alias),
      request: (deviceId, method, params, timeoutMs, signal) =>
        inRoom().request(deviceId, method, params, timeoutMs, signal),
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      push.dispose();
      proxyProbe.stop();
      pairing.stop();
      account.cancelSignIn();
      voice.cancel();
      noteVoice.cancel();
      collector?.dispose();
      room?.stop("shutdown");
    },
  };
}
