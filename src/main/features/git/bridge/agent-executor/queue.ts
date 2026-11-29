import { createAbortError, throwIfAborted } from "../../../../../shared/abort";
import { gitMissingError, unknownGitError } from "../../domain/error";

export { createAbortError, throwIfAborted };

export function normalizeAgentGitError(
  error: unknown,
  bin: string,
  args: readonly string[],
): unknown {
  if (error instanceof Error && /git executable not found/i.test(error.message)) {
    return gitMissingError(bin, args, error);
  }
  if (error instanceof Error) {
    return unknownGitError(error.message, args, error);
  }
  return error;
}
