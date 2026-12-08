import { createLogger } from "../../../../shared/log/main";
import type { WorkspaceLocation } from "../../../../shared/types/workspace";
import type { CreateSshChannelOptions, SshChannel } from "../../../infra/agent/ssh/channel";
import type { EnsureRemoteAgentResult } from "../../../infra/agent/ssh/ssh-bootstrap/index";

export const log = createLogger("workspace");

export const SSH_REAUTH_BACKOFF_MS = [0, 5_000, 30_000];

const SSH_AGENT_SHUTDOWN_TIMEOUT_MS = 30_000;
const SSH_AGENT_SHUTDOWN_RETRY_MS = 250;
const SSH_PEER_DAEMON_STOP_TIMEOUT_MS = 5_000;

type SshWorkspaceLocation = Extract<WorkspaceLocation, { kind: "ssh" }>;

export async function stopSshAgent(
  channel: SshChannel,
  bootstrap: EnsureRemoteAgentResult | undefined,
): Promise<boolean> {
  const deadline = Date.now() + SSH_AGENT_SHUTDOWN_TIMEOUT_MS;
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<"expired">((resolve) => {
    timer = setTimeout(() => resolve("expired"), SSH_AGENT_SHUTDOWN_TIMEOUT_MS);
  });
  let stopped = false;
  try {
    for (;;) {
      try {
        const answer = await Promise.race([
          channel
            .call("agent.shutdown", undefined, { timeoutMs: Math.max(1, deadline - Date.now()) })
            .then(() => "answered" as const),
          expired,
        ]);
        if (answer === "expired") {
          log.warn("agent.shutdown got no answer in time");
          break;
        }
        stopped = true;
        break;
      } catch (error) {
        const retryable = (error as { retryable?: unknown }).retryable === true;
        if (!retryable || Date.now() + SSH_AGENT_SHUTDOWN_RETRY_MS >= deadline) {
          log.warn(`agent.shutdown failed: ${(error as Error).message}`);
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, SSH_AGENT_SHUTDOWN_RETRY_MS));
      }
    }
  } finally {
    clearTimeout(timer);
  }
  channel.dispose();
  bootstrap?.dispose?.();
  return stopped;
}

export async function stopPeerDaemon(channel: SshChannel, root: string): Promise<void> {
  await channel
    .call("agent.stopDaemon", { root }, { timeoutMs: SSH_PEER_DAEMON_STOP_TIMEOUT_MS })
    .catch((error: unknown) => {
      log.warn(`agent.stopDaemon failed: ${(error as Error).message}`);
    });
}

export function sameRemoteHost(a: WorkspaceLocation, b: WorkspaceLocation): boolean {
  if (a.kind === "ssh" && b.kind === "ssh") {
    return a.host === b.host && a.user === b.user && (a.port ?? 22) === (b.port ?? 22);
  }
  return a.kind === "wsl" && b.kind === "wsl" && a.distro === b.distro;
}

export function sshChannelOptionsFromLocation(
  location: SshWorkspaceLocation,
  remoteCommand: string,
  controlPath?: string,
): CreateSshChannelOptions {
  return {
    host: location.host,
    user: location.user,
    port: location.port,
    identityFile: location.identityFile,
    authMode: location.authMode,
    remoteCommand,
    controlPath,
  };
}
