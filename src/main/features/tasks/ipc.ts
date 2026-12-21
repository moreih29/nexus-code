import { ipcContract } from "../../../shared/ipc/contract";
import { ipcErr, ipcOk } from "../../../shared/ipc/result";
import { createLogger } from "../../../shared/log/main";
import { register, validateArgs } from "../../infra/ipc-router/index";
import { handleGitHandlerError } from "../git/ipc/git-result";
import {
  createTask,
  forgetGoneTasks,
  removeTask,
  TaskError,
  type TaskServiceDeps,
} from "./service";

const c = ipcContract.task.call;
const log = createLogger("task");

export const GONE_TASKS_CHECK_MS = 15_000;

export function registerTaskChannel(deps: TaskServiceDeps): void {
  setTimeout(() => {
    void forgetGoneTasks(deps).then(
      (gone) => {
        if (gone.length) log.info(`forgot ${gone.length} worktrees whose folders are gone`);
      },
      (error: unknown) =>
        log.warn(
          `could not look for worktrees whose folders are gone: ${error instanceof Error ? error.message : String(error)}`,
        ),
    );
  }, GONE_TASKS_CHECK_MS).unref?.();
  register("task", {
    call: {
      create: async (args: unknown) => {
        try {
          return ipcOk(await createTask(deps, validateArgs(c.create.args, args)));
        } catch (error) {
          return taskErrorResult(error);
        }
      },
      remove: async (args: unknown) => {
        try {
          return ipcOk(await removeTask(deps, validateArgs(c.remove.args, args)));
        } catch (error) {
          return taskErrorResult(error);
        }
      },
    },
    listen: {},
  });
}

function taskErrorResult(error: unknown) {
  log.warn(`task call failed: ${error instanceof Error ? error.message : String(error)}`);
  if (error instanceof TaskError) return ipcErr(error.kind, error.message);
  return handleGitHandlerError(error);
}
