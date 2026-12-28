import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { isImeComposing } from "@/utils/ime";

export interface SearchFilterText {
  include: string;
  exclude: string;
}

export function SearchFilterFields({
  value,
  invalid,
  onChange,
  onEnter,
}: {
  value: SearchFilterText;
  invalid: boolean;
  onChange: (next: SearchFilterText) => void;
  onEnter: () => void;
}) {
  const { t } = useTranslation("files");
  const [startsOpen] = useState(value.include !== "" || value.exclude !== "");
  const field = (key: keyof SearchFilterText, placeholder: string) => (
    <label className="mt-1 flex flex-col gap-0.5">
      <span>{t(`search.filters.${key}`)}</span>
      <input
        value={value[key]}
        onChange={(event) => onChange({ ...value, [key]: event.target.value })}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || isImeComposing(event)) return;
          event.preventDefault();
          onEnter();
        }}
        placeholder={placeholder}
        spellCheck={false}
        className="min-w-0 rounded border border-border bg-background px-2 py-1 text-app-body text-foreground"
      />
    </label>
  );
  return (
    <div className="px-2 pb-1">
      <details className="group min-w-0 text-app-ui-sm text-muted-foreground" open={startsOpen}>
        <summary className="flex w-fit cursor-pointer list-none items-center gap-1 py-1 whitespace-nowrap [&::-webkit-details-marker]:hidden">
          {t("search.filters.title")}
          <ChevronDown
            aria-hidden="true"
            className="size-3 shrink-0 transition-transform group-open:rotate-180"
          />
        </summary>
        {field("include", "*.ts, README.md")}
        {field("exclude", "fixtures/, *.min.js")}
      </details>
      {invalid && (
        <p role="alert" className="py-1 text-app-ui-sm text-destructive">
          {t("search.filters.invalid")}
        </p>
      )}
    </div>
  );
}
