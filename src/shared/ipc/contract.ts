import { agentContracts } from "./contract-agents";
import { appContracts } from "./contract-app";
import { chatContracts } from "./contract-chat";
import { notesContracts } from "./contract-notes";
import { remoteContracts } from "./contract-remote";
import { toolContracts } from "./contract-tools";
import { workspaceContracts } from "./contract-workspace";

export {
  type InferArgs,
  type InferComplete,
  type InferProgress,
  type InferReturn,
  type StreamProcedure,
  stream,
} from "./contract-procedures";
export {
  type ChatPeekTail,
  type PeerNoteRead,
  type PrintRunReaderResult,
  type PrintRunTranscriptResult,
  type RolloutEvent,
  type TranscriptPageResult,
  WorkspaceReorderArgsSchema,
  WorkspaceReorderedEventSchema,
} from "./contract-schemas";

const coreIpcContract = {
  ...workspaceContracts,
  ...chatContracts,
  ...toolContracts,
  ...appContracts,
  ...agentContracts,
};

export const ipcContract: typeof coreIpcContract & typeof remoteContracts & typeof notesContracts =
  {
    ...coreIpcContract,
    ...remoteContracts,
    ...notesContracts,
  };

export type IpcContract = typeof ipcContract;
