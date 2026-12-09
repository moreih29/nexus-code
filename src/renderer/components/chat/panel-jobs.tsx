import { FileText, MessageSquare } from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { ChatPanel } from "../../../../packages/remote-protocol/src/view";
import { formatBytes } from "../../../shared/util/format-bytes";
import { useChangedState } from "../../hooks/use-changed-state";
import { type JobOutput, readJobOutput } from "../../services/chat/job-output";
import type { ToolCall } from "../../services/chat/model";
import { exitCodeOf, jobCommand } from "../../services/chat/panel";
import { cn } from "../../utils/cn";
import { Highlighted } from "./code-highlight";

const OUTPUT_POLL_MS = 1000;
const OUTPUT_TRIES = 5;

export function useJobOutput(
  workspaceId: string,
  rootPath: string,
  path: string | undefined,
  live: boolean,
): JobOutput | null | undefined {
  const [output, setOutput] = useChangedState<JobOutput | null | undefined>(undefined, sameOutput);
  useEffect(() => {
    if (!path) {
      setOutput(null);
      return;
    }
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tries = 0;
    const read = async () => {
      const got = await readJobOutput(workspaceId, rootPath, path);
      if (gone) return;
      tries = got ? 0 : tries + 1;
      if (got || tries >= OUTPUT_TRIES) setOutput(got);
      if (live || (!got && tries < OUTPUT_TRIES)) timer = setTimeout(read, OUTPUT_POLL_MS);
    };
    void read();
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [workspaceId, rootPath, path, live, setOutput]);
  return output;
}

function sameOutput(a: JobOutput | null | undefined, b: JobOutput | null | undefined): boolean {
  if (!a || !b) return a === b;
  return (
    a.sizeBytes === b.sizeBytes &&
    a.cut === b.cut &&
    a.lines.length === b.lines.length &&
    a.lines.every((line, i) => line === b.lines[i])
  );
}

export function JobOutputView({ output }: { output: JobOutput | null | undefined }) {
  const { t } = useTranslation();
  const outRef = useRef<HTMLPreElement>(null);
  const atEnd = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: to its end each time the output changes
  useLayoutEffect(() => {
    const el = outRef.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [output]);
  return output && output.lines.length > 0 ? (
    <pre
      ref={outRef}
      onScroll={(event) => {
        const el = event.currentTarget;
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
      }}
      className="app-scrollbar m-0 max-h-48 overflow-auto px-2 py-1.5 font-mono leading-4 whitespace-pre"
      data-testid="chat-job-output"
    >
      {output.cut && (
        <span className="text-muted-foreground select-none">
          {t("chat.panel.jobs.earlier")}
          {"\n"}
        </span>
      )}
      {output.lines.join("\n")}
    </pre>
  ) : (
    <div className="px-2 py-1.5 text-muted-foreground">
      {output === undefined
        ? t("chat.panel.jobs.reading")
        : output === null
          ? t("chat.panel.jobs.unreadable")
          : t("chat.panel.jobs.no_output")}
    </div>
  );
}

export function JobButton({
  onClick,
  title,
  children,
}: {
  onClick: () => void;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className="flex items-center gap-1 whitespace-nowrap rounded-(--radius-control) border border-border px-1.5 py-0.5 text-muted-foreground hover:bg-[var(--state-hover-bg)] hover:text-foreground"
    >
      {children}
    </button>
  );
}

export function JobDetail({
  job,
  tools,
  workspaceId,
  rootPath,
  onShowCall,
  onOpenFile,
}: {
  job: ChatPanel["tasks"][number];
  tools: Record<string, ToolCall>;
  workspaceId: string;
  rootPath: string;
  onShowCall?: ((toolUseId: string) => void) | undefined;
  onOpenFile?: ((path: string) => void) | undefined;
}) {
  const { t } = useTranslation();
  const running = job.status === "running";
  const command = jobCommand(job, tools);
  const outputFile = job.outputFile;
  const output = useJobOutput(workspaceId, rootPath, outputFile, running);
  const said = running ? job.activity || job.summary : job.summary || job.activity;
  const exitCode = exitCodeOf(job.summary);
  const toolUseId = job.toolUseId;
  const below = outputFile !== undefined || Boolean(said);
  return (
    <div
      className="mt-0.5 mb-1 ml-4 flex flex-col gap-1.5 border-l border-border pl-2 text-app-micro"
      data-testid="remote-job-detail"
    >
      {(command || below) && (
        <div className="overflow-hidden rounded-(--radius-control) border border-border">
          {command && (
            <div
              className={cn(
                "code-hl line-clamp-3 bg-[var(--state-hover-bg)] px-2 py-1 font-mono whitespace-pre-wrap break-all",
                below && "border-b border-border",
              )}
              title={command}
            >
              <span className="text-[var(--state-success-fg)] select-none">$ </span>
              <Highlighted code={command} language="bash" />
            </div>
          )}
          {outputFile !== undefined ? (
            <JobOutputView output={output} />
          ) : (
            said && (
              <div className="line-clamp-6 px-2 py-1.5 whitespace-pre-wrap break-words">{said}</div>
            )
          )}
        </div>
      )}
      <div className="flex min-h-4 items-center gap-1.5 text-muted-foreground">
        {running ? (
          <span className="flex shrink-0 items-center gap-1 whitespace-nowrap text-[var(--state-success-fg)]">
            <span className="inline-block size-1.5 animate-pulse rounded-full bg-current" />
            {t("chat.panel.jobs.live")}
          </span>
        ) : exitCode !== undefined ? (
          <span
            className={cn("whitespace-nowrap", exitCode !== 0 && "text-[var(--state-error-fg)]")}
          >
            {t("chat.panel.jobs.exit_code", { code: exitCode })}
          </span>
        ) : outputFile !== undefined && job.summary ? (
          <span className="min-w-0 truncate" title={job.summary}>
            {job.summary}
          </span>
        ) : (
          <span className="min-w-0 truncate font-mono">{job.type}</span>
        )}
        {output && output.sizeBytes > 0 && (
          <span className="ml-auto shrink-0 tabular-nums">{formatBytes(output.sizeBytes)}</span>
        )}
      </div>
      {((toolUseId && onShowCall) || (outputFile && onOpenFile)) && (
        <div className="flex flex-wrap gap-1">
          {toolUseId && onShowCall && (
            <JobButton onClick={() => onShowCall(toolUseId)}>
              <MessageSquare className="size-3" />
              {t("chat.panel.jobs.show_call")}
            </JobButton>
          )}
          {outputFile && onOpenFile && (
            <JobButton onClick={() => onOpenFile(outputFile)} title={outputFile}>
              <FileText className="size-3" />
              {t("chat.panel.jobs.output_file")}
            </JobButton>
          )}
        </div>
      )}
    </div>
  );
}
