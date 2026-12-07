import type { limitLog } from "../../shared/log/limit";
import type { createLogger } from "../../shared/log/main";
import type { SshBrowseSessionRegistry } from "../features/ssh/browse-session-registry";
import type { WorkspaceManager } from "../features/workspace/manager";
import type { GlobalStorage } from "../infra/storage/global-storage";
import type { StateService } from "../infra/storage/state-service";
import type { WorkspaceStorage } from "../infra/storage/workspace-storage";

export interface MainContext {
  userData: string;
  stateService: StateService;
  workspaceManager: WorkspaceManager;
  workspaceStorage: WorkspaceStorage;
  globalStorage: GlobalStorage;
  logger: ReturnType<typeof createLogger>;
  gitWatcherFailures: ReturnType<typeof limitLog>;
  sshBrowseRegistry: SshBrowseSessionRegistry;
}
