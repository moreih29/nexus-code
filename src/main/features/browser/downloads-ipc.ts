import { ipcContract } from "../../../shared/ipc/contract";
import { ipcOk } from "../../../shared/ipc/result";
import { broadcast, register, validateArgs } from "../../infra/ipc-router/index";
import { watchDownloads } from "./downloads";
import { DownloadLog } from "./downloads-log";

const c = ipcContract.browserDownloads.call;

export interface DownloadShell {
  openPath(file: string): Promise<string>;
  showItemInFolder(file: string): void;
}

export function registerBrowserDownloadsChannel(shell: DownloadShell): DownloadLog {
  const log = new DownloadLog((downloads) =>
    broadcast("browserDownloads", "changed", { downloads }),
  );
  watchDownloads((item, partition) => log.add(item, partition));

  register("browserDownloads", {
    call: {
      list: () => ipcOk(log.list()),
      cancel: (args: unknown) => {
        log.cancel(validateArgs(c.cancel.args, args).id);
        return ipcOk(undefined);
      },
      open: async (args: unknown) => {
        const file = log.pathOf(validateArgs(c.open.args, args).id);
        return ipcOk(file !== null && (await shell.openPath(file)) === "");
      },
      show: (args: unknown) => {
        const file = log.pathOf(validateArgs(c.show.args, args).id);
        if (file !== null) shell.showItemInFolder(file);
        return ipcOk(undefined);
      },
      clear: (args: unknown) => {
        log.clear(validateArgs(c.clear.args, args).partition);
        return ipcOk(undefined);
      },
    },
    listen: { changed: {} },
  });
  return log;
}
