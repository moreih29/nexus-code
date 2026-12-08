import type { CliUiOp } from "../../../shared/cli/ui";
import type { CliUiHandler } from "./handler";

export type ChatOp = Extract<CliUiOp, `chat.${string}`>;

export type ChatHandlers = { [K in ChatOp]: CliUiHandler<K> };
