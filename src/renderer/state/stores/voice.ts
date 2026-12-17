import { create } from "zustand";

export type VoiceLanguagePreference = "app" | "multi";

interface VoiceState {
  language: VoiceLanguagePreference;
  hydrate(state: { voiceLanguage?: VoiceLanguagePreference }): void;
  setLanguage(language: VoiceLanguagePreference): void;
}

export const useVoiceStore = create<VoiceState>((set) => ({
  language: "app",
  hydrate(state) {
    set({
      language: state.voiceLanguage ?? "app",
    });
  },
  setLanguage(language) {
    set({ language });
  },
}));
