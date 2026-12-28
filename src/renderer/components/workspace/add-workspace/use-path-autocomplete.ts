import type { KeyboardEvent } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isImeComposing } from "@/utils/ime";
import { joinPeerPath } from "../../../utils/peer-path";
import { type FolderListing, matchingFolders, splitFolderInput } from "./folder-listing";

type FolderEntry = FolderListing["entries"][number];

export interface UsePathAutocompleteParams {
  readonly pathInput: string;
  readonly showHidden: boolean;
  readonly browse: (dir: string) => Promise<FolderListing>;
  readonly onSelectPath: (targetPath: string) => void;
}

export interface PathAutocomplete {
  readonly suggestionsOpen: boolean;
  readonly activeSuggestionIndex: number;
  readonly filteredSuggestions: readonly FolderEntry[];
  readonly suggestionsDirLoading: boolean;
  readonly comboboxRef: React.RefObject<HTMLDivElement | null>;
  readonly activeOptionRef: React.RefObject<HTMLButtonElement | null>;
  readonly handleInputChange: () => void;
  readonly handleKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  readonly selectSuggestion: (entry: FolderEntry) => void;
  readonly closeSuggestions: () => void;
}

export function usePathAutocomplete({
  pathInput,
  showHidden,
  browse,
  onSelectPath,
}: UsePathAutocompleteParams): PathAutocomplete {
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(-1);
  const [suggestionDir, setSuggestionDir] = useState("");
  const [suggestionEntries, setSuggestionEntries] = useState<readonly FolderEntry[]>([]);
  const [suggestionsLoading, setSuggestionsLoading] = useState(false);
  const suggestAbortRef = useRef<AbortController | null>(null);
  const comboboxRef = useRef<HTMLDivElement>(null);
  const activeOptionRef = useRef<HTMLButtonElement>(null);

  const loadSuggestions = useCallback(
    async (dir: string, abortSignal: AbortSignal): Promise<void> => {
      setSuggestionsLoading(true);
      try {
        const { entries } = await browse(dir);
        if (abortSignal.aborted) return;
        setSuggestionDir(dir);
        setSuggestionEntries(entries);
      } catch {
        if (abortSignal.aborted) return;
        setSuggestionDir(dir);
        setSuggestionEntries([]);
      } finally {
        if (!abortSignal.aborted) setSuggestionsLoading(false);
      }
    },
    [browse],
  );

  const { dir: inputDir, partial: inputPartial } = useMemo(
    () => splitFolderInput(pathInput),
    [pathInput],
  );

  const filteredSuggestions = useMemo<readonly FolderEntry[]>(() => {
    if (suggestionDir !== inputDir) return [];
    return matchingFolders(suggestionEntries, inputPartial, showHidden);
  }, [suggestionEntries, suggestionDir, inputDir, inputPartial, showHidden]);

  const suggestionsDirLoading = suggestionsLoading || suggestionDir !== inputDir;

  useEffect(() => {
    if (!suggestionsOpen || suggestionDir === inputDir) return;
    suggestAbortRef.current?.abort();
    const controller = new AbortController();
    suggestAbortRef.current = controller;
    void loadSuggestions(inputDir, controller.signal);
    return () => controller.abort();
  }, [suggestionsOpen, inputDir, suggestionDir, loadSuggestions]);

  useEffect(() => {
    setActiveSuggestionIndex((cur) => {
      if (filteredSuggestions.length === 0) return -1;
      return Math.min(Math.max(cur, 0), filteredSuggestions.length - 1);
    });
  }, [filteredSuggestions.length]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: intentionally re-runs on highlight change
  useEffect(() => {
    activeOptionRef.current?.scrollIntoView({ block: "nearest" });
  }, [activeSuggestionIndex]);

  useEffect(() => {
    if (!suggestionsOpen) return;
    function handlePointerDown(event: PointerEvent): void {
      if (comboboxRef.current && !comboboxRef.current.contains(event.target as Node)) {
        setSuggestionsOpen(false);
      }
    }
    function handleEscape(event: globalThis.KeyboardEvent): void {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      setSuggestionsOpen(false);
    }
    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleEscape, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleEscape, true);
    };
  }, [suggestionsOpen]);

  const closeSuggestions = useCallback((): void => {
    setSuggestionsOpen(false);
  }, []);

  const selectSuggestion = useCallback(
    (entry: FolderEntry): void => {
      const targetPath = joinPeerPath(inputDir, entry.name);
      setActiveSuggestionIndex(-1);
      onSelectPath(targetPath);
    },
    [inputDir, onSelectPath],
  );

  const handleInputChange = useCallback((): void => {
    setSuggestionsOpen(true);
    setActiveSuggestionIndex(0);
  }, []);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>): void => {
      if (isImeComposing(event)) return;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        if (filteredSuggestions.length === 0) return;
        setSuggestionsOpen(true);
        setActiveSuggestionIndex((cur) => (cur + 1) % filteredSuggestions.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        if (filteredSuggestions.length === 0) return;
        setSuggestionsOpen(true);
        setActiveSuggestionIndex((cur) => (cur <= 0 ? filteredSuggestions.length - 1 : cur - 1));
        return;
      }
      if (event.key === "Enter" && suggestionsOpen && activeSuggestionIndex >= 0) {
        const entry = filteredSuggestions[activeSuggestionIndex];
        if (entry) {
          event.preventDefault();
          selectSuggestion(entry);
        }
        return;
      }
    },
    [filteredSuggestions, suggestionsOpen, activeSuggestionIndex, selectSuggestion],
  );

  return {
    suggestionsOpen,
    activeSuggestionIndex,
    filteredSuggestions,
    suggestionsDirLoading,
    comboboxRef,
    activeOptionRef,
    handleInputChange,
    handleKeyDown,
    selectSuggestion,
    closeSuggestions,
  };
}
