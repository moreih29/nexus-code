import { useCallback, useEffect, useRef, useState } from "react";
import { joinPeerPath } from "../../../utils/peer-path";
import {
  type BrowseFolder,
  FolderFailure,
  type FolderListing,
  type FolderQuery,
  openFolderInput,
  sameFolder,
} from "./folder-listing";
import { type PathAutocomplete, usePathAutocomplete } from "./use-path-autocomplete";

const HOVER_PREFETCH_DELAY_MS = 150;

export interface FolderBrowser {
  readonly listing: FolderListing | null;
  readonly loading: boolean;
  readonly error: FolderFailure | null;
  readonly hidden: boolean;
  readonly input: string;
  readonly inputRef: React.RefObject<HTMLInputElement | null>;
  readonly autocomplete: PathAutocomplete;
  readonly type: (value: string) => void;
  readonly submit: () => void;
  readonly open: (path: string | undefined) => void;
  readonly enter: (name: string) => void;
  readonly retry: () => void;
  readonly setHidden: (hidden: boolean) => void;
  readonly hoverStart: (name: string) => void;
  readonly hoverEnd: () => void;
  readonly settle: () => Promise<FolderListing | null>;
}

export function useFolderBrowser({
  browse,
  start,
  connection,
}: {
  browse: BrowseFolder;
  start?: string;
  connection: string | null;
}): FolderBrowser {
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<FolderFailure | null>(null);
  const [hidden, setHiddenState] = useState(false);
  const [input, setInput] = useState(start ?? "");
  const inputRef = useRef<HTMLInputElement>(null);
  const cache = useRef(new Map<string, FolderListing>());
  const asked = useRef<FolderQuery>({ path: start, hidden: false });
  const turn = useRef(0);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const read = useCallback(
    async (query: FolderQuery): Promise<FolderListing> => {
      const answers = cache.current;
      const key = JSON.stringify([query.path, query.hidden]);
      const known = answers.get(key);
      if (known) return known;
      const answer = await browse(query);
      answers.set(key, answer);
      return answer;
    },
    [browse],
  );

  const load = useCallback(
    async (query: FolderQuery, shown = query.path): Promise<FolderListing | null> => {
      const mine = ++turn.current;
      asked.current = query;
      setLoading(true);
      setError(null);
      if (shown !== undefined) setInput(shown);
      try {
        const next = await read(query);
        if (turn.current !== mine) return null;
        setListing(next);
        if (shown === undefined) setInput(next.path);
        setLoading(false);
        return next;
      } catch (failure) {
        if (turn.current !== mine) return null;
        setError(
          failure instanceof FolderFailure ? failure : new FolderFailure("failed", String(failure)),
        );
        setLoading(false);
        return null;
      }
    },
    [read],
  );

  useEffect(() => {
    if (connection === null) return;
    cache.current = new Map();
    void load(asked.current);
    return () => {
      turn.current++;
    };
  }, [connection, load]);

  const hoverEnd = useCallback(() => {
    if (hoverTimer.current !== null) clearTimeout(hoverTimer.current);
    hoverTimer.current = null;
  }, []);
  useEffect(() => hoverEnd, [hoverEnd]);

  const suggest = useCallback((path: string) => read({ path, hidden: true }), [read]);
  const autocomplete = usePathAutocomplete({
    pathInput: input,
    showHidden: hidden,
    browse: suggest,
    onSelectPath: (path) => {
      void load({ path, hidden }, openFolderInput(path));
      inputRef.current?.focus();
    },
  });
  const { closeSuggestions, handleInputChange } = autocomplete;

  const open = (path: string | undefined) => {
    closeSuggestions();
    void load({ path, hidden });
  };
  const typed = input.trim();
  const settled =
    listing !== null &&
    error === null &&
    !loading &&
    sameFolder(typed || listing.path, listing.path);

  return {
    listing,
    loading,
    error,
    hidden,
    input,
    inputRef,
    autocomplete,
    type: (value) => {
      setInput(value);
      if (error?.kind === "missing" && listing) setError(null);
      handleInputChange();
    },
    submit: () => {
      closeSuggestions();
      if (typed && !settled) open(typed);
    },
    open,
    enter: (name) => {
      if (listing) open(joinPeerPath(listing.path, name));
    },
    retry: () => void load(asked.current),
    setHidden: (next) => {
      setHiddenState(next);
      void load({ path: listing?.path ?? asked.current.path, hidden: next });
    },
    hoverStart: (name) => {
      if (!listing) return;
      const path = joinPeerPath(listing.path, name);
      hoverEnd();
      hoverTimer.current = setTimeout(() => {
        void read({ path, hidden }).catch(() => {});
      }, HOVER_PREFETCH_DELAY_MS);
    },
    hoverEnd,
    settle: async () => {
      closeSuggestions();
      if (settled) return listing;
      return load({ path: typed || asked.current.path, hidden });
    },
  };
}
