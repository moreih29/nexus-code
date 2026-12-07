import fs from "node:fs";
import path from "node:path";
import { AgentManifestSchema } from "../../../shared/agent/manifest";
import { createLogger } from "../../../shared/log/main";
import {
  rootPathFromLocation,
  type WorkspaceLocation,
  WorkspaceLocationSchema,
  type WorkspaceMeta,
  type WorkspaceTask,
} from "../../../shared/types/workspace";
import type { WorkspaceColor } from "../../../shared/types/workspace-color";
import type { AgentChannel } from "../../infra/agent/channel";
import type { CreateLocalChannelOptions } from "../../infra/agent/channel/local-channel";
import { getAgentDistDir } from "../../infra/agent/getAgentBinDir";
import type { LocalAgentCommand } from "../../infra/agent/local-agent-resolver";
import type { CreateSshChannelOptions, SshChannel } from "../../infra/agent/ssh/channel";
import type {
  EnsureRemoteAgentOptions,
  EnsureRemoteAgentResult,
  EnsureRemoteLspServerOptions,
  EnsureRemoteLspServerResult,
  RemoteAgentPlatform,
  SshBootstrapDependencies,
} from "../../infra/agent/ssh/ssh-bootstrap/index";

export const log = createLogger("workspace");

export type BroadcastFn = (channelName: string, event: string, args: unknown) => void;
export type WorkspaceCreateOptions =
  | { location: WorkspaceLocation; name?: string; color?: WorkspaceColor; task?: WorkspaceTask }
  | { rootPath: string; name?: string; color?: WorkspaceColor; task?: WorkspaceTask };
export type WorkspaceSshChannelFactory = (options: CreateSshChannelOptions) => SshChannel;
export type WorkspaceSshBootstrap = (
  options: EnsureRemoteAgentOptions,
  dependencies?: Pick<SshBootstrapDependencies, "onProgress">,
) => Promise<EnsureRemoteAgentResult>;
export type WorkspaceSshLspBootstrap = (
  options: EnsureRemoteLspServerOptions,
  dependencies?: Pick<SshBootstrapDependencies, "onProgress">,
) => Promise<EnsureRemoteLspServerResult>;
export type WorkspaceLocalChannelFactory = (options: CreateLocalChannelOptions) => AgentChannel;
export type WorkspaceLocalAgentCommandResolver = () => LocalAgentCommand;
export type WriteShimFilesFn = (workspaceId: string) => Promise<{
  dir: string;
  zshrc: string;
  zshenv: string;
  bashrc: string;
}>;
export type RemoveShimDirFn = (workspaceId: string) => Promise<void>;

function localLocation(rootPath: string): WorkspaceLocation {
  return { kind: "local", rootPath };
}

export function normalizeCreateLocation(opts: WorkspaceCreateOptions): WorkspaceLocation {
  return WorkspaceLocationSchema.parse(
    "location" in opts ? opts.location : localLocation(opts.rootPath),
  );
}

export function defaultWorkspaceName(location: WorkspaceLocation): string {
  if (location.kind === "ssh") {
    const folder = path.posix.basename(location.remotePath ?? "");
    if (folder && folder !== "~") return folder;
    return location.configAlias || location.host;
  }
  if (location.kind === "wsl") {
    return path.posix.basename(location.remotePath) || location.distro;
  }
  return path.basename(location.rootPath);
}

export function normalizeWorkspaceUpdate(
  partial: Partial<Omit<WorkspaceMeta, "id" | "tabs">>,
): Partial<Omit<WorkspaceMeta, "id" | "tabs">> {
  if (partial.location) {
    const location = WorkspaceLocationSchema.parse(partial.location);
    return { ...partial, location, rootPath: rootPathFromLocation(location) };
  }
  if (partial.rootPath) {
    return { ...partial, location: localLocation(partial.rootPath) };
  }
  return partial;
}

export function shouldAutoConnect(meta: WorkspaceMeta): boolean {
  if (meta.location.kind !== "ssh") return true;
  return meta.location.authMode === "key-only";
}

export function resolveRemoteAgentBinaryName(platform: RemoteAgentPlatform): string | null {
  const distDir = getAgentDistDir();
  const manifestPath = path.join(distDir, "manifest.json");
  if (!fs.existsSync(manifestPath)) return null;
  try {
    const manifest = AgentManifestSchema.parse(JSON.parse(fs.readFileSync(manifestPath, "utf8")));
    return `agent-${manifest.version}-${platform.os}-${platform.arch}`;
  } catch {
    return null;
  }
}
