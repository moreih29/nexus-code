import { describe, expect, test } from "bun:test";
import {
  isLocalNetworkHost,
  mayLackLocalNetworkAccess,
} from "../../../../src/shared/system/privacy";

describe("isLocalNetworkHost", () => {
  test.each([
    "192.168.0.1",
    "10.1.2.3",
    "172.16.0.1",
    "172.31.255.1",
    "169.254.1.1",
    "nas.local",
    "router",
    "[fe80::1]",
    "[fd12::1]",
  ])("%s is on the local network", (host) => {
    expect(isLocalNetworkHost(host)).toBe(true);
  });

  test.each([
    "8.8.8.8",
    "172.32.0.1",
    "192.169.0.1",
    "example.com",
    "localhost",
    "",
    "[2001:db8::1]",
  ])("%s is not", (host) => {
    expect(isLocalNetworkHost(host)).toBe(false);
  });
});

describe("mayLackLocalNetworkAccess", () => {
  const unreachable = { url: "http://192.168.0.1/", description: "ERR_ADDRESS_UNREACHABLE" };

  test("an unreachable router on macOS points at the permission", () => {
    expect(mayLackLocalNetworkAccess("darwin", unreachable)).toBe(true);
  });

  test("a .local name that does not resolve points at it too", () => {
    const failure = { url: "http://nas.local/", description: "ERR_NAME_NOT_RESOLVED" };
    expect(mayLackLocalNetworkAccess("darwin", failure)).toBe(true);
  });

  test("other systems, public hosts and other failures do not", () => {
    expect(mayLackLocalNetworkAccess("win32", unreachable)).toBe(false);
    expect(
      mayLackLocalNetworkAccess("darwin", { ...unreachable, url: "https://example.com/" }),
    ).toBe(false);
    expect(
      mayLackLocalNetworkAccess("darwin", {
        ...unreachable,
        description: "ERR_CONNECTION_REFUSED",
      }),
    ).toBe(false);
  });
});
