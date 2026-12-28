import type { ClaudeStatus, StatusEntry } from "../../../shared/claude/status";
import { cutText } from "../../../shared/util/cut-text";
import type { EstimatedGlyph } from "../../services/agent-sessions/model";
import { plainPreview } from "../../services/agent-sessions/preview";
import { shownFailure } from "../../services/chat/failure-text";
import { STATUS_PRIORITY } from "../../state/stores/claude-status";

export interface CardGlyph {
  status: ClaudeStatus;
  estimated: boolean;
  codex?: true;
}

export function cardGlyph(
  claude: ClaudeStatus | null,
  estimated: EstimatedGlyph | null,
  codex: ClaudeStatus | null = null,
): CardGlyph | null {
  const told =
    codex !== null && (claude === null || STATUS_PRIORITY[codex] > STATUS_PRIORITY[claude])
      ? { status: codex, estimated: false, codex: true as const }
      : claude === null
        ? null
        : { status: claude, estimated: false };
  if (
    estimated === null ||
    (told !== null && STATUS_PRIORITY[told.status] >= STATUS_PRIORITY[estimated])
  ) {
    return told;
  }
  return { status: estimated, estimated: true };
}

export function cardPreview(
  entries: readonly Pick<StatusEntry, "status" | "message" | "since">[],
  glyph: CardGlyph | null,
): string | null {
  if (glyph?.estimated) return null;
  const told = glyph && glyph.status !== "running" ? glyph.status : undefined;
  const [latest] = entries
    .filter(({ status, message }) => message && (told === undefined || status === told))
    .sort((a, b) => b.since - a.since);
  if (!latest?.message) return null;
  const line = plainPreview(
    latest.status === "error" ? shownFailure(latest.message) : latest.message,
  );
  return line.length > 50 ? `${cutText(line, 50)}…` : line;
}
