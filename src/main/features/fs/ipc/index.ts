import { register } from "../../../infra/ipc-router/index";
import type { WorkspaceStorage } from "../../../infra/storage/workspace-storage";
import { searchTextStream } from "../../search";
import { showItemInFolderHandler } from "../../shell/workspace-reveal";
import type { WorkspaceManager } from "../../workspace/manager";
import type { AgentFsWatcher } from "../bridge/agent-watch";
import { getExpandedHandler, setExpandedHandler } from "./expanded-handlers";
import {
  grantOutsideHandler,
  outsideExistsHandler,
  readBinaryHandler,
  readdirHandler,
  readExternalHandler,
  readFileHandler,
  readRangeHandler,
  statHandler,
} from "./read-handlers";
import { trashHandler } from "./trash-handler";
import { unwatchHandler, watchHandler } from "./watch-handlers";
import {
  copyFileHandler,
  createFileHandler,
  mkdirHandler,
  removeAllHandler,
  renameHandler,
  rmdirHandler,
  unlinkHandler,
  writeFileHandler,
} from "./write-handlers";

export function registerFsChannel(
  manager: WorkspaceManager,
  watcher: AgentFsWatcher,
  storage: WorkspaceStorage,
): void {
  register("fs", {
    keepOnRendererClose: ["writeFile", "createFile"],
    call: {
      readdir: readdirHandler(manager),
      stat: statHandler(manager),
      watch: watchHandler(watcher),
      unwatch: unwatchHandler(watcher),
      getExpanded: getExpandedHandler(manager, storage),
      setExpanded: setExpandedHandler(manager, storage),
      readFile: readFileHandler(manager),
      readBinary: readBinaryHandler(manager),
      readRange: readRangeHandler(manager),
      readExternal: readExternalHandler(manager),
      grantOutside: grantOutsideHandler(manager),
      outsideExists: outsideExistsHandler(manager),
      writeFile: writeFileHandler(manager),
      createFile: createFileHandler(manager),
      mkdir: mkdirHandler(manager),
      unlink: unlinkHandler(manager),
      rmdir: rmdirHandler(manager),
      rename: renameHandler(manager),
      copyFile: copyFileHandler(manager),
      removeAll: removeAllHandler(manager),
      trash: trashHandler(manager),
      showItemInFolder: showItemInFolderHandler(manager),
    },
    listen: {
      changed: {},
    },
    stream: {
      searchText: searchTextStream(manager),
    },
  });
}
