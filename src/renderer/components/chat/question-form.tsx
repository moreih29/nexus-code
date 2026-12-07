import { ArrowRight, Check, MessageCircleQuestion, Pencil, Send } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "../../utils/cn";
import { isImeComposing } from "../../utils/ime";
import { Button } from "../ui/button";
import { Keycap } from "../ui/keycap";
import {
  type FormProps,
  giveKeys,
  passToComposer,
  reasonKeys,
  useTakeKeyboard,
} from "./permission-keys";

export interface Question {
  id?: string;
  question: string;
  header?: string;
  multiSelect?: boolean;
  options: { label: string; description?: string }[];
}

export function questionKey(question: Question): string {
  return question.id ?? question.question;
}

export function readQuestions(input: Record<string, unknown>): Question[] {
  if (!Array.isArray(input.questions)) return [];
  return (input.questions as Record<string, unknown>[])
    .filter((q) => typeof q?.question === "string")
    .map((q) => ({
      ...(typeof q.id === "string" ? { id: q.id } : {}),
      question: q.question as string,
      header: typeof q.header === "string" ? q.header : undefined,
      multiSelect: q.multiSelect === true,
      options: Array.isArray(q.options)
        ? (q.options as Record<string, unknown>[])
            .filter((o) => typeof o?.label === "string")
            .map((o) => ({
              label: o.label as string,
              description: typeof o.description === "string" ? o.description : undefined,
            }))
        : [],
    }));
}

export const ONWARD_MS = 200;

export function nextUnanswered(unanswered: readonly boolean[], shown: number): number {
  const after = unanswered.findIndex((open, i) => open && i > shown);
  return after >= 0 ? after : unanswered.findIndex((open, i) => open && i !== shown);
}

