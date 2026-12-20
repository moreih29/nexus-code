import { describe, expect, test } from "bun:test";
import {
  type PasswordFile,
  PasswordVault,
} from "../../../../../src/main/features/browser/password-vault";
import {
  fillTab,
  type LoginPage,
  loginProfile,
  saveFromTab,
  tabLogins,
} from "../../../../../src/main/features/browser/passwords-ipc";
import {
  KeychainLockedError,
  keptInMemory,
} from "../../../../../src/main/features/remote/sealed-file";

const OPEN = { isOpen: () => true, unlock: async () => true };

function vault(gate = OPEN) {
  const file = keptInMemory<PasswordFile>();
  return { file, vault: new PasswordVault(file, gate) };
}

function page(url: string, partition: string, answer: unknown = true) {
  const scripts: string[] = [];
  const shown: LoginPage = {
    partition,
    url,
    run: async (script) => {
      scripts.push(script);
      return answer;
    },
  };
  return { page: shown, scripts };
}

describe("PasswordVault", () => {
  test("lists saved logins without their passwords", async () => {
    const { vault: v, file } = vault();
    await v.save("", { origin: "https://example.com", username: "hong", password: "secret" });
    const listed = await v.list();
    expect(listed).toEqual([
      { id: listed[0].id, profile: "", origin: "https://example.com", username: "hong" },
    ]);
    expect(file.value?.logins[0].password).toBe("secret");
  });

  test("updates the password of a login that is already saved", async () => {
    const { vault: v } = vault();
    await v.save("", { origin: "https://example.com", username: "hong", password: "one" });
    const [first] = await v.list();
    await v.save("", { origin: "https://example.com", username: "hong", password: "two" });
    expect(await v.list()).toHaveLength(1);
    expect((await v.secret(first.id))?.password).toBe("two");
  });

  test("keeps each profile's logins apart", async () => {
    const { vault: v } = vault();
    await v.save("", { origin: "https://example.com", username: "a", password: "1" });
    await v.save("test0001", { origin: "https://example.com", username: "b", password: "2" });
    expect((await v.forOrigin("", "https://example.com")).map((l) => l.username)).toEqual(["a"]);
    expect((await v.forOrigin("test0001", "https://example.com")).map((l) => l.username)).toEqual([
      "b",
    ]);
    await v.removeProfile("test0001");
    expect(await v.forOrigin("test0001", "https://example.com")).toEqual([]);
    expect(await v.list()).toHaveLength(1);
  });

  test("drops logins of profiles that no longer exist", async () => {
    const { vault: v } = vault();
    await v.save("", { origin: "https://example.com", username: "a", password: "1" });
    await v.save("gone0001", { origin: "https://example.com", username: "b", password: "2" });
    await v.save("kept0001", { origin: "https://example.com", username: "c", password: "3" });
    await v.keepProfiles(["kept0001"]);
    expect((await v.list()).map((l) => l.username)).toEqual(["a", "c"]);
  });

  test("refuses empty passwords and origins that are not web origins", async () => {
    const { vault: v } = vault();
    expect(await v.save("", { origin: "https://example.com", username: "a", password: "" })).toBe(
      false,
    );
    expect(
      await v.save("", { origin: "https://example.com/login", username: "a", password: "x" }),
    ).toBe(false);
    expect(await v.save("", { origin: "file://", username: "a", password: "x" })).toBe(false);
  });

  test("clears the file when the last login is removed", async () => {
    const { vault: v, file } = vault();
    await v.save("", { origin: "https://example.com", username: "a", password: "1" });
    const [only] = await v.list();
    expect(await v.remove(only.id)).toBe(true);
    expect(file.value).toBeNull();
  });

  test("fails when the keychain stays locked", async () => {
    const { vault: v } = vault({ isOpen: () => false, unlock: async () => false });
    await expect(v.list()).rejects.toBeInstanceOf(KeychainLockedError);
  });

  test("saves nothing without a place to keep it", async () => {
    const v = new PasswordVault(null, OPEN);
    expect(v.available).toBe(false);
    expect(await v.save("", { origin: "https://example.com", username: "a", password: "1" })).toBe(
      false,
    );
  });
});

describe("loginProfile", () => {
  test("names the profile a tab keeps its logins under", () => {
    expect(loginProfile("persist:browser")).toBe("");
    expect(loginProfile("persist:profile-test0001")).toBe("test0001");
    expect(loginProfile("private-browser")).toBeNull();
  });
});

describe("tab logins", () => {
  test("fills only a login saved for the page's own origin and profile", async () => {
    const { vault: v } = vault();
    await v.save("", { origin: "https://example.com", username: "hong", password: "secret" });
    const [login] = await v.list();

    const same = page("https://example.com/login", "persist:browser");
    expect(await fillTab(v, same.page, login.id)).toBe(true);
    expect(same.scripts[0]).toContain('"secret"');

    const other = page("https://evil.example.org/login", "persist:browser");
    expect(await fillTab(v, other.page, login.id)).toBe(false);
    expect(other.scripts).toEqual([]);

    const profile = page("https://example.com/login", "persist:profile-test0001");
    expect(await fillTab(v, profile.page, login.id)).toBe(false);

    const hidden = page("https://example.com/login", "private-browser");
    expect(await fillTab(v, hidden.page, login.id)).toBe(false);
    expect(await fillTab(v, null, login.id)).toBe(false);
  });

  test("saves what the page's form holds under the page's origin", async () => {
    const { vault: v } = vault();
    const typed = page("https://example.com/a?b", "persist:profile-test0001", {
      username: "hong",
      password: "secret",
    });
    expect(await saveFromTab(v, typed.page)).toBe(true);
    expect(await v.forOrigin("test0001", "https://example.com")).toHaveLength(1);

    const empty = page("https://example.com/", "persist:browser", null);
    expect(await saveFromTab(v, empty.page)).toBe(false);
    const hidden = page("https://example.com/", "private-browser", {
      username: "hong",
      password: "secret",
    });
    expect(await saveFromTab(v, hidden.page)).toBe(false);
  });

  test("reports the page's logins, and nothing while the keychain is locked", async () => {
    const { vault: v } = vault();
    await v.save("", { origin: "https://example.com", username: "hong", password: "secret" });
    const shown = page("https://example.com/", "persist:browser");
    const open = await tabLogins({ vault: v, unlocked: () => true }, shown.page);
    expect(open.form).toBe(true);
    expect(open.logins.map((login) => login.username)).toEqual(["hong"]);
    expect(await tabLogins({ vault: v, unlocked: () => false }, shown.page)).toEqual({
      form: true,
      locked: true,
      logins: [],
    });
    const hidden = page("https://example.com/", "private-browser");
    expect(await tabLogins({ vault: v, unlocked: () => true }, hidden.page)).toEqual({
      form: false,
      locked: false,
      logins: [],
    });
  });
});
