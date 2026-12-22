import { stat } from "node:fs/promises";
import path from "node:path";
import type { WebContents } from "electron";
import { firstMatch } from "../../../infra/security/bounded-match";
import { answerLeave, leaveAsk } from "../../browser/leave-guard";
import { CliError } from "../context";
import type { ConsoleEntry } from "./console-log";
import type { PageDialog } from "./dialog";
import { CdpDriverInput } from "./driver-input";
import {
  type ActionResult,
  ANSWER_MS,
  type BrowserWaitCondition,
  CLEANUP_MS,
  CLEAR_FILES,
  DialogShown,
  delay,
  EVALUATE_MS,
  type EvaluateResult,
  FILE_INPUT,
  looksLikeText,
  OBJECT_GROUP,
  PageSilent,
  type RemoteObject,
  type RequestDetails,
  type ResponseBody,
  WAIT_POLL_MS,
} from "./driver-support";
import type { NetworkEntry } from "./network-log";
import { ARM_PROMPT } from "./page-scripts";
import type { PickedElement } from "./pick";

export abstract class CdpDriverPage extends CdpDriverInput {
  upload(tabId: string, target: string, files: readonly string[]): Promise<ActionResult> {
    this.notPicking(tabId);
    return this.with(tabId, async (contents, state) => {
      for (const file of files) {
        const found = await stat(file).catch(() => null);
        if (!found?.isFile()) throw new CliError(`no file at ${file}`);
      }
      const el = await this.locate(contents, state, target);
      const input = await this.call<{ file: boolean; multiple: boolean }>(
        contents,
        el.objectId,
        FILE_INPUT,
        [],
        el.session,
      );
      if (!input.file) throw new CliError(`${el.label} is not a file input`);
      if (files.length > 1 && !input.multiple) {
        throw new CliError(`${el.label} takes one file, not ${files.length}`);
      }
      const before = this.mark(contents);
      if (files.length === 0) await this.call(contents, el.objectId, CLEAR_FILES, [], el.session);
      else {
        await this.send(
          contents,
          "DOM.setFileInputFiles",
          { files, backendNodeId: el.backendNodeId },
          ANSWER_MS,
          el.session,
        );
      }
      const names = files.map((f) => path.basename(f)).join(", ");
      return this.after(contents, `Gave ${el.label} ${names || "no file"}.`, before);
    });
  }

  dialog(tabId: string): Promise<PageDialog | null> {
    return this.with(
      tabId,
      async (contents) => {
        await this.attach(contents);
        const open = this.dialogs.get(contents);
        if (open) return open;
        const ask = leaveAsk(contents);
        return ask ? { type: "beforeunload", message: "", url: ask.url } : null;
      },
      { dialog: true },
    );
  }

  answerDialog(tabId: string, accept: boolean): Promise<ActionResult> {
    return this.with(
      tabId,
      async (contents) => {
        const dialog = this.dialogs.get(contents);
        const ask = dialog ? undefined : leaveAsk(contents);
        if (!dialog && !ask) throw new CliError("the page shows no dialog");
        const before = this.mark(contents);
        if (!dialog) {
          answerLeave(contents, accept);
          if (!accept) return this.after(contents, "Stayed on the page.", before);
          return this.after(
            contents,
            ask?.retry
              ? "Left the page."
              : "The page may be left now; do again what was to leave it.",
            before,
          );
        }
        await this.send(contents, "Page.handleJavaScriptDialog", { accept });
        this.dialogs.delete(contents);
        contents.emit("-cancel-dialogs");
        await this.send(
          contents,
          "Page.setInterceptFileChooserDialog",
          { enabled: false },
          CLEANUP_MS,
        ).catch(() => {});
        const answer = accept ? "OK" : "Cancel";
        return this.after(
          contents,
          `Answered ${answer} to the ${dialog.type} ${JSON.stringify(dialog.message)}.`,
          before,
        );
      },
      { dialog: true },
    );
  }

  answerPrompt(tabId: string, text: string): Promise<void> {
    return this.with(tabId, async (contents) => {
      await this.send(contents, "Runtime.evaluate", {
        expression: `(${ARM_PROMPT})(${JSON.stringify(text)})`,
      });
    });
  }

  inspect(tabId: string, target: string): Promise<PickedElement> {
    return this.withDrawn(tabId, async (contents, state) => {
      const el = await this.locate(contents, state, target);
      await this.send(
        contents,
        "DOM.scrollIntoViewIfNeeded",
        { backendNodeId: el.backendNodeId },
        ANSWER_MS,
        el.session,
      ).catch(() => {});
      return this.describePicked(tabId, contents, state, el.backendNodeId, {
        ...(el.session === undefined ? {} : { session: el.session }),
        ...(el.framed ? { framed: true } : {}),
      });
    });
  }

