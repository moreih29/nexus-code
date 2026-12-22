import type { WebContents } from "electron";
import { CliError } from "../context";
import { CdpDriverFrames } from "./driver-frames";
import {
  type ActionResult,
  ANSWER_MS,
  CLEANUP_MS,
  DialogShown,
  delay,
  type EvaluateResult,
  type Located,
  OBJECT_GROUP,
  type PageMark,
  UNCHANGED,
  WATCH_CHANGED,
  WATCH_MS,
  WATCH_POLL_MS,
  WATCH_START,
} from "./driver-support";

interface PageWatch {
  readonly objectId: string;
  readonly session?: string;
}

export abstract class CdpDriverWatch extends CdpDriverFrames {
  protected abstract mark(contents: WebContents): PageMark;
  protected abstract failure(contents: WebContents, before: PageMark): string | null;

  protected async act(
    contents: WebContents,
    text: string,
    before: PageMark,
    input: () => Promise<void>,
    watchOn?: Located,
  ): Promise<ActionResult> {
    this.choosers.delete(contents);
    await this.send(contents, "Page.setInterceptFileChooserDialog", { enabled: true });
    const watch = await this.startWatch(contents, watchOn).catch(() => null);
    try {
      await input();
    } catch (error) {
      if (!(error instanceof DialogShown)) throw error;
      return {
        text: `${text}\n${error.message}`,
        url: contents.getURL(),
        title: contents.getTitle(),
        navigated: false,
      };
    } finally {
      if (!this.dialogs.has(contents)) {
        await this.send(
          contents,
          "Page.setInterceptFileChooserDialog",
          { enabled: false },
          CLEANUP_MS,
        ).catch(() => {});
      }
    }
    const result = await this.after(contents, text, before);
    const told = () => {
      const now = this.mark(contents);
      return (
        now.download !== before.download ||
        now.opened !== before.opened ||
        now.ask !== before.ask ||
        this.failure(contents, before) !== null
      );
    };
    if (this.choosers.has(contents)) {
      return {
        ...result,
        text: `${result.text}\nIt opened a file chooser, which was not shown; give the input files with nexus browser upload.`,
      };
    }
    if (told()) return result;
    const quiet =
      watch !== null &&
      !result.navigated &&
      !this.dialogs.has(contents) &&
      !contents.isLoading() &&
      (await this.unchanged(contents, watch, told));
    if (told()) return this.after(contents, text, before);
    return quiet ? { ...result, text: `${result.text}\n${UNCHANGED}` } : result;
  }

  protected async startWatch(contents: WebContents, on: Located | undefined): Promise<PageWatch> {
    const target = on ?? {
      objectId: (
        await this.send<EvaluateResult>(contents, "Runtime.evaluate", {
          expression: "document",
          objectGroup: OBJECT_GROUP,
        })
      ).result.objectId,
    };
    if (!target.objectId) throw new CliError("the page has no document");
    const session = on?.session;
    const res = await this.send<EvaluateResult>(
      contents,
      "Runtime.callFunctionOn",
      { objectId: target.objectId, functionDeclaration: WATCH_START, objectGroup: OBJECT_GROUP },
      ANSWER_MS,
      session,
    );
    const objectId = res.result.objectId;
    if (res.exceptionDetails || !objectId) throw new CliError("cannot watch the page");
    return { objectId, ...(session === undefined ? {} : { session }) };
  }

  protected async unchanged(
    contents: WebContents,
    watch: PageWatch,
    told: () => boolean,
  ): Promise<boolean> {
    const deadline = Date.now() + WATCH_MS;
    for (;;) {
      const last = Date.now() >= deadline;
      const changed = await this.call<boolean | null>(
        contents,
        watch.objectId,
        WATCH_CHANGED,
        [last],
        watch.session,
      ).catch(() => null);
      if (changed !== false || told()) {
        if (!last) {
          await this.call(contents, watch.objectId, WATCH_CHANGED, [true], watch.session).catch(
            () => {},
          );
        }
        return false;
      }
      if (last) return true;
      await delay(WATCH_POLL_MS);
    }
  }
}
