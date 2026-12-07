import fs from "node:fs/promises";
import path from "node:path";
import {
  AgentManifestSchema,
  findAgentBinary,
  findLspBinary,
  findNodeRuntime,
} from "../../../../../shared/agent/manifest";
import { createSshError } from "../../pipe-support";
import {
  createBootstrapContext,
  detectRemoteHome,
  detectRemotePlatform,
  detectRemoteShell,
  ensureRemoteArtifact,
  ensureRemoteLspArchive,
  ensureRemoteNodeRuntime,
  ensureRemoteShimFiles,
  ensureRemoteWrapper,
  untilAborted,
  writeRemoteCliLauncher,
  writeRemoteLspLauncher,
} from "./bootstrap-steps";
import {
  absoluteRemotePath,
  agentArtifactKey,
  parseUname,
  pruneRemoteVersions,
  remoteAgentBinaryPath,
  remoteLspBinaryDir,
  remoteNodeRuntimeDir,
} from "./manifest";
import { quoteShellArg, singleQuoteShellArg, uploadAndVerifyFile } from "./transport";
import {
  type EnsureRemoteAgentOptions,
  type EnsureRemoteAgentResult,
  type EnsureRemoteLspServerOptions,
  type EnsureRemoteLspServerResult,
  LOCAL_AGENT_DIST_DIR,
  LSP_BOOTSTRAP_PROGRESS_EVENT,
  type LspBootstrapProgressEvent,
  type LspBootstrapProgressPhase,
  REMOTE_AGENT_BOOTSTRAP_TIMEOUT_MS,
  REMOTE_AGENT_MANIFEST,
  REMOTE_AGENT_PROTOCOL_MAJOR,
  REMOTE_AGENT_ROOT,
  REMOTE_AGENT_VERSION,
  type RemoteAgentPlatform,
  type SshBootstrapDependencies,
  type SshBootstrapRunner,
  type SshBootstrapRunnerResult,
} from "./types";

export type {
  EnsureRemoteAgentOptions,
  EnsureRemoteAgentResult,
  EnsureRemoteLspServerOptions,
  EnsureRemoteLspServerResult,
  LspBootstrapProgressEvent,
  LspBootstrapProgressPhase,
  RemoteAgentPlatform,
  SshBootstrapDependencies,
  SshBootstrapRunner,
  SshBootstrapRunnerResult,
};
export {
  LOCAL_AGENT_DIST_DIR,
  LSP_BOOTSTRAP_PROGRESS_EVENT,
  parseUname,
  REMOTE_AGENT_MANIFEST,
  REMOTE_AGENT_PROTOCOL_MAJOR,
  REMOTE_AGENT_ROOT,
  REMOTE_AGENT_VERSION,
  remoteAgentBinaryPath,
};

export async function ensureRemoteAgent(
  options: EnsureRemoteAgentOptions,
  dependencies: SshBootstrapDependencies = {},
): Promise<EnsureRemoteAgentResult> {
  const context = await createBootstrapContext(options, dependencies);
  const { distDir, now, authenticatedMaster } = context;
  const deadline = new AbortController();
  const timer = setTimeout(() => {
    deadline.abort(
      createSshError(
        "transport.timeout",
        new Error(`Remote agent bootstrap exceeded ${REMOTE_AGENT_BOOTSTRAP_TIMEOUT_MS}ms`),
      ),
    );
  }, REMOTE_AGENT_BOOTSTRAP_TIMEOUT_MS);
  timer.unref?.();
  const signal = options.signal
    ? AbortSignal.any([options.signal, deadline.signal])
    : deadline.signal;
  const sshOptions = { ...context.sshOptions, signal };
  const runner: SshBootstrapRunner = (command, args, input) =>
    untilAborted(() => context.runner(command, args, input, signal), signal);

  try {
    signal.throwIfAborted();
    const localManifest = AgentManifestSchema.parse(
      JSON.parse(
        await fs.readFile(path.join(distDir, "manifest.json"), { encoding: "utf8", signal }),
      ),
    );
    const platform = options.cachedRemoteArch ?? (await detectRemotePlatform(sshOptions, runner));
    const binary = findAgentBinary(localManifest, platform);
    if (!binary) {
      throw createSshError(
        "server.protocol-error",
        new Error(`unsupported remote platform ${platform.os}-${platform.arch}`),
      );
    }

    const remoteBinaryPath = remoteAgentBinaryPath(localManifest.version, platform);
    const ensured = await ensureRemoteArtifact(
      sshOptions,
      runner,
      now,
      {
        key: agentArtifactKey(platform),
        record: {
          kind: "agent",
          name: "agent",
          version: localManifest.version,
          os: platform.os,
          arch: platform.arch,
          path: remoteBinaryPath,
          sha256: binary.sha256,
          size: binary.size,
        },
        progressName: `agent-${platform.os}-${platform.arch}`,
        install: () =>
          uploadAndVerifyFile({
            options: sshOptions,
            runner,
            localPath: path.resolve(distDir, binary.path),
            remotePath: remoteBinaryPath,
            sha256: binary.sha256,
            executable: true,
            remoteAgentRoot: REMOTE_AGENT_ROOT,
          }),
        prune: () =>
          pruneRemoteVersions(
            sshOptions,
            runner,
            `${REMOTE_AGENT_ROOT}/bin/agent-*-${platform.os}-${platform.arch}`,
          ),
      },
      dependencies.onProgress,
    );

    const remoteHome = await detectRemoteHome(sshOptions, runner);
    const remoteShell = await detectRemoteShell(sshOptions, runner);

    if (localManifest.wrapper) {
      await ensureRemoteWrapper(
        sshOptions,
        runner,
        now,
        distDir,
        localManifest.wrapper,
        dependencies.onProgress,
      );
    }

    const remoteBinDir = absoluteRemotePath(remoteHome, `${REMOTE_AGENT_ROOT}/bin`);
    await writeRemoteCliLauncher(sshOptions, runner, remoteBinDir);

    const remoteShimDir = options.workspaceId
      ? await ensureRemoteShimFiles(sshOptions, runner, remoteHome)
      : undefined;

    signal.throwIfAborted();
    return {
      remoteCommand: buildRemoteAgentCommand(remoteBinaryPath, options.remotePath),
      remoteHome,
      platform,
      uploaded: ensured.uploaded,
      controlPath: authenticatedMaster?.controlPath ?? options.controlPath,
      dispose: authenticatedMaster ? () => authenticatedMaster.dispose() : undefined,
      remoteBinDir,
      ...(remoteShell !== undefined ? { remoteShell } : {}),
      ...(remoteShimDir !== undefined ? { remoteShimDir } : {}),
    };
  } catch (error) {
    authenticatedMaster?.dispose();
    throw signal.aborted ? signal.reason : error;
  } finally {
    clearTimeout(timer);
  }
}

