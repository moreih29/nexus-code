import { describe, expect, test } from "bun:test";
import {
  BROWSER_PARTITION,
  PRIVATE_BROWSER_PARTITION,
  sharedBrowserPartition,
} from "../../../src/shared/browser/partition";
import {
  BROWSER_PROFILE_NAME_MAX,
  BrowserProfileSchema,
  newProfileId,
  profileIdOf,
  profileName,
  profilePartition,
} from "../../../src/shared/browser/profiles";
import { AppStateSchema } from "../../../src/shared/types/app-state";

describe("browser profiles", () => {
  test("a profile has its own stored partition", () => {
    const partition = profilePartition("abcd1234");
    expect(partition).toBe("persist:profile-abcd1234");
    expect(profileIdOf(partition)).toBe("abcd1234");
    expect(sharedBrowserPartition(partition)).toBe(partition);
  });

  test("other stored partitions still share the default profile", () => {
    expect(profileIdOf(BROWSER_PARTITION)).toBeNull();
    expect(profileIdOf("persist:profile-../x")).toBeNull();
    expect(profileIdOf("persist:profile-ABCD1234")).toBeNull();
    expect(sharedBrowserPartition("persist:browser-workspace")).toBe(BROWSER_PARTITION);
    expect(sharedBrowserPartition("persist:profile-short")).toBe(BROWSER_PARTITION);
    expect(sharedBrowserPartition(PRIVATE_BROWSER_PARTITION)).toBe(PRIVATE_BROWSER_PARTITION);
  });

  test("a new id is eight characters and not one already taken", () => {
    const rolls = [0, 0, 0, 0, 0, 0, 0, 0, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5];
    const id = newProfileId(["00000000"], () => rolls.shift() ?? 0.9);
    expect(id).toBe("iiiiiiii");
    expect(BrowserProfileSchema.safeParse({ id, name: "Work" }).success).toBe(true);
    expect(BrowserProfileSchema.safeParse({ id: "../etc", name: "Work" }).success).toBe(false);
  });

  test("a name is trimmed and cut to the limit", () => {
    expect(profileName("  Work  ")).toBe("Work");
    expect(profileName("x".repeat(100))).toHaveLength(BROWSER_PROFILE_NAME_MAX);
    expect(profileName("   ")).toBe("");
  });

  test("stored profiles that are not valid are dropped, not the whole state", () => {
    const kept = AppStateSchema.parse({ browserProfiles: [{ id: "abcd1234", name: "Work" }] });
    expect(kept.browserProfiles).toEqual([{ id: "abcd1234", name: "Work" }]);
    expect(
      AppStateSchema.parse({ browserProfiles: [{ id: "bad", name: "" }] }).browserProfiles,
    ).toBe(undefined);
  });
});
