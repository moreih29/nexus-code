import { describe, expect, test } from "bun:test";
import {
  certificateLabel,
  hostOf,
} from "../../../../../src/main/features/browser/client-certificates";

describe("certificateLabel", () => {
  test("names the subject and who issued it", () => {
    expect(certificateLabel({ subjectName: "홍길동", issuerName: "Example CA" })).toBe(
      "홍길동 (Example CA)",
    );
  });

  test("names a self-issued certificate once", () => {
    expect(certificateLabel({ subjectName: "홍길동", issuerName: "홍길동" })).toBe("홍길동");
    expect(certificateLabel({ subjectName: "홍길동", issuerName: "" })).toBe("홍길동");
  });
});

describe("hostOf", () => {
  test("keeps the host and port", () => {
    expect(hostOf("https://example.com:8443/a?b")).toBe("example.com:8443");
    expect(hostOf("not a url")).toBe("not a url");
  });
});