export async function ensureRemoteLspServer(
  options: EnsureRemoteLspServerOptions,
  dependencies: SshBootstrapDependencies = {},
): Promise<EnsureRemoteLspServerResult> {
  const context = await createBootstrapContext(options, dependencies);
  const { runner, distDir, now, sshOptions, authenticatedMaster } = context;

  try {
    const localManifest = AgentManifestSchema.parse(
      JSON.parse(await fs.readFile(path.join(distDir, "manifest.json"), "utf8")),
    );
    const platform = options.cachedRemoteArch ?? (await detectRemotePlatform(sshOptions, runner));
    const node = findNodeRuntime(localManifest, platform);
    if (!node) {
      throw createSshError(
        "server.protocol-error",
        new Error(`missing Node runtime for ${platform.os}-${platform.arch}`),
      );
    }
    const lsp = findLspBinary(localManifest, {
      name: options.binaryName,
      languageId: options.languageId,
    });
    if (!lsp) {
      throw createSshError(
        "server.protocol-error",
        new Error(`missing LSP binary for ${options.binaryName}`),
      );
    }

    const remoteHome = await detectRemoteHome(sshOptions, runner);
    const nodeDir = remoteNodeRuntimeDir(node, platform);
    const nodePath = absoluteRemotePath(remoteHome, `${nodeDir}/${node.entry}`);
    const lspDir = remoteLspBinaryDir(lsp);
    const lspLauncherPath = `${lspDir}/${lsp.launcher}`;
    const lspEntryPath = absoluteRemotePath(remoteHome, `${lspDir}/${lsp.entry}`);

    const nodeEnsure = await ensureRemoteNodeRuntime(
      sshOptions,
      runner,
      distDir,
      now,
      node,
      platform,
      dependencies.onProgress,
    );
    const lspEnsure = await ensureRemoteLspArchive(
      sshOptions,
      runner,
      distDir,
      now,
      lsp,
      dependencies.onProgress,
    );

    dependencies.onProgress?.({ name: lsp.name, phase: "linking" });
    await writeRemoteLspLauncher(sshOptions, runner, {
      launcherPath: lspLauncherPath,
      nodePath,
      entryPath: lspEntryPath,
    });
    dependencies.onProgress?.({ name: lsp.name, phase: "ready" });

    return {
      binaryPath: absoluteRemotePath(remoteHome, lspLauncherPath),
      args: lsp.argsTemplate,
      platform,
      uploaded: nodeEnsure.uploaded || lspEnsure.uploaded,
      controlPath: authenticatedMaster?.controlPath,
      dispose: authenticatedMaster ? () => authenticatedMaster.dispose() : undefined,
    };
  } catch (error) {
    authenticatedMaster?.dispose();
    throw error;
  }
}

export function buildRemoteAgentCommand(binaryPath: string, remotePath: string): string {
  if (!remotePath.startsWith("/")) {
    throw createSshError(
      "server.protocol-error",
      new Error(`remotePath must be an absolute path, got: ${JSON.stringify(remotePath)}`),
    );
  }
  const bin = quoteShellArg(binaryPath);
  const root = quoteShellArg(remotePath);

  const script =
    `p=0; while :; do ` +
    `( ${bin} --daemon ${root} </dev/null >/dev/null 2>&1 & ); ` +
    `${bin} --dial-workspace ${root}; rc=$?; ` +
    `if [ $rc -ne 4 ]; then exit $rc; fi; ` +
    `p=$((p+1)); if [ $p -ge 25 ]; then exit 4; fi; sleep 0.2; ` +
    `done`;
  return `bash -lc ${singleQuoteShellArg(script)}`;
}
