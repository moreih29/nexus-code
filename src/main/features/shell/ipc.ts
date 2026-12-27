import { ipcContract } from "../../../shared/ipc/contract";
import type { SystemStats } from "../../../shared/system/stats";
import { register, validateArgs } from "../../infra/ipc-router/index";
import { appErrors, type RecordError } from "../../infra/recent-errors";
import { openNewWindowHandler } from "../window/ipc";
import { fontNames } from "./font-names";
import { logsPathHandler, openLogsFolderHandler } from "./logs";
import {
  getElectronSystemShell,
  type LocalWorkspaceRoots,
  openPathExternalHandler,
  revealInOSHandler,
} from "./open-path";
import {
  folderBlockedHandler,
  openPrivacySettings,
  privacyItems,
  requestMediaAccess,
} from "./privacy";

const STATE_CODES: ReadonlySet<string> = new Set(["page_held"]);

export interface RegisterSystemChannelOptions {
  readonly openNewWindow?: () => unknown;
  readonly stats?: (args: unknown) => Promise<SystemStats | null>;
  readonly recordError?: RecordError;
  readonly localWorkspaceRoots?: LocalWorkspaceRoots;
}

export function registerSystemChannel(options: RegisterSystemChannelOptions = {}): void {
  register("system", {
    call: {
      openPathExternal: openPathExternalHandler(
        getElectronSystemShell(),
        options.localWorkspaceRoots,
      ),
      revealInOS: revealInOSHandler(getElectronSystemShell(), options.localWorkspaceRoots),
      logsPath: logsPathHandler(),
      openLogsFolder: openLogsFolderHandler(),
      openPrivacySettings,
      privacyItems: async () => privacyItems(),
      requestMediaAccess,
      folderBlocked: folderBlockedHandler,
      openNewWindow: openNewWindowHandler(options.openNewWindow ?? (() => {})),
      stats: options.stats ?? (async () => null),
      fontNames: async () => ({ groups: await fontNames() }),
      recordError: async (args: unknown) => {
        const { area, code, status, message } = validateArgs(
          ipcContract.system.call.recordError.args,
          args,
        );
        const record = STATE_CODES.has(code) ? appErrors.recordState : appErrors.record;
        (options.recordError ?? record)(area, code, status, message);
      },
    },
    listen: {},
  });
}
