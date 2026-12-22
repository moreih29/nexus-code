import i18next from "i18next";
import type { ChatModel } from "./model";

const GONE =
  /\bno rollout found for thread id\b|\bmissing source rollout\b|\bNo conversation found with session ID\b|^session \S+ is not in the profile that kept it$/;

interface StartOutcome {
  readonly error?: string | undefined;
  readonly exit?: ChatModel["exit"];
}

export function conversationGone({ error, exit }: StartOutcome): boolean {
  return [error, exit?.stderrTail].some((text) => text !== undefined && GONE.test(text));
}

interface OpenedChat {
  readonly state: { phase: string; error?: string | undefined; model: Pick<ChatModel, "exit"> };
}

export function whyNotRunning({ state }: OpenedChat, otherwise: string): string {
  return conversationGone({ error: state.error, exit: state.model.exit })
    ? i18next.t("chat.phase.gone")
    : otherwise;
}

export async function openShownChat(chat: OpenedChat & { open(): Promise<void> }): Promise<void> {
  const { phase, error, model } = chat.state;
  if (phase === "failed" && conversationGone({ error, exit: model.exit })) return;
  await chat.open();
}
