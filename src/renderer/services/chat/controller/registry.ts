import { ipcCallResult } from "../../../ipc/client";
import { registerWorkspaceCleanup } from "../../../state/workspace-cleanup";
import { chatKey } from "../store";
import type { AgentTarget } from "./support";

interface Registered<Hooks> {
  readonly key: string;
  setHooks(hooks: Hooks): void;
  dispose(): void;
  close(): Promise<void>;
  profileConnectionChanged(profileId: string): void;
}

export class ControllerRegistry<
  Target extends AgentTarget,
  Hooks,
  Controller extends Registered<Hooks>,
> {
  private readonly controllers = new Map<string, Controller>();

  constructor(private readonly create: (target: Target, hooks?: Hooks) => Controller) {
    registerWorkspaceCleanup((workspaceId) => {
      const prefix = chatKey(workspaceId, "");
      for (const [key, controller] of this.controllers) {
        if (key.startsWith(prefix)) controller.dispose();
      }
    });
  }

  find(workspaceId: string, tabId: string): Controller | undefined {
    return this.controllers.get(chatKey(workspaceId, tabId));
  }

  open(target: Target, hooks?: Hooks): Controller {
    const known = this.find(target.workspaceId, target.tabId);
    if (known) {
      if (hooks) known.setHooks(hooks);
      return known;
    }
    const controller = this.create(target, hooks);
    this.controllers.set(controller.key, controller);
    return controller;
  }

  release(controller: Controller): void {
    if (this.controllers.get(controller.key) === controller)
      this.controllers.delete(controller.key);
  }

  profileConnectionChanged(profileId: string): void {
    for (const controller of this.controllers.values())
      controller.profileConnectionChanged(profileId);
  }

  close(workspaceId: string, tabId: string): void {
    const controller = this.find(workspaceId, tabId);
    if (controller) {
      void controller.close();
      return;
    }
    void ipcCallResult("chat", "close", { workspaceId, tabId }).catch(() => {});
  }
}
