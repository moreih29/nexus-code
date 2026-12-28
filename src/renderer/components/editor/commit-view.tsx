import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "../../utils/cn";
import { commitTime, type TimeValue } from "../../utils/time-format";
import { GitStatusBadge } from "../files/git/file-row/status-badge";
import { Button } from "../ui/button";

export interface CommitViewFile {
  path: string;
  oldPath?: string;
  status: string;
}

export interface CommitViewDetail<File extends CommitViewFile> {
  subject: string;
  body?: string;
  author: string;
  email?: string;
  at: TimeValue;
  parents: readonly string[];
  files: readonly File[];
  truncated?: boolean;
}

export interface CommitViewMessage {
  text: string;
  onClose?: () => void;
}

export function CommitView<File extends CommitViewFile>({
  sha,
  subject,
  badge,
  message,
  detail,
  renderFile,
}: {
  sha: string;
  subject?: string;
  badge?: ReactNode;
  message: CommitViewMessage | null;
  detail: CommitViewDetail<File> | null;
  renderFile: (file: File, index: number) => ReactNode;
}) {
  const { t } = useTranslation();
  const title = detail?.subject || subject || t("editor.commit_title", { sha: sha.slice(0, 7) });
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-background text-foreground">
      <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border bg-muted px-4">
        <div className="min-w-0">
          <h2 className="truncate text-app-body-emphasis text-foreground" title={title}>
            {title}
          </h2>
          <p className="truncate font-mono text-app-ui-sm text-muted-foreground">{sha}</p>
        </div>
        {badge}
      </div>
      <div className="min-h-0 flex-1 overflow-auto app-scrollbar p-4">
        {message ? (
          <div
            role="status"
            className="flex h-full min-h-0 flex-col items-center justify-center gap-3 px-6 text-center text-app-ui-sm text-muted-foreground"
          >
            <p>{message.text}</p>
            {message.onClose && (
              <Button type="button" variant="outline" size="sm" onClick={message.onClose}>
                {t("editor.close_tab")}
              </Button>
            )}
          </div>
        ) : (
          detail && <CommitDetails detail={detail} renderFile={renderFile} />
        )}
      </div>
    </div>
  );
}

export function CommitDetails<File extends CommitViewFile>({
  detail,
  renderFile,
}: {
  detail: CommitViewDetail<File>;
  renderFile: (file: File, index: number) => ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const epoch = typeof detail.at === "number" ? detail.at : Date.parse(detail.at);
  const iso = Number.isFinite(epoch) ? new Date(epoch).toISOString() : undefined;
  return (
    <div className="flex flex-col gap-4 text-app-ui-sm">
      <dl className="grid grid-cols-[72px_minmax(0,1fr)] gap-x-3 gap-y-1">
        <dt className="text-muted-foreground">{t("editor.author")}</dt>
        <dd className="min-w-0 truncate text-foreground">{detail.author}</dd>
        {detail.email && (
          <>
            <dt className="text-muted-foreground">{t("editor.email")}</dt>
            <dd className="min-w-0 truncate text-foreground">{detail.email}</dd>
          </>
        )}
        <dt className="text-muted-foreground">{t("editor.time")}</dt>
        <dd className="min-w-0 truncate text-foreground" title={iso}>
          <time dateTime={iso}>{commitTime(detail.at, i18n.language)}</time>
        </dd>
      </dl>
      {detail.body && (
        <pre className="whitespace-pre-wrap break-words rounded border border-border bg-muted p-2 font-sans text-app-ui-sm text-foreground">
          {detail.body}
        </pre>
      )}
      {detail.parents.length > 1 && (
        <div className="rounded border border-border bg-muted p-2 text-muted-foreground">
          {t("editor.merge_commit", { count: detail.parents.length })}
        </div>
      )}
      <div>
        <h4 className="mb-2 text-app-ui-sm text-muted-foreground">
          {t("editor.files_changed", { count: detail.files.length })}
        </h4>
        {detail.truncated && (
          <p role="status" className="mb-1 text-[var(--state-warning-fg)]">
            {t("peerWorkspace.gitTruncated")}
          </p>
        )}
        {detail.files.length === 0 && !detail.truncated && (
          <p className="text-muted-foreground">{t("editor.no_file_changes")}</p>
        )}
        <ul className="flex flex-col gap-1">
          {detail.files.map((file, index) => (
            <li
              key={`${file.status}:${file.oldPath ?? ""}:${file.path}`}
              className="min-w-0 overflow-hidden rounded border border-border"
            >
              {renderFile(file, index)}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

export function CommitFileButton({
  file,
  expanded,
  onClick,
}: {
  file: CommitViewFile;
  expanded?: boolean;
  onClick: () => void;
}) {
  const title = file.oldPath ? `${file.oldPath} → ${file.path}` : file.path;
  return (
    <button
      type="button"
      aria-expanded={expanded}
      title={title}
      onClick={onClick}
      className="flex w-full min-w-0 items-center gap-1.5 bg-muted px-2 py-1 text-left hover:bg-[var(--state-hover-bg)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
    >
      {expanded !== undefined && (
        <ChevronRight
          aria-hidden="true"
          className={cn("size-3.5 shrink-0", expanded && "rotate-90")}
        />
      )}
      <GitStatusBadge code={file.status} />
      <span className="min-w-0 flex-1 truncate text-foreground">{title}</span>
    </button>
  );
}
