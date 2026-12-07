import type { SshChannel, SshChannelLifecycleEvent } from "../../../infra/agent/ssh/channel";
import { RemoteConnectionsBase } from "./remote-base";

export abstract class RemoteConnectionsLifecycle extends RemoteConnectionsBase {
  protected handleSshChannelLifecycle(
    workspaceId: string,
    channel: SshChannel,
    event: SshChannelLifecycleEvent,
  ): void {
    if (this.sshChannels.get(workspaceId) !== channel) {
      return;
    }

    const ctx = this.state.contexts.get(workspaceId);
    if (!ctx) {
      this.sshChannels.delete(workspaceId);
      this.sshBootstraps.delete(workspaceId);
      return;
    }

    this.clearDegradedRecovery(workspaceId);

    if (event.type === "degraded") {
      this.state.broadcastConnectionStatus(workspaceId, "unstable");
      return;
    }

    if (event.type === "degraded-recovered") {
      const timer = setTimeout(() => {
        this.degradedRecoveryTimers.delete(workspaceId);
        if (this.sshChannels.get(workspaceId) === channel) {
          this.state.broadcastConnectionStatus(workspaceId, "connected");
        }
      }, 1000);
      timer.unref?.();
      this.degradedRecoveryTimers.set(workspaceId, timer);
      return;
    }

    if (event.type === "reconnecting") {
      this.state.broadcastConnectionStatus(workspaceId, "reconnecting");
      return;
    }

    if (event.type === "ready") {
      this.state.broadcastConnectionStatus(workspaceId, "connected");
      return;
    }

    if (event.type === "held-then-expired") {
      this.state.broadcastConnectionStatus(workspaceId, "held-then-expired");
      this.tearDownSshProvider(workspaceId, ctx);
      return;
    }

    const isAuthFailure =
      event.type === "failure" && (event.error as { code?: string }).code === "ssh.auth-failed";
    const meta = ctx.getMeta();
    const isInteractive = meta.location.kind === "ssh" && meta.location.authMode === "interactive";

    if (event.type === "failure" && !isAuthFailure) {
      this.state.broadcastConnectionStatus(workspaceId, "error");
    }

    this.tearDownSshProvider(workspaceId, ctx);

    if (isAuthFailure && isInteractive && this.state.isLiveContext(workspaceId, ctx)) {
      this.startSshReauth(ctx);
      return;
    }

    this.ptyReleaseHeld?.(workspaceId);
  }
}
