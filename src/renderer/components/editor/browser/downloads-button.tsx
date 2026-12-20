import { Download, FolderOpen, X } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { IconButton } from "@/components/ui/icon-button";
import { Popover } from "@/components/ui/popover";
import { ipcCallResult } from "@/ipc/client";
import { useBrowserDownloads } from "@/state/stores/browser-downloads";
import { cn } from "@/utils/cn";
import { type BrowserDownload, downloadPercent } from "../../../../shared/browser/downloads";

const STATE_LABEL: Partial<Record<BrowserDownload["state"], string>> = {
  paused: "browser.download_paused",
  cancelled: "browser.download_cancelled",
  interrupted: "browser.download_failed",
};

function DownloadRow({ download }: { download: BrowserDownload }) {
  const { t } = useTranslation();
  const running = download.state === "progressing" || download.state === "paused";
  const percent = downloadPercent(download);
  const stateLabel = STATE_LABEL[download.state];
  return (
    <li className="flex items-center gap-1 rounded-(--radius-control) px-2 py-1">
      <button
        type="button"
        disabled={download.state !== "completed"}
        onClick={() => void ipcCallResult("browserDownloads", "open", { id: download.id })}
        className="flex min-w-0 flex-1 flex-col text-left enabled:hover:underline"
      >
        <span
          className={cn(
            "truncate text-foreground",
            (download.state === "cancelled" || download.state === "interrupted") &&
              "text-muted-foreground line-through",
          )}
        >
          {download.file}
        </span>
        {running && (
          <span className="mt-1 flex items-center gap-2">
            <span className="h-1 flex-1 overflow-hidden rounded-full bg-[var(--state-hover-bg)]">
              <span
                className={cn(
                  "block h-full bg-[var(--accent)]",
                  percent === null && "animate-pulse",
                )}
                style={{ width: `${percent ?? 100}%` }}
              />
            </span>
            {percent !== null && (
              <span className="text-app-label tabular-nums text-muted-foreground">{percent}%</span>
            )}
          </span>
        )}
        {stateLabel && (
          <span className="text-app-label text-muted-foreground">{t(stateLabel)}</span>
        )}
      </button>
      {running ? (
        <IconButton
          label={t("browser.download_cancel")}
          onClick={() => void ipcCallResult("browserDownloads", "cancel", { id: download.id })}
        >
          <X className="size-4" aria-hidden="true" />
        </IconButton>
      ) : (
        download.state === "completed" && (
          <IconButton
            label={t("browser.download_show")}
            onClick={() => void ipcCallResult("browserDownloads", "show", { id: download.id })}
          >
            <FolderOpen className="size-4" aria-hidden="true" />
          </IconButton>
        )
      )}
    </li>
  );
}

export function DownloadsButton({ partition }: { partition: string }) {
  const { t } = useTranslation();
  const every = useBrowserDownloads();
  const downloads = useMemo(
    () => every.filter((download) => download.partition === partition),
    [every, partition],
  );
  const [open, setOpen] = useState(false);
  if (downloads.length === 0) return null;
  const running = downloads.some((download) => download.state === "progressing");
  const finished = downloads.some(
    (download) => download.state !== "progressing" && download.state !== "paused",
  );
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      label={t("browser.downloads")}
      side="bottom"
      align="end"
      testId="browser-downloads"
      className="w-80"
      trigger={
        <IconButton
          label={t("browser.downloads")}
          size="md"
          data-testid="browser-downloads-button"
          className={cn(
            "[&_svg]:size-4 [&_svg]:pointer-events-none",
            running && "text-[var(--accent)]",
          )}
        >
          <Download aria-hidden="true" />
        </IconButton>
      }
    >
      <ul>
        {downloads.map((download) => (
          <DownloadRow key={download.id} download={download} />
        ))}
      </ul>
      {finished && (
        <button
          type="button"
          onClick={() => void ipcCallResult("browserDownloads", "clear", { partition })}
          className="mt-1 w-full rounded-(--radius-control) px-2 py-1 text-left text-muted-foreground hover:bg-[var(--state-hover-bg)] hover:text-foreground"
        >
          {t("browser.downloads_clear")}
        </button>
      )}
    </Popover>
  );
}