  evaluate(tabId: string, expression: string): Promise<unknown> {
    return this.with(tabId, async (contents) => {
      const run = async (method: string, params: object): Promise<RemoteObject> => {
        const res = await this.send<EvaluateResult>(contents, method, params, EVALUATE_MS).catch(
          (error: unknown) => {
            if (!(error instanceof PageSilent)) throw error;
            throw new CliError(
              `the script did not finish in ${EVALUATE_MS / 1000} s; if it still runs, the page stays stuck until its tab is closed`,
            );
          },
        );
        if (res.exceptionDetails) {
          const details = res.exceptionDetails;
          throw new CliError(
            `the page threw: ${details.exception?.description ?? String(details.exception?.value ?? details.text)}`,
          );
        }
        return res.result;
      };
      const given = await run("Runtime.evaluate", {
        expression,
        objectGroup: OBJECT_GROUP,
        awaitPromise: true,
        userGesture: true,
        replMode: true,
      });
      const { objectId } = given;
      const result =
        objectId === undefined
          ? given
          : given.subtype === "promise"
            ? await run("Runtime.awaitPromise", { promiseObjectId: objectId, returnByValue: true })
            : await run("Runtime.callFunctionOn", {
                objectId,
                functionDeclaration: "function () { return this; }",
                returnByValue: true,
              });
      if (result.unserializableValue !== undefined) return result.unserializableValue;
      return result.value;
    });
  }

  console(tabId: string, clear: boolean): readonly ConsoleEntry[] {
    this.contents(tabId);
    return this.consoles.get(tabId)?.log.read(clear) ?? [];
  }

  network(tabId: string, clear: boolean): readonly NetworkEntry[] {
    const contents = this.contents(tabId);
    try {
      this.attachNow(contents);
    } catch {
      return [];
    }
    return this.networks.get(contents)?.read(clear) ?? [];
  }

  request(tabId: string, id: number, maxBody: number): Promise<RequestDetails> {
    return this.with(tabId, async (contents) => {
      await this.attach(contents);
      const found = this.networks.get(contents)?.find(id);
      if (!found) throw new CliError(`no request ${id}; nexus browser network lists them`);
      const { entry, requestId } = found;
      let postData = entry.postData;
      if (postData === undefined && entry.hasPostData) {
        postData = await this.send<{ postData: string }>(contents, "Network.getRequestPostData", {
          requestId,
        }).then(
          (r) => r.postData,
          () => undefined,
        );
      }
      return {
        entry,
        ...(postData !== undefined ? { postData } : {}),
        body: await this.body(contents, entry, requestId, maxBody),
      };
    });
  }

  protected async body(
    contents: WebContents,
    entry: NetworkEntry,
    requestId: string,
    maxBody: number,
  ): Promise<ResponseBody> {
    if (entry.redirectedTo !== undefined) return { kind: "none", why: "it redirected" };
    if (entry.failure !== undefined) return { kind: "none", why: "it failed" };
    if (entry.size === undefined) return { kind: "none", why: "it has not finished" };
    try {
      const got = await this.send<{ body: string; base64Encoded: boolean }>(
        contents,
        "Network.getResponseBody",
        { requestId },
      );
      if (got.base64Encoded) {
        const bytes = Buffer.from(got.body, "base64");
        if (!looksLikeText(bytes)) return { kind: "binary", bytes: bytes.length };
        const text = bytes.toString("utf8");
        return { kind: "text", text: text.slice(0, maxBody), length: text.length };
      }
      return { kind: "text", text: got.body.slice(0, maxBody), length: got.body.length };
    } catch (error) {
      if (error instanceof DialogShown) throw error;
      return { kind: "none", why: "the page no longer keeps it" };
    }
  }

  async waitFor(
    tabId: string,
    condition: BrowserWaitCondition,
    timeoutMs: number,
  ): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const contents = this.contents(tabId);
      if (await this.holds(contents, condition)) return true;
      if (Date.now() >= deadline) return false;
      await delay(WAIT_POLL_MS);
    }
  }

  protected async holds(contents: WebContents, condition: BrowserWaitCondition): Promise<boolean> {
    switch (condition.kind) {
      case "load":
        return !contents.isLoading();
      case "url":
        return firstMatch(condition.pattern, [contents.getURL()]) !== undefined;
      case "text":
      case "selector": {
        const expression =
          condition.kind === "text"
            ? `(document.body?.innerText ?? "").includes(${JSON.stringify(condition.text)})`
            : `(() => { const el = document.querySelector(${JSON.stringify(condition.selector)}); return !!el && (el.checkVisibility ? el.checkVisibility() : true); })()`;
        let found: boolean;
        try {
          const res = await this.send<EvaluateResult>(contents, "Runtime.evaluate", {
            expression,
            returnByValue: true,
          });
          if (res.exceptionDetails) {
            if (condition.kind === "selector")
              throw new CliError(`${condition.selector} is not a CSS selector`, 2);
            return false;
          }
          found = res.result.value === true;
        } catch (error) {
          if (error instanceof CliError) throw error;
          return false;
        }
        return found !== condition.gone;
      }
    }
  }
}
