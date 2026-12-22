import fs from "node:fs";
import path from "node:path";
import { app, dialog } from "electron";
import { resources } from "../../shared/i18n";
import type { AppState } from "../../shared/types/app-state";
import {
  type WorkspaceMeta,
  WorkspaceMetaSchema,
  workspaceLocationKey,
} from "../../shared/types/workspace";
import { describeError } from "../infra/error-safety-net";
import { GlobalStorage } from "../infra/storage/global-storage";
import type { MainContext } from "./context";

type Logger = Pick<MainContext["logger"], "error" | "warn">;

export function startFailed(logger: Logger, error: unknown): never {
  logger.error(`NexusCode did not start: ${describeError(error)}`);
  const korean = Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase().startsWith("ko");
  const { title, message } = resources[korean ? "ko" : "en"].dialog.startFailed;
  dialog.showErrorBox(title, `${message}\n\n${describeError(error).split("\n")[0]}`);
  process.exit(1);
}

export function openGlobalStorage(logger: Logger, userData: string) {
  try {
    const { opened, aside } = GlobalStorage.openFile(path.join(userData, "state.db"));
    if (aside) logger.error(`The workspace list was unreadable and moved to ${aside}`);
    return { storage: opened, lost: aside !== null };
  } catch (error) {
    return startFailed(logger, error);
  }
}

export function savedWorkspaces(workspacesDir: string, ids: readonly string[]): WorkspaceMeta[] {
  return ids.flatMap((id) => {
    try {
      const file = path.join(workspacesDir, id, "workspace.json");
      const parsed = WorkspaceMetaSchema.safeParse(JSON.parse(fs.readFileSync(file, "utf8")));
      return parsed.success && parsed.data.id === id ? [parsed.data] : [];
    } catch {
      return [];
    }
  });
}

function neverOpenedWorkspaces(
  workspacesDir: string,
  opened: readonly WorkspaceMeta[],
): WorkspaceMeta[] {
  const taken = new Set(opened.map(({ location }) => workspaceLocationKey(location)));
  const others = savedWorkspaces(workspacesDir, fs.readdirSync(workspacesDir));
  return others.filter(({ location }) => {
    const key = workspaceLocationKey(location);
    if (location.kind !== "local" || taken.has(key) || !fs.existsSync(location.rootPath))
      return false;
    taken.add(key);
    return true;
  });
}

export function restoreWorkspaceList(
  logger: Logger,
  storage: GlobalStorage,
  workspacesDir: string,
  state: Pick<AppState, "layoutByWorkspace" | "lastActiveWorkspaceId">,
): void {
  const ids = new Set(Object.keys(state.layoutByWorkspace ?? {}));
  if (state.lastActiveWorkspaceId) ids.add(state.lastActiveWorkspaceId);
  const opened = savedWorkspaces(workspacesDir, [...ids]);
  const others = neverOpenedWorkspaces(workspacesDir, opened);
  for (const meta of [...opened, ...others]) storage.addWorkspace(meta);
  logger.warn(
    `Put back ${opened.length} of ${ids.size} workspaces from their own folders, and ${others.length} without a saved layout`,
  );
}

export function startOrQuit(logger: Logger, hasWindow: () => boolean, start: Promise<void>): void {
  void start.catch((error: unknown) => {
    if (hasWindow()) logger.error(`Startup stopped after the window: ${describeError(error)}`);
    else {
      app.releaseSingleInstanceLock();
      startFailed(logger, error);
    }
  });
}
