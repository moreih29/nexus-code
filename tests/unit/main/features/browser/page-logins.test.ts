import { describe, expect, mock, test } from "bun:test";
import { PageLogins } from "../../../../../src/main/features/browser/page-logins";

const INFO = { host: "example.com", port: 443, realm: "Staff", isProxy: false };

function logins() {
  let next = 0;
  return new PageLogins(() => `id-${++next}`);
}

describe("PageLogins", () => {
  test("describes the request for the tab", () => {
    expect(logins().ask("tab", INFO, () => {})).toEqual({
      id: "id-1",
      host: "example.com",
      realm: "Staff",
      proxy: false,
    });
  });

  test("names a port that is not the usual one", () => {
    const request = logins().ask("tab", { ...INFO, port: 8443, isProxy: true }, () => {});
    expect(request).toMatchObject({ host: "example.com:8443", proxy: true });
  });

  test("answers with the given name and password once", () => {
    const pages = logins();
    const answer = mock((_username?: string, _password?: string) => {});
    const { id } = pages.ask("tab", INFO, answer);
    expect(pages.answer("tab", id, { username: "hong", password: "secret" })).toBe(true);
    expect(answer).toHaveBeenCalledWith("hong", "secret");
    expect(pages.answer("tab", id, { username: "hong", password: "secret" })).toBe(false);
    expect(answer).toHaveBeenCalledTimes(1);
  });

  test("cancels without a name", () => {
    const pages = logins();
    const answer = mock((_username?: string, _password?: string) => {});
    const { id } = pages.ask("tab", INFO, answer);
    pages.answer("tab", id, null);
    expect(answer).toHaveBeenCalledWith();
  });

  test("ignores an answer for another request or tab", () => {
    const pages = logins();
    const answer = mock((_username?: string, _password?: string) => {});
    const { id } = pages.ask("tab", INFO, answer);
    expect(pages.answer("tab", "other", null)).toBe(false);
    expect(pages.answer("other", id, null)).toBe(false);
    expect(answer).not.toHaveBeenCalled();
  });

  test("a new request in the tab cancels the one before", () => {
    const pages = logins();
    const first = mock((_username?: string, _password?: string) => {});
    const second = mock((_username?: string, _password?: string) => {});
    const old = pages.ask("tab", INFO, first);
    pages.ask("tab", INFO, second);
    expect(first).toHaveBeenCalledWith();
    expect(pages.answer("tab", old.id, { username: "a", password: "b" })).toBe(false);
    expect(second).not.toHaveBeenCalled();
  });

  test("a forgotten request is never answered", () => {
    const pages = logins();
    const answer = mock((_username?: string, _password?: string) => {});
    const { id } = pages.ask("tab", INFO, answer);
    pages.forget("tab");
    expect(pages.answer("tab", id, null)).toBe(false);
    expect(answer).not.toHaveBeenCalled();
  });
});
