import { describe, expect, test } from "bun:test";
import { act } from "react";
import { useProfileLogin } from "../../../../../src/renderer/components/settings/panels/profile-login-dialog";
import { withTestDom } from "../../../../helpers/test-dom";

type Listener = (event: { id: string; code?: number | null; text?: string }) => void;

const refresh = async () => undefined;

function Probe({ round }: { round: number }) {
  const { login, exit, loginRef } = useProfileLogin("p1", round, refresh);
  return (
    <output>
      {JSON.stringify({ login: login?.id ?? null, exit: exit !== null, ref: loginRef.current })}
    </output>
  );
}

describe("signing a profile in again", () => {
  test("forgets the finished sign-in while the next one starts", async () => {
    await withTestDom(async (host, root) => {
      const listeners = new Map<string, Listener>();
      let prepares = 0;
      Object.assign(window, {
        ipc: {
          listen: (_channel: string, event: string, handler: Listener) => {
            listeners.set(event, handler);
            return () => listeners.delete(event);
          },
          call: (_channel: string, method: string) => {
            if (method === "prepare") {
              prepares += 1;
              return prepares === 1
                ? Promise.resolve({ dir: "/p1", linked: [], failed: [] })
                : new Promise(() => {});
            }
            if (method === "loginStart") return Promise.resolve({ id: "l1", command: "login" });
            return Promise.resolve(undefined);
          },
          cancel: () => {},
        },
      });
      const shown = () => JSON.parse(host.textContent ?? "{}");

      await act(async () => root.render(<Probe round={0} />));
      expect(shown()).toEqual({ login: "l1", exit: false, ref: "l1" });

      await act(async () => listeners.get("loginExit")?.({ id: "l1", code: 1 }));
      expect(shown().exit).toBe(true);

      await act(async () => root.render(<Probe round={1} />));
      expect(shown()).toEqual({ login: null, exit: false, ref: null });
    });
  });
});
