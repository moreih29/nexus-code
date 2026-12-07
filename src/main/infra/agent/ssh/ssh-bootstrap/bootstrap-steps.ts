import { randomBytes } from "node:crypto";
import path from "node:path";
import type {
  LspBinaryManifestEntry,
  NodeRuntimeManifestEntry,
  WrapperManifestEntry,
} from "../../../../../shared/agent/manifest";
import { POSIX_CLI_LAUNCHER } from "../../../../../shared/cli/launcher";
import { CODEX_WRAPPER } from "../../../../../shared/codex/wrapper";
import { getAgentDistDir } from "../../getAgentBinDir";
import { createSshError } from "../../pipe-support";
import {
  BASHENV_CONTENT,
  BASHRC_CONTENT,
  ZLOGIN_CONTENT,
  ZLOGOUT_CONTENT,
  ZPROFILE_CONTENT,
  ZSHENV_CONTENT,
  ZSHRC_CONTENT,
} from "../../runtimeDirs";
import { authenticateSshControlMaster, type SshAuthPromptHandler } from "../auth-pty";
import {
  absoluteRemotePath,
  artifactLockKey,
  lspArtifactKey,
  nodeArtifactKey,
  parseUname,
  pruneRemoteVersions,
  readRemoteManifest,
  remoteLspBinaryDir,
  remoteNodeRuntimeDir,
  remoteWrapperBinaryPath,
  wrapperArtifactKey,
  writeRemoteManifest,
} from "./manifest";
import {
  defaultRunner,
  quoteShellArg,
  runSsh,
  singleQuoteShellArg,
  uploadAndVerifyFile,
} from "./transport";
import {
  type EnsureRemoteAgentOptions,
  type LspBootstrapProgressEvent,
  REMOTE_AGENT_ROOT,
  type RemoteAgentPlatform,
  type SshBootstrapDependencies,
  type SshBootstrapRunner,
} from "./types";

interface ArtifactInstallRequest {
  readonly key: string;
  readonly record: Omit<
    Awaited<ReturnType<typeof readRemoteManifest>>["artifacts"][string],
    "installedAt"
  >;
  readonly install: () => Promise<void>;
  readonly prune: () => Promise<void>;
  readonly progressName: string;
}

interface ArtifactEnsureResult {
  readonly uploaded: boolean;
}

const artifactLocks = new Map<
  string,
  { ready: Promise<ArtifactEnsureResult>; signal?: AbortSignal }
>();

