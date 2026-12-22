import { useEffect, useState } from "react";
import { ipcCallResult } from "../../../ipc/client";
import {
  type PreviewScopeCandidate,
  scopedBase,
} from "../../../services/editor/preview/html-document";

export interface PreviewScope {
  scope: string;
  base: string;
}

export function usePreviewScope(
  workspaceId: string,
  candidates: readonly PreviewScopeCandidate[],
  reads: boolean,
): PreviewScope | null | undefined {
  const [held, setHeld] = useState<{ key: string; scope: PreviewScope | null } | null>(null);
  const key = `${workspaceId}\0${reads}\0${candidates.map(({ dir, sub }) => `${dir}\0${sub}`).join("\0")}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the candidates
  useEffect(() => {
    let live = true;
    const open = async (): Promise<PreviewScope | null> => {
      for (const { dir, sub } of candidates) {
        const result = await ipcCallResult("preview", "openScope", {
          workspaceId,
          dir,
          page: sub,
          reads,
        }).catch(() => null);
        const scope = result?.ok ? result.value : null;
        if (scope) return { scope: scope.scope, base: scopedBase(scope.base, sub) };
      }
      return null;
    };
    void open().then((scope) => {
      if (live) setHeld({ key, scope });
    });
    return () => {
      live = false;
    };
  }, [workspaceId, key]);
  return held?.key === key ? held.scope : undefined;
}
