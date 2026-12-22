import { connectionReasoningLevels } from "../../../../shared/agent-profiles/connection";
import { type RelaySender, relayedText } from "../../../../shared/chat/relay";
import { type HeldMessage, nextId, type SendOptions } from "../controller/support";
import { whyNotRunning } from "../conversation-gone";
import type { ImageBlock } from "../model";
import { isSaid } from "../model";
import type { ChatTabState } from "../store";
import { ChatNotSentError, isChatWriteRejected, type QueuedMessage } from "../transport/queue";
import { CodexControllerSessions } from "./controller-sessions";

import { CodexReplyError, log, MODE_SETTINGS, turnIdOf } from "./controller-support";
import { loseCodexLog, shownUserText } from "./model";

export abstract class CodexControllerTurn extends CodexControllerSessions {
  protected override resynced(running: boolean): void {
    if (running && (this.discoverAgents || this.dirtyAgents.size > 0)) this.armSubagentRefresh();
  }

  protected stateWithoutProgram(): ChatTabState {
    this.canonicalCwd = undefined;
    this.deferToolSendsForTurn = undefined;
    const { state } = this;
    return {
      ...state,
      model: loseCodexLog(this.model),
      queue: state.queue.map((item) =>
        item.afterTool !== undefined && item.status !== "sending"
          ? { ...item, afterTool: 0 }
          : item,
      ),
    };
  }

  override async prepareSend(): Promise<void> {
    await super.prepareSend();
    if (!(await this.ready)) throw new Error(this.state.error ?? "Codex has no thread to send to");
    this.flushNow();
  }

  async sendWithTiming(
    text: string,
    images: ImageBlock[],
    timing: "next" | "now",
    from?: RelaySender,
    device?: string,
    id?: string,
  ): Promise<string | undefined> {
    return (await this.sendMessage(text, images, { now: timing === "now", from, id, device }))
      ?.heldId;
  }

