import { cloneElement, type ReactElement, type ReactNode, useId } from "react";
import { cn } from "@/utils/cn";

export const inputClass =
  "min-w-0 w-full rounded-(--radius-control) border border-border bg-background px-2.5 py-1.5 text-app-body text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring";

export const hintClass = "text-app-ui-sm text-muted-foreground";
export const successClass = "text-app-ui-sm text-[var(--state-success-fg)]";
export const errorClass = "text-app-ui-sm text-[var(--state-error-fg)]";

export function Label({
  label,
  hint,
  children,
}: {
  label: ReactNode;
  hint?: string;
  children: ReactElement<{ id?: string; "aria-describedby"?: string }>;
}) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label className={hintClass} htmlFor={id}>
        {label}
      </label>
      {cloneElement(children, { id, "aria-describedby": hintId })}
      {hint && (
        <span id={hintId} className={hintClass}>
          {hint}
        </span>
      )}
    </div>
  );
}

export function SettingName({ children }: { children: ReactNode }) {
  return (
    <code className="ml-1 rounded bg-muted px-1 text-app-micro text-muted-foreground">
      {children}
    </code>
  );
}

export function NumberField({
  id,
  "aria-describedby": hint,
  label,
  value,
  onChange,
  placeholder,
  min = 1,
}: {
  id?: string;
  "aria-describedby"?: string;
  label: string;
  value: number | undefined;
  onChange: (value: number | undefined) => void;
  placeholder?: string;
  min?: number;
}) {
  return (
    <input
      id={id}
      type="number"
      aria-label={label}
      aria-describedby={hint}
      min={min}
      max={2_147_483_647}
      step={1}
      value={value ?? ""}
      className={cn(inputClass, "font-mono")}
      placeholder={placeholder}
      onChange={(event) =>
        onChange(event.currentTarget.value === "" ? undefined : event.currentTarget.valueAsNumber)
      }
    />
  );
}
