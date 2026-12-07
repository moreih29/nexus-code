import { describe, expect, test } from "bun:test";
import i18next from "i18next";

describe("discarding every change in a repository", () => {
  test("names the repository in the dialog's own language", () => {
    const ko = i18next.getFixedT("ko", "files");
    const repository = ko("git.discard.thisRepository");
    expect(repository).toBe("이 저장소");
    expect(ko("git.discard.description", { count: 2, description: repository })).toBe(
      "이 저장소의 모든 변경 사항을 되돌리시겠습니까? 이 작업은 취소할 수 없습니다.",
    );
  });
});
