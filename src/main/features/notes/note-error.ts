export class NoteError extends Error {
  constructor(
    readonly code: "not-found" | "bad-request" | "conflict",
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

export function noteGone(id: string): (error: unknown) => never {
  return (error) => {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code !== undefined && code !== "ENOENT" && code !== "ENOTDIR") throw error;
    throw new NoteError("not-found", `no note ${id}`);
  };
}
