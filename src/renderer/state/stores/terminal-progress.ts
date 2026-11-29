import { create } from "zustand";
import type { TerminalProgress } from "../../services/terminal/osc-progress";

interface TerminalProgressStore {
  byTab: Record<string, TerminalProgress>;
  setProgress: (tabId: string, progress: TerminalProgress | null) => void;
}

export const useTerminalProgressStore = create<TerminalProgressStore>((set) => ({
  byTab: {},
  setProgress: (tabId, progress) =>
    set((s) => {
      const current = s.byTab[tabId];
      if (progress === null) {
        if (!current) return s;
        const { [tabId]: _, ...rest } = s.byTab;
        return { byTab: rest };
      }
      if (current?.state === progress.state && current.percent === progress.percent) return s;
      return { byTab: { ...s.byTab, [tabId]: progress } };
    }),
}));

export function useTerminalProgress(tabId: string): TerminalProgress | undefined {
  return useTerminalProgressStore((s) => s.byTab[tabId]);
}
