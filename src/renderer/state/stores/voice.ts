import { create } from "zustand";

export type VoiceLanguagePreference = "app" | "multi";

interface VoiceState {
  language: VoiceLanguagePreference;
  sendNames: boolean;
  collectTerms: boolean;
  hydrate(state: {
    voiceLanguage?: VoiceLanguagePreference;
    voiceSendNames?: boolean;
    voiceTermCollect?: boolean;
  }): void;
  setLanguage(language: VoiceLanguagePreference): void;
  setSendNames(sendNames: boolean): void;
  setCollectTerms(collectTerms: boolean): void;
}

export const useVoiceStore = create<VoiceState>((set) => ({
  language: "app",
  sendNames: false,
  collectTerms: false,
  hydrate(state) {
    set({
      language: state.voiceLanguage ?? "app",
      sendNames: state.voiceSendNames ?? false,
      collectTerms: state.voiceTermCollect ?? false,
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
}));
