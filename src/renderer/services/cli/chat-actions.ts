import type { ChatHandlers } from "./chat-handler-types";
import { readHandlers } from "./chat-handlers-read";
import { sessionHandlers } from "./chat-handlers-session";
import { turnHandlers } from "./chat-handlers-turn";

export { peekChat, peekChatInfo } from "./chat-action-tabs";

export const chatHandlers: ChatHandlers = {
  ...readHandlers,
  ...turnHandlers,
  ...sessionHandlers,
};