export function QuestionForm({ request, onAnswer }: FormProps) {
  const { t } = useTranslation();
  const root = useRef<HTMLFormElement>(null);
  const otherRef = useRef<HTMLInputElement>(null);
  const questions = readQuestions(request.input);
  const [current, setCurrent] = useState(0);
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [other, setOther] = useState<Record<string, string>>({});
  const onwardTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useTakeKeyboard(root, request.requestId);
  useEffect(
    () => () => {
      if (onwardTimer.current) clearTimeout(onwardTimer.current);
    },
    [],
  );

  const answerOf = (q: Question): string => {
    const labels = [...(picked[questionKey(q)] ?? [])];
    const typed = other[questionKey(q)]?.trim();
    if (typed) labels.push(typed);
    return labels.join(", ");
  };
  const answered = questions.filter((q) => answerOf(q) !== "").length;
  const complete = answered === questions.length;
  const shown = Math.min(current, questions.length - 1);
  const q = questions[shown];

  const unanswered = questions.map((each) => answerOf(each) === "");
  const next = nextUnanswered(unanswered, shown);

  const show = (i: number) => {
    if (onwardTimer.current) clearTimeout(onwardTimer.current);
    onwardTimer.current = null;
    setCurrent(i);
    giveKeys(root.current);
  };
  const submit = () => {
    if (!complete) return;
    const answers = Object.fromEntries(
      questions.map((each) => [questionKey(each), answerOf(each)]),
    );
    onAnswer(request, { kind: "allow", updatedInput: { ...request.input, answers } });
  };
  const onward = () => {
    if (complete) {
      submit();
      return;
    }
    if (next >= 0) show(next);
  };
  const pick = (question: Question, label: string) => {
    toggle(question, label);
    if (question.multiSelect || next < 0) return;
    if (onwardTimer.current) clearTimeout(onwardTimer.current);
    onwardTimer.current = setTimeout(() => show(next), ONWARD_MS);
  };
  const toggle = (question: Question, label: string) => {
    setPicked((prev) => {
      const now = prev[questionKey(question)] ?? [];
      if (question.multiSelect) {
        return {
          ...prev,
          [questionKey(question)]: now.includes(label)
            ? now.filter((l) => l !== label)
            : [...now, label],
        };
      }
      return { ...prev, [questionKey(question)]: [label] };
    });
    if (!question.multiSelect) setOther((prev) => ({ ...prev, [questionKey(question)]: "" }));
  };

  if (!q) return null;
  return (
    <form
      ref={root}
      tabIndex={-1}
      className="flex flex-col gap-2.5 outline-none"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      onKeyDown={(event) => {
        const target = event.target as HTMLElement;
        if (target !== event.currentTarget && !target.dataset.option) return;
        if (isImeComposing(event) || event.metaKey || event.ctrlKey || event.altKey) return;
        const number = /^[1-9]$/.test(event.key) ? Number(event.key) : 0;
        if (number > 0 && number <= q.options.length) {
          event.preventDefault();
          pick(q, q.options[number - 1].label);
        } else if (number === q.options.length + 1) {
          event.preventDefault();
          otherRef.current?.focus();
        } else if (event.key === "Enter") {
          event.preventDefault();
          onward();
        } else if (event.key === "ArrowRight" && shown < questions.length - 1) {
          event.preventDefault();
          show(shown + 1);
        } else if (event.key === "ArrowLeft" && shown > 0) {
          event.preventDefault();
          show(shown - 1);
        } else if (target === event.currentTarget) {
          passToComposer(event, event.currentTarget);
        }
      }}
    >
      {questions.length > 1 ? (
        <div className="flex flex-wrap gap-1.5" role="tablist">
          {questions.map((each, i) => {
            const done = answerOf(each) !== "";
            const here = i === shown;
            return (
              <button
                type="button"
                role="tab"
                key={questionKey(each)}
                aria-selected={here}
                onClick={() => show(i)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-(--radius-control) px-1.5 py-0.5 text-app-micro",
                  here
                    ? "bg-[var(--state-active-bg)] text-foreground ring-1 ring-ring"
                    : done
                      ? "text-[var(--state-success-fg)] hover:bg-[var(--state-hover-bg)]"
                      : "text-muted-foreground hover:bg-[var(--state-hover-bg)]",
                )}
              >
                {done && !here && <Check aria-hidden className="size-3" />}
                {each.header ?? t("chat.question.numbered", { n: i + 1 })}
              </button>
            );
          })}
        </div>
      ) : (
        q.header && (
          <span className="self-start rounded-(--radius-control) bg-muted px-1.5 py-0.5 text-app-micro text-muted-foreground">
            {q.header}
          </span>
        )
      )}
      <QuestionText key={questionKey(q)} text={q.question} />
      <div className="flex flex-col gap-1.5">
        {q.options.map((option, i) => {
          const on = picked[questionKey(q)]?.includes(option.label) ?? false;
          return (
            <button
              type="button"
              key={option.label}
              data-option="true"
              onClick={() => {
                pick(q, option.label);
                giveKeys(root.current);
              }}
              aria-pressed={on}
              className={cn(
                "flex items-center gap-2.5 rounded-(--radius-control) border px-2.5 py-1.5 text-left",
                on
                  ? "border-ring bg-[var(--state-active-bg)]"
                  : "border-border hover:bg-[var(--state-hover-bg)]",
              )}
            >
              <Pick multi={q.multiSelect === true} on={on} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium text-foreground">{option.label}</span>
                {option.description && (
                  <span className="text-app-micro text-muted-foreground">{option.description}</span>
                )}
              </span>
              <Keycap className={on ? "text-foreground" : "text-muted-foreground"}>{i + 1}</Keycap>
            </button>
          );
        })}
        <label className="flex items-center gap-2.5 rounded-(--radius-control) border border-dashed border-border px-2.5 py-1.5 focus-within:border-solid focus-within:border-ring">
          <Pencil aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            ref={otherRef}
            value={other[questionKey(q)] ?? ""}
            onChange={(event) => {
              const value = event.target.value;
              setOther((prev) => ({ ...prev, [questionKey(q)]: value }));
              if (value && !q.multiSelect) setPicked((prev) => ({ ...prev, [questionKey(q)]: [] }));
            }}
            onKeyDown={(event) => reasonKeys(event, onward, () => giveKeys(root.current))}
            aria-label={t("chat.question.other")}
            title={t("chat.question.other")}
            className="min-w-0 flex-1 bg-transparent text-app-ui-sm text-foreground outline-none"
          />
          <Keycap className="text-muted-foreground">{q.options.length + 1}</Keycap>
        </label>
      </div>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() =>
            onAnswer(request, { kind: "deny", message: "The user skipped the questions." })
          }
        >
          {t("chat.question.skip")}
        </Button>
        <span className="flex-1" />
        {next >= 0 ? (
          <Button
            type="button"
            size="sm"
            disabled={unanswered[shown]}
            onClick={onward}
            className="pr-1.5"
          >
            {t("chat.question.next")}
            <ArrowRight aria-hidden className="size-3.5" />
            <Keycap>↵</Keycap>
          </Button>
        ) : (
          <Button
            type="submit"
            size="sm"
            disabled={!complete}
            className="pr-1.5"
            title={t("chat.question.submit")}
            aria-label={t("chat.question.submit")}
          >
            <Send aria-hidden className="size-3.5" />
            {questions.length > 1 && (
              <span className="tabular-nums">
                {answered}/{questions.length}
              </span>
            )}
            <Keycap>↵</Keycap>
          </Button>
        )}
      </div>
    </form>
  );
}

function Pick({ multi, on }: { multi: boolean; on: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-3.5 shrink-0 items-center justify-center border",
        multi ? "rounded-[3px]" : "rounded-full",
        on
          ? multi
            ? "border-primary bg-primary text-primary-foreground"
            : "border-primary text-primary"
          : "border-muted-foreground",
      )}
    >
      {on &&
        (multi ? (
          <Check className="size-3" />
        ) : (
          <span className="size-1.5 rounded-full bg-current" />
        ))}
    </span>
  );
}

const QUESTION_FOLD_PX = 150;

function QuestionText({ text }: { text: string }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && text) setLong(el.scrollHeight > QUESTION_FOLD_PX);
  }, [text]);
  return (
    <div className="flex items-start gap-2">
      <MessageCircleQuestion
        aria-hidden
        className="mt-0.5 size-4 shrink-0 text-[var(--state-warning-fg)]"
      />
      <div className="min-w-0 flex-1">
        <div
          ref={ref}
          className={cn(
            "whitespace-pre-wrap break-words font-medium text-foreground",
            long &&
              !open &&
              "overflow-hidden [mask-image:linear-gradient(to_bottom,black_70%,transparent)]",
          )}
          style={long && !open ? { maxHeight: QUESTION_FOLD_PX } : undefined}
        >
          {text}
        </div>
        {long && (
          <button
            type="button"
            onClick={() => setOpen(!open)}
            className="mt-1 text-app-micro text-muted-foreground hover:text-foreground"
          >
            {open ? t("chat.question.collapse") : t("chat.question.expand")}
          </button>
        )}
      </div>
    </div>
  );
}
