import { describe, expect, test } from "bun:test";
import { act } from "react";
import { useTabProfile } from "../../../../../src/renderer/components/agent-profiles/use-tab-profile";
import { defaultProfileId } from "../../../../../src/shared/agent-profiles/profiles";
import { withTestDom } from "../../../../helpers/test-dom";

function ProfileName({ id }: { id?: string }) {
  const profile = useTabProfile("codex", id);
  return <span>{profile.id}</span>;
}

describe("a chat tab's profile", () => {
  test("renders the default profile without updating forever", async () => {
    await withTestDom(async (host, root) => {
      await act(async () => root.render(<ProfileName id={defaultProfileId("codex")} />));
      expect(host.textContent).toBe(defaultProfileId("codex"));
      await act(async () => root.render(<ProfileName />));
      expect(host.textContent).toBe(defaultProfileId("codex"));
    });
  });
});