export async function untilAborted<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  if (!signal) return run();
  let onAbort!: () => void;
  const cancelled = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    const result = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return run();
    });
    return await Promise.race([cancelled, result]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export async function createBootstrapContext(
  options: EnsureRemoteAgentOptions,
  dependencies: SshBootstrapDependencies,
): Promise<{
  readonly runner: SshBootstrapRunner;
  readonly distDir: string;
  readonly now: () => Date;
  readonly sshOptions: EnsureRemoteAgentOptions;
  readonly authenticatedMaster: Awaited<ReturnType<typeof authenticateSshControlMaster>> | null;
}> {
  options.signal?.throwIfAborted();
  const runner = dependencies.runner ?? defaultRunner;
  const distDir = dependencies.distDir ?? getAgentDistDir();
  const now = dependencies.now ?? (() => new Date());
  const shouldAuthenticate =
    options.authMode === "interactive" && dependencies.promptHandler && !options.controlPath;
  const authenticatedMaster = shouldAuthenticate
    ? await authenticateSshControlMaster(
        options,
        dependencies.promptHandler as SshAuthPromptHandler,
        { ...dependencies.auth, signal: options.signal },
      )
    : null;
  const sshOptions = authenticatedMaster
    ? { ...options, controlPath: authenticatedMaster.controlPath }
    : options;
  return { runner, distDir, now, sshOptions, authenticatedMaster };
}

export async function detectRemotePlatform(
  options: EnsureRemoteAgentOptions,
  runner: SshBootstrapRunner,
): Promise<RemoteAgentPlatform> {
  const result = await runSsh(options, runner, "uname -ms");
  return parseUname(result.stdout);
}

export async function detectRemoteHome(
  options: EnsureRemoteAgentOptions,
  runner: SshBootstrapRunner,
): Promise<string> {
  const result = await runSsh(options, runner, `printf '%s\n' "$HOME"`);
  const home = result.stdout.trim();
  if (!home.startsWith("/")) {
    throw createSshError("server.protocol-error", new Error(`invalid remote HOME: ${home}`));
  }
  return home;
}

export async function detectRemoteShell(
  options: EnsureRemoteAgentOptions,
  runner: SshBootstrapRunner,
): Promise<string | undefined> {
  try {
    const result = await runSsh(options, runner, `echo "$SHELL"`);
    const shell = result.stdout.trim();
    return shell.startsWith("/") ? shell : undefined;
  } catch {
    return undefined;
  }
}

export async function ensureRemoteArtifact(
  options: EnsureRemoteAgentOptions,
  runner: SshBootstrapRunner,
  now: () => Date,
  request: ArtifactInstallRequest,
  onProgress?: (event: LspBootstrapProgressEvent) => void,
): Promise<ArtifactEnsureResult> {
  const lockKey = artifactLockKey(options, request.key, request.record.sha256);
  const existing = artifactLocks.get(lockKey);
  if (existing) {
    try {
      return await untilAborted(() => existing.ready, options.signal);
    } catch (error) {
      if (existing.signal?.aborted && !options.signal?.aborted) {
        return ensureRemoteArtifact(options, runner, now, request, onProgress);
      }
      throw error;
    }
  }

  const pending = ensureRemoteArtifactUnlocked(options, runner, now, request, onProgress).finally(
    () => {
      if (artifactLocks.get(lockKey)?.ready === pending) {
        artifactLocks.delete(lockKey);
      }
    },
  );
  artifactLocks.set(lockKey, { ready: pending, signal: options.signal });
  return pending;
}

async function ensureRemoteArtifactUnlocked(
  options: EnsureRemoteAgentOptions,
  runner: SshBootstrapRunner,
  now: () => Date,
  request: ArtifactInstallRequest,
  onProgress?: (event: LspBootstrapProgressEvent) => void,
): Promise<ArtifactEnsureResult> {
  onProgress?.({ name: request.progressName, phase: "checking" });
  const currentManifest = await readRemoteManifest(options, runner);
  const cached = currentManifest.artifacts[request.key];
  if (cached?.sha256 === request.record.sha256) {
    onProgress?.({ name: request.progressName, phase: "skipped" });
    onProgress?.({ name: request.progressName, phase: "ready" });
    return { uploaded: false };
  }

  await request.install();
  const nextManifest = await readRemoteManifest(options, runner);
  nextManifest.artifacts[request.key] = {
    ...request.record,
    installedAt: now().toISOString(),
  };
  await writeRemoteManifest(options, runner, nextManifest);
  onProgress?.({ name: request.progressName, phase: "pruning" });
  await request.prune();
  onProgress?.({ name: request.progressName, phase: "ready" });
  return { uploaded: true };
}

export async function ensureRemoteNodeRuntime(
  options: EnsureRemoteAgentOptions,
  runner: SshBootstrapRunner,
  distDir: string,
  now: () => Date,
  node: NodeRuntimeManifestEntry,
  platform: RemoteAgentPlatform,
  onProgress?: (event: LspBootstrapProgressEvent) => void,
): Promise<ArtifactEnsureResult> {
  const remoteDir = remoteNodeRuntimeDir(node, platform);
  const remoteArchive = `${REMOTE_AGENT_ROOT}/cache/${path.basename(node.path)}`;
  return ensureRemoteArtifact(
    options,
    runner,
    now,
    {
      key: nodeArtifactKey(platform),
      record: {
        kind: "node",
        name: "node",
        version: node.version,
        os: platform.os,
        arch: platform.arch,
        path: remoteDir,
        sha256: node.sha256,
        size: node.size,
      },
      progressName: `node-${platform.os}-${platform.arch}`,
      install: async () => {
        await uploadAndVerifyFile({
          options,
          runner,
          localPath: path.resolve(distDir, node.path),
          remotePath: remoteArchive,
          sha256: node.sha256,
          executable: false,
          onProgress,
          progressName: `node-${platform.os}-${platform.arch}`,
          remoteAgentRoot: REMOTE_AGENT_ROOT,
        });
        onProgress?.({
          name: `node-${platform.os}-${platform.arch}`,
          phase: "extracting",
        });
        await runSsh(
          options,
          runner,
          `rm -rf ${quoteShellArg(remoteDir)} && mkdir -p ${quoteShellArg(remoteDir)} && tar -xzf ${quoteShellArg(remoteArchive)} -C ${quoteShellArg(remoteDir)} --strip-components=1 && rm -f ${quoteShellArg(remoteArchive)} && chmod -R u+rwX,go+rX ${quoteShellArg(remoteDir)}`,
        );
      },
      prune: () =>
        pruneRemoteVersions(
          options,
          runner,
          `${REMOTE_AGENT_ROOT}/runtime/node-*-${platform.os}-${platform.arch}`,
        ),
    },
    onProgress,
  );
}

export async function ensureRemoteLspArchive(
  options: EnsureRemoteAgentOptions,
  runner: SshBootstrapRunner,
  distDir: string,
  now: () => Date,
  lsp: LspBinaryManifestEntry,
  onProgress?: (event: LspBootstrapProgressEvent) => void,
): Promise<ArtifactEnsureResult> {
  const remoteDir = remoteLspBinaryDir(lsp);
  const remoteArchive = `${REMOTE_AGENT_ROOT}/cache/${path.basename(lsp.path)}`;
  return ensureRemoteArtifact(
    options,
    runner,
    now,
    {
      key: lspArtifactKey(lsp.name),
      record: {
        kind: "lsp",
        name: lsp.name,
        version: lsp.version,
        path: remoteDir,
        sha256: lsp.sha256,
        size: lsp.size,
      },
      progressName: lsp.name,
      install: async () => {
        await uploadAndVerifyFile({
          options,
          runner,
          localPath: path.resolve(distDir, lsp.path),
          remotePath: remoteArchive,
          sha256: lsp.sha256,
          executable: false,
          onProgress,
          progressName: lsp.name,
          remoteAgentRoot: REMOTE_AGENT_ROOT,
        });
        onProgress?.({ name: lsp.name, phase: "extracting" });
        await runSsh(
          options,
          runner,
          `rm -rf ${quoteShellArg(remoteDir)} && mkdir -p ${quoteShellArg(remoteDir)} && tar -xzf ${quoteShellArg(remoteArchive)} -C ${quoteShellArg(remoteDir)} && rm -f ${quoteShellArg(remoteArchive)} && chmod -R u+rwX,go+rX ${quoteShellArg(remoteDir)}`,
        );
      },
      prune: () => pruneRemoteVersions(options, runner, `${REMOTE_AGENT_ROOT}/lsp/${lsp.name}-*`),
    },
    onProgress,
  );
}

const SHIM_FILES: ReadonlyArray<{ readonly name: string; readonly content: string }> = [
  { name: ".zshrc", content: ZSHRC_CONTENT },
  { name: ".zshenv", content: ZSHENV_CONTENT },
  { name: ".zprofile", content: ZPROFILE_CONTENT },
  { name: ".zlogin", content: ZLOGIN_CONTENT },
  { name: ".zlogout", content: ZLOGOUT_CONTENT },
  { name: "bashrc", content: BASHRC_CONTENT },
  { name: "bashenv", content: BASHENV_CONTENT },
];

const SHIM_DIR_NAME = "shared";

export async function ensureRemoteShimFiles(
  options: EnsureRemoteAgentOptions,
  runner: SshBootstrapRunner,
  remoteHome: string,
): Promise<string> {
  const remoteShimDir = absoluteRemotePath(
    remoteHome,
    `${REMOTE_AGENT_ROOT}/shim/${SHIM_DIR_NAME}`,
  );
  await runSsh(options, runner, `mkdir -p ${quoteShellArg(remoteShimDir)}`);

  for (const file of SHIM_FILES) {
    const remotePath = `${remoteShimDir}/${file.name}`;
    const tmpRemotePath = `${remotePath}.tmp.${randomBytes(6).toString("hex")}`;
    await runSsh(
      options,
      runner,
      `cat > ${quoteShellArg(tmpRemotePath)} && mv -f ${quoteShellArg(tmpRemotePath)} ${quoteShellArg(remotePath)}`,
      file.content,
    );
  }

  return remoteShimDir;
}

export async function writeRemoteCliLauncher(
  options: EnsureRemoteAgentOptions,
  runner: SshBootstrapRunner,
  remoteBinDir: string,
): Promise<void> {
  for (const [name, script] of [
    ["nexus", POSIX_CLI_LAUNCHER],
    ["codex", CODEX_WRAPPER],
  ] as const) {
    const scriptPath = quoteShellArg(`${remoteBinDir}/${name}`);
    await runSsh(
      options,
      runner,
      `mkdir -p ${quoteShellArg(remoteBinDir)} && cat > ${scriptPath} && chmod 755 ${scriptPath}`,
      script,
    );
  }
}

export async function ensureRemoteWrapper(
  options: EnsureRemoteAgentOptions,
  runner: SshBootstrapRunner,
  now: () => Date,
  distDir: string,
  wrapper: WrapperManifestEntry,
  onProgress?: (event: LspBootstrapProgressEvent) => void,
): Promise<ArtifactEnsureResult> {
  const remotePath = remoteWrapperBinaryPath();
  return ensureRemoteArtifact(
    options,
    runner,
    now,
    {
      key: wrapperArtifactKey(),
      record: {
        kind: "wrapper",
        name: "claude",
        version: "0",
        path: remotePath,
        sha256: wrapper.sha256,
        size: wrapper.size,
      },
      progressName: "claude-wrapper",
      install: () =>
        uploadAndVerifyFile({
          options,
          runner,
          localPath: path.resolve(distDir, wrapper.path),
          remotePath,
          sha256: wrapper.sha256,
          executable: true,
          remoteAgentRoot: REMOTE_AGENT_ROOT,
        }),
      prune: () => Promise.resolve(),
    },
    onProgress,
  );
}

export async function writeRemoteLspLauncher(
  options: EnsureRemoteAgentOptions,
  runner: SshBootstrapRunner,
  args: {
    readonly launcherPath: string;
    readonly nodePath: string;
    readonly entryPath: string;
  },
): Promise<void> {
  const launcher = [
    "#!/usr/bin/env bash",
    "set -e",
    `exec ${singleQuoteShellArg(args.nodePath)} ${singleQuoteShellArg(args.entryPath)} "$@"`,
    "",
  ].join("\n");
  const launcherDir = path.posix.dirname(args.launcherPath);
  await runSsh(
    options,
    runner,
    `mkdir -p ${quoteShellArg(launcherDir)} && cat > ${quoteShellArg(args.launcherPath)} && chmod 755 ${quoteShellArg(args.launcherPath)}`,
    launcher,
  );
}
