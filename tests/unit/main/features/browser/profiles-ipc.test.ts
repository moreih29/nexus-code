import { describe, expect, test } from "bun:test";
import { clearProfileData } from "../../../../../src/main/features/browser/profiles-ipc";
import { ipcContract } from "../../../../../src/shared/ipc/contract";

describe("browser profile data", () => {
  test("clearing a profile empties its own partition only", async () => {
    const cleared: string[] = [];
    await clearProfileData(
      (partition) => ({
        clearStorageData: async () => void cleared.push(`${partition} storage`),
        clearCache: async () => void cleared.push(`${partition} cache`),
        clearAuthCache: async () => void cleared.push(`${partition} auth`),
      }),
      "abcd1234",
    );
    expect(cleared.sort()).toEqual([
      "persist:profile-abcd1234 auth",
      "persist:profile-abcd1234 cache",
      "persist:profile-abcd1234 storage",
    ]);
  });

  test("only a profile id is accepted", () => {
    const { args } = ipcContract.browserProfiles.call.clear;
    expect(args.safeParse({ id: "abcd1234" }).success).toBe(true);
    expect(args.safeParse({ id: "../browser" }).success).toBe(false);
    expect(args.safeParse({ id: "browser" }).success).toBe(false);
  });
});
