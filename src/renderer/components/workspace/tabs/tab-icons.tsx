import {
  EyeOff,
  File,
  FileDiff,
  GitCommit,
  Globe,
  type LucideIcon,
  NotebookPen,
  SquareTerminal,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { basename } from "@/utils/path";
import { isPrivateBrowserPartition } from "../../../../shared/browser/partition";
import type { ClaudeStatus } from "../../../../shared/claude/status";
import { useBrowserRuntimeStore } from "../../../state/stores/browser-runtime";
import type { Tab } from "../../../state/stores/tabs";
import { useTerminalProgress } from "../../../state/stores/terminal-progress";
import { codexStatusLabel, estimatedLabel, StateGlyph } from "../../agent-list/session-status";
import { programStateLabel } from "../../agent-list/state-look";
import { ClaudeIcon, CodexIcon } from "../../chat/agent-icons";
import { FileIcon } from "../../files/file-tree/file-icon";
import { ProgressRing, progressLabel } from "../content/terminal-progress";

function BrowserFaviconIcon({
  faviconUrl,
  isPrivate,
}: {
  faviconUrl: string | null;
  isPrivate: boolean;
}) {
  const [errored, setErrored] = useState(false);

  if (isPrivate) {
    return (
      <EyeOff
        aria-hidden
        width={12}
        height={12}
        strokeWidth={1.5}
        className="shrink-0 text-muted-foreground"
      />
    );
  }

  if (!faviconUrl || errored) {
    return (
      <Globe
        aria-hidden
        width={12}
        height={12}
        strokeWidth={1.5}
        className="shrink-0 text-muted-foreground"
      />
    );
  }
  return (
    <img
      aria-hidden
      src={faviconUrl}
      width={12}
      height={12}
      onError={() => setErrored(true)}
      className="shrink-0 size-3 object-contain"
    />
  );
}

const TYPE_ICONS = {
  terminal: SquareTerminal,
  "editor.diff": FileDiff,
  "git.commit": GitCommit,
  untitled: File,
  claude: ClaudeIcon,
  codex: CodexIcon,
  note: NotebookPen,
} satisfies Partial<Record<Tab["type"], LucideIcon>>;

export function TabTypeIcon({ type }: { type: keyof typeof TYPE_ICONS }) {
  const Icon = TYPE_ICONS[type];
  return (
    <span data-tab-icon className="inline-flex" aria-hidden>
      <Icon width={12} height={12} strokeWidth={1.5} className="shrink-0 text-muted-foreground" />
    </span>
  );
}

export function TabFileIcon({ name }: { name: string }) {
  return (
    <span data-tab-icon className="inline-flex" aria-hidden>
      <FileIcon kind="file" name={name} size="sm" tone="muted" className="shrink-0" />
    </span>
  );
}

function TerminalTabIcon({ tabId }: { tabId: string }) {
  const { t } = useTranslation();
  const progress = useTerminalProgress(tabId);
  if (!progress) return <TabTypeIcon type="terminal" />;
  return (
    <span data-tab-icon className="inline-flex">
      <ProgressRing progress={progress} label={progressLabel(t, progress)} />
    </span>
  );
}

export function TabIcon({ tab }: { tab: Tab }) {
  const faviconUrl = useBrowserRuntimeStore((s) =>
    tab.type === "browser" ? (s.runtimes.get(tab.id)?.faviconUrl ?? null) : null,
  );
  if (tab.type === "browser") {
    return (
      <span data-tab-icon className="inline-flex" aria-hidden>
        <BrowserFaviconIcon
          key={faviconUrl ?? ""}
          faviconUrl={faviconUrl}
          isPrivate={isPrivateBrowserPartition(tab.props.partition)}
        />
      </span>
    );
  }
  if (tab.type === "editor") return <TabFileIcon name={basename(tab.props.filePath)} />;
  if (tab.type === "terminal") return <TerminalTabIcon tabId={tab.id} />;
  return <TabTypeIcon type={tab.type} />;
}

export function PinIcon() {
  return (
    // biome-ignore lint/a11y/noSvgWithoutTitle: decorative pin icon, hidden via aria-hidden
    <svg
      aria-hidden
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      <line x1="12" y1="17" x2="12" y2="22" />
      <path d="M5 17H19V16L17 10V5H18V3H6V5H7V10L5 16V17Z" />
    </svg>
  );
}

export function ClaudeGlyph({
  status,
  estimated = false,
  codex = false,
}: {
  status: ClaudeStatus;
  estimated?: boolean;
  codex?: boolean;
}) {
  if (status === "idle") return null;
  const label = estimated
    ? estimatedLabel(status)
    : codex
      ? codexStatusLabel(status)
      : programStateLabel("claude", status);
  return (
    <span role="img" aria-label={label} title={estimated ? label : undefined}>
      <StateGlyph state={status} />
    </span>
  );
}
