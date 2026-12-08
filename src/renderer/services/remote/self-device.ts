import { useEffect, useState } from "react";
import { observeRemoteAccount } from "./account";

let known: string | undefined;

export function useSelfDeviceId(): string | undefined {
  const [id, setId] = useState(known);
  useEffect(
    () =>
      observeRemoteAccount((state) => {
        known = state.status === "signed-in" ? state.device?.id : undefined;
        setId(known);
      }),
    [],
  );
  return id;
}
