import { useCallback, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { DEFAULT_VIEW_OPTIONS_BY_PANEL } from "../../../shared/types/panel";
import {
  EMPTY_PEER_VIEW,
  type PeerWorkspaceTarget,
  peerTargetId,
  usePeerWorkspaceStore,
} from "../../state/stores/peer-workspace";
import {
  type SearchRun,
  type SearchSession,
  useSearchSession,
  useSearchStore,
} from "../../state/stores/search";
import { SearchPanelView } from "../files/search/panel-view";
import { searchErrorText, unsupportedSearchPatternReason } from "../files/search/search-error-text";
import { openPeerResult, peerSearchErrorKey, searchPeer } from "./search-model";

export function PeerSearchPanel({
  target,
  canRead,
  rejoin,
  focusRequest,
}: {
  target: PeerWorkspaceTarget;
  canRead: boolean;
  rejoin: number;
  focusRequest?: number;
}) {
  const { t } = useTranslation();
  const { t: files } = useTranslation("files");
  const id = peerTargetId(target);
  const viewMode = usePeerWorkspaceStore(
    (state) => (state.views[id] ?? EMPTY_PEER_VIEW).searchViewMode,
  );
  const unsupported = useSearchSession(id)?.errorKind === "unsupported";
  const run = useCallback<SearchRun>(
    (query, { signal, onProgress }) => searchPeer(target, query, signal, onProgress),
    [target],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: a running search belongs to one connection
  useEffect(() => {
    const store = useSearchStore.getState();
    if (store.sessions.get(id)?.status === "error") store.clearSearch(id);
    return () => store.cancelSearch(id);
  }, [canRead, rejoin, id]);

  const errorText = ({ errorKind = "unavailable", errorMessage }: SearchSession) =>
    errorKind === "unavailable" && errorMessage && unsupportedSearchPatternReason(errorMessage)
      ? searchErrorText(errorMessage, files)
      : t(peerSearchErrorKey(errorKind));

  return (
    <SearchPanelView
      key={id}
      searchId={id}
      run={run}
      available={canRead && !unsupported}
      errorText={errorText}
      canRetry={!unsupported}
      viewMode={viewMode ?? DEFAULT_VIEW_OPTIONS_BY_PANEL.search.viewMode}
      onViewModeChange={(next) => usePeerWorkspaceStore.getState().setSearchViewMode(id, next)}
      onOpenMatch={(relative, range) => openPeerResult(target, relative, canRead, range)}
      focusRequest={focusRequest}
    />
  );
}
