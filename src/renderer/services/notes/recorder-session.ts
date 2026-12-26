import { VOICE_CLOSE_SIGNED_OUT } from "../../../shared/remote/voice";
import { ipcCallResult } from "../../ipc/client";
import { type Active, live, type StartingVoice, type TakeFailure } from "./recorder-state";

export interface OpenedVoice {
  id: string;
  sampleRate: number;
  failure(): TakeFailure | null;
}

export async function openVoice(a: Active): Promise<OpenedVoice | TakeFailure> {
  const starting: StartingVoice = { startId: crypto.randomUUID(), id: null, closed: new Map() };
  a.startingVoice = starting;
  try {
    const started = await ipcCallResult("remote", "voiceStart", {
      language: a.language,
      purpose: "note",
      ...(a.hints?.length ? { noteTerms: a.hints } : {}),
      startId: starting.startId,
    });
    if (live.active !== a) {
      if (started.ok && started.value.status === "ready")
        void ipcCallResult("remote", "voiceCancel", { id: started.value.id });
      return "gone";
    }
    if (!started.ok) return "failed";
    if (started.value.status === "failed") return started.value.reason;
    const { id, sampleRate } = started.value;
    starting.id = id;
    const failure = () => {
      if (live.active !== a) return "gone";
      const code = starting.closed.get(id);
      if (code === undefined) return null;
      return code === VOICE_CLOSE_SIGNED_OUT ? "signed-out" : "dropped";
    };
    return failure() ?? { id, sampleRate, failure };
  } catch {
    return live.active === a ? "failed" : "gone";
  }
}