  protected turnModelSettings(model: string | undefined, effort: string | undefined) {
    const connection = this.connection;
    if (connection?.method !== "custom") {
      return { ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
    }
    const selected = model ?? this.model.model;
    const choice =
      connection.models.find(({ id }) => id === selected) ??
      connection.models.find(({ id }) => id === connection.defaultModel);
    if (!choice) return {};
    if (!choice.reasoning || choice.reasoning === "none") {
      const mode = this.model.collaborationMode ?? "default";
      return {
        collaborationMode: {
          mode,
          settings: {
            model: choice.id,
            reasoning_effort: null,
            developer_instructions:
              this.model.collaborationSettings?.[mode]?.developer_instructions ?? null,
          },
        },
      };
    }
    const chosenEffort = effort ?? this.model.effort;
    const allowed = connectionReasoningLevels(choice.reasoning);
    return {
      model: choice.id,
      effort: chosenEffort && allowed.includes(chosenEffort) ? chosenEffort : "low",
    };
  }

  protected async sendMessage(
    text: string,
    images: ImageBlock[],
    options: SendOptions,
  ): Promise<HeldMessage | undefined> {
    const { from, id, device, now, queued, localSubmission } = options;
    const collaboration = this.collaborationChange;
    if (this.changing) throw new ChatNotSentError(this.changingMessage());
    if (!(await this.ensureRunning()))
      throw new ChatNotSentError(whyNotRunning(this, this.state.error ?? "Codex is not running"));
    if (!(await this.ready))
      throw new ChatNotSentError(
        whyNotRunning(this, this.state.error ?? "Codex has no thread to send to"),
      );
    const pendingMode = collaboration ?? this.collaborationChange;
    if (pendingMode) await pendingMode;
    this.flushNow();
    if (now && !this.model.turnId && this.startingTurn) {
      await this.startingTurn.catch(() => {});
    }
    await this.settleRestart();
    this.checkSendable(options);
    const { running, turnId } = this.model;
    if (queued && !this.canSendQueued(queued)) return { heldId: queued.id };
    if (!queued && ((this.startingTurn && !turnId) || (running && (!now || !turnId)))) {
      return {
        heldId: this.hold({
          text,
          images,
          from,
          device,
          id,
          afterTool: now ? undefined : this.model.lastSeq,
        }),
      };
    }
    const threadId = this.model.threadId;
    if (!threadId) throw new Error("Codex has no thread to send to");
    this.markThreadUsed();
    const said = from && text ? relayedText(from, text) : text;
    const input = [
      ...(said ? [{ type: "text", text: said, text_elements: [] }] : []),
      ...images.map((image) => ({
        type: "image",
        url: `data:${image.mediaType};base64,${image.data}`,
      })),
    ];
    if (!this.titled && text.trim()) {
      this.titled = true;
      if (!this.model.items.some(isSaid)) {
        this.hooks.onFirstMessage?.(shownUserText(text).trim());
      }
    }
    const clientUserMessageId = queued?.clientUserMessageId ?? (id ? `peer-${id}` : nextId());
    const rememberUnconfirmed = (error: unknown) =>
      this.keepUnconfirmed(
        { id: clientUserMessageId, text, images, clientUserMessageId },
        error,
        () => this.tookMessage(clientUserMessageId),
      );
    const record = from ? { id: clientUserMessageId, from, at: Date.now() } : undefined;
    if (record) this.hooks.onRelayed?.(record);
    const told = (result: Record<string, unknown>, fallback?: string) => {
      const turn = turnIdOf(result) ?? fallback;
      if (record && turn) this.hooks.onRelayed?.({ ...record, turnId: turn });
    };
    if (running && turnId) {
      try {
        const result = await this.request("turn/steer", {
          threadId,
          clientUserMessageId,
          input,
          expectedTurnId: turnId,
        });
        told(result, turnId);
        return;
      } catch (err) {
        if (!(err instanceof CodexReplyError)) {
          if (!localSubmission || isChatWriteRejected(err) || this.disposed) throw err;
          rememberUnconfirmed(err);
          return;
        }
        this.flushNow();
        log.info(`steer not taken: ${(err as Error).message}`);
        if (this.model.running) {
          if (queued) {
            this.deferToolSendsForTurn = this.model.turnId;
            return { heldId: queued.id, afterTurn: true };
          }
          return {
            heldId: this.hold({
              text,
              images,
              from,
              device,
              id: id ?? clientUserMessageId,
              clientUserMessageId,
            }),
          };
        }
      }
    }
    const { model, effort, mode } = this.next;
    this.turnPicks = { threadId, clientId: clientUserMessageId, picks: this.next };
    const { reply, written } = this.requestWithWrite("turn/start", {
      threadId,
      clientUserMessageId,
      input,
      ...this.turnModelSettings(model, effort),
      ...(mode ? MODE_SETTINGS[mode] : {}),
    });
    const start = reply
      .then(
        (result) => {
          this.confirmTurnPicks(clientUserMessageId);
          told(result);
        },
        async (error: unknown) => {
          if (
            this.turnPicks?.clientId === clientUserMessageId &&
            (error instanceof CodexReplyError || isChatWriteRejected(error))
          ) {
            this.turnPicks = undefined;
          }
          if (!localSubmission && !id && error instanceof CodexReplyError) {
            await written.then(
              () => {
                const failed: QueuedMessage = {
                  id: clientUserMessageId,
                  text,
                  images,
                  ...(from ? { from } : {}),
                  ...(device ? { device } : {}),
                  status: "failed",
                  error: error.message.slice(0, 1000),
                };
                this.update((prev) => ({ ...prev, queue: [...prev.queue, failed] }));
              },
              () => {},
            );
          }
          throw error;
        },
      )
      .finally(() => {
        this.flushNow();
        this.startingTurn = undefined;
        this.sendNextQueued();
      });
    this.startingTurn = start;
    if (localSubmission) {
      try {
        await start;
      } catch (error) {
        if (error instanceof CodexReplyError || isChatWriteRejected(error) || this.disposed) {
          throw error;
        }
        rememberUnconfirmed(error);
      }
    } else if (id) await start;
    else {
      void start.catch(() => {});
      await written;
      this.flushNow();
    }
  }

  protected confirmTurnPicks(clientId: string): void {
    const sent = this.turnPicks;
    if (sent?.clientId !== clientId || sent.threadId !== this.currentThread()) return;
    this.turnPicks = undefined;
    const latest = this.next;
    const model = latest.model === sent.picks.model ? undefined : latest.model;
    const effort = latest.effort === sent.picks.effort ? undefined : latest.effort;
    const mode = latest.mode === sent.picks.mode ? undefined : latest.mode;
    this.next = {
      ...(model !== undefined ? { model } : {}),
      ...(effort !== undefined ? { effort } : {}),
      ...(mode !== undefined ? { mode } : {}),
    };
    if (model !== latest.model || effort !== latest.effort) {
      this.hooks.onChosen?.({ model, effort });
    }
  }
}
