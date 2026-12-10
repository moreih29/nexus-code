import { create } from "zustand";
import type { ClaudeChoice } from "../../../shared/notes/summary";

export type VoiceLanguagePreference = "app" | "multi";

interface VoiceState {
  language: VoiceLanguagePreference;
  sendNames: boolean;
  collectTerms: boolean;
  collectAgent: ClaudeChoice;
  hydrate(state: {
    voiceLanguage?: VoiceLanguagePreference;
    voiceSendNames?: boolean;
    voiceTermCollect?: boolean;
    voiceCollectAgent?: ClaudeChoice;
  }): void;
  setLanguage(language: VoiceLanguagePreference): void;
  setSendNames(sendNames: boolean): void;
  setCollectTerms(collectTerms: boolean): void;
  setCollectAgent(collectAgent: ClaudeChoice): void;
}

export const useVoiceStore = create<VoiceState>((set) => ({
  language: "app",
  sendNames: false,
  collectTerms: false,
  collectAgent: {},
  hydrate(state) {
    set({
      language: state.voiceLanguage ?? "app",
      sendNames: state.voiceSendNames ?? false,
      collectTerms: state.voiceTermCollect ?? false,
      collectAgent: state.voiceCollectAgent ?? {},
    });
  },
  setLanguage(language) {
    set({ language });
  },
  setSendNames(sendNames) {
    set({ sendNames });
  },
  setCollectTerms(collectTerms) {
    set({ collectTerms });
  },
  setCollectAgent(collectAgent) {
    set({ collectAgent });
  },
}));
