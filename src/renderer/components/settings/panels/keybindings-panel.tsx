import { useCallback, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/utils/cn";
import type { CommandId } from "../../../../shared/keybindings/commands";
import { detectTableConflicts } from "../../../../shared/keybindings/conflicts";
import {
  appBindingShape,
  BINDABLE_COMMANDS,
  editorConflictBindings,
  editorEffectivePrimary,
} from "../../../../shared/keybindings/edit";
import { EDITOR_COMMANDS } from "../../../../shared/keybindings/editor-commands";
import { findDisplayPrimary, type KeybindingDecl } from "../../../../shared/keybindings/index";
import { acceleratorToLabel, chordToLabel } from "../../../../shared/keybindings/keybinding-parse";
import { keybindingCommandLabel } from "../../../keybindings/conflict-message";
import { labelOptions } from "../../../keybindings/shortcut-labels";
import { useKeybindingsStore } from "../../../state/stores/keybindings";
import { isLinux, isMac } from "../../../utils/platform";
import { Checkbox } from "../../ui/checkbox";
import { SearchInput } from "../../ui/search-input";

import { CommandSection, type KeybindingRow } from "./keybindings-section";

function bindingLabelFor(bindings: readonly KeybindingDecl[], command: CommandId): string | null {
  const primary = findDisplayPrimary(bindings, command, isMac(), isLinux());
  if (primary?.primary !== undefined) return acceleratorToLabel(primary.primary, labelOptions());
  const chord = bindings.find((b) => b.command === command && b.chord !== undefined);
  if (chord?.chord !== undefined) return chordToLabel(chord.chord, labelOptions());
  return null;
}

export function KeybindingsPanel() {
  const { t } = useTranslation("settings");
  const overrides = useKeybindingsStore((s) => s.overrides);
  const effectiveBindings = useKeybindingsStore((s) => s.effectiveBindings);
  const resetCommand = useKeybindingsStore((s) => s.resetCommand);
  const resetAll = useKeybindingsStore((s) => s.resetAll);
  const setOverride = useKeybindingsStore((s) => s.setOverride);

  const editorOverrides = useKeybindingsStore((s) => s.editorOverrides);
  const setEditorOverride = useKeybindingsStore((s) => s.setEditorOverride);
  const resetEditorCommand = useKeybindingsStore((s) => s.resetEditorCommand);

  const [query, setQuery] = useState("");
  const panelRef = useRef<HTMLDivElement>(null);
  const [modifiedOnly, setModifiedOnly] = useState(false);
  const [conflictsOnly, setConflictsOnly] = useState(false);
  const modifiedOnlyId = useId();
  const conflictsOnlyId = useId();
  const [recordingFor, setRecordingFor] = useState<string | null>(null);
  const [confirmResetAll, setConfirmResetAll] = useState(false);

  const commandLabel = (id: string): string => keybindingCommandLabel(t, id);

  const appConflicts = useMemo(
    () => detectTableConflicts(effectiveBindings, isMac()),
    [effectiveBindings],
  );
  const editorConflictBase = useMemo(
    () => editorConflictBindings(editorOverrides),
    [editorOverrides],
  );
  const editorConflicts = useMemo(
    () => detectTableConflicts(editorConflictBase, isMac()),
    [editorConflictBase],
  );

  const conflictCount = appConflicts.size + editorConflicts.size;

  const filterActive = query.trim() !== "" || modifiedOnly || conflictsOnly;

  const matchesFilter = useCallback(
    (row: KeybindingRow): boolean => {
      if (modifiedOnly && !row.overridden) return false;
      if (conflictsOnly && row.conflicts.length === 0) return false;
      const q = query.trim().toLowerCase();
      if (q === "") return true;
      return (
        row.label.toLowerCase().includes(q) ||
        row.command.toLowerCase().includes(q) ||
        (row.bindingLabel?.toLowerCase().includes(q) ?? false)
      );
    },
    [query, modifiedOnly, conflictsOnly],
  );

  const appRows = useMemo<KeybindingRow[]>(() => {
    return BINDABLE_COMMANDS.map((command): KeybindingRow => {
      const { kind, when } = appBindingShape(command);
      return {
        command,
        label: t(`keybindings.command.${command}`),
        bindingLabel: bindingLabelFor(effectiveBindings, command),
        kind,
        when,
        overridden: overrides.some((o) => o.command === command),
        conflicts: appConflicts.get(command) ?? [],
      };
    }).filter(matchesFilter);
  }, [t, effectiveBindings, overrides, appConflicts, matchesFilter]);

  const editorRows = useMemo<KeybindingRow[]>(() => {
    return EDITOR_COMMANDS.map((c): KeybindingRow => {
      const primary = editorEffectivePrimary(editorOverrides, c.id, c.defaultPrimary);
      return {
        command: c.id,
        label: t(`keybindings.editorCommand.${c.slug}`),
        bindingLabel: primary !== null ? acceleratorToLabel(primary, labelOptions()) : null,
        kind: "primary",
        when: undefined,
        overridden: editorOverrides.some((o) => o.command === c.id),
        conflicts: editorConflicts.get(c.id) ?? [],
      };
    }).filter(matchesFilter);
  }, [t, editorOverrides, editorConflicts, matchesFilter]);

  const hasOverrides = overrides.length > 0 || editorOverrides.length > 0;

  return (
    <div ref={panelRef} className="flex flex-col gap-4">
      <div className="flex items-center gap-2">
        <SearchInput
          value={query}
          onChange={setQuery}
          onKeyDown={(event) => {
            const go = event.key === "ArrowDown" || (event.key === "Enter" && query !== "");
            if (!go) return;
            const first = panelRef.current?.querySelector<HTMLElement>("[data-keybinding-edit]");
            if (!first) return;
            event.preventDefault();
            first.focus();
          }}
          label={t("keybindings.searchPlaceholder")}
          className="flex-1"
        />
        <label
          htmlFor={modifiedOnlyId}
          className="flex shrink-0 cursor-pointer select-none items-center gap-1.5 text-app-ui-sm text-muted-foreground"
        >
          <Checkbox
            id={modifiedOnlyId}
            checked={modifiedOnly}
            onCheckedChange={(v) => setModifiedOnly(v === true)}
          />
          {t("keybindings.modifiedOnly")}
        </label>
        <label
          htmlFor={conflictsOnlyId}
          className={cn(
            "flex shrink-0 cursor-pointer select-none items-center gap-1.5 text-app-ui-sm",
            conflictCount > 0 ? "text-destructive" : "text-muted-foreground",
          )}
        >
          <Checkbox
            id={conflictsOnlyId}
            checked={conflictsOnly}
            onCheckedChange={(v) => setConflictsOnly(v === true)}
          />
          {conflictCount > 0
            ? t("keybindings.conflictsOnlyCount", { count: conflictCount })
            : t("keybindings.conflictsOnly")}
        </label>
        <button
          type="button"
          disabled={!hasOverrides}
          onClick={() => {
            if (!confirmResetAll) {
              setConfirmResetAll(true);
              return;
            }
            resetAll();
            useKeybindingsStore.getState().resetAllEditor();
            setConfirmResetAll(false);
          }}
          onBlur={() => setConfirmResetAll(false)}
          className={cn(
            "shrink-0 rounded-(--radius-control) border border-border px-2 py-1 text-app-ui-sm",
            hasOverrides
              ? "text-foreground hover:bg-[var(--state-hover-bg)] cursor-pointer"
              : "text-muted-foreground opacity-50",
          )}
        >
          {confirmResetAll ? t("keybindings.resetAllConfirm") : t("keybindings.resetAll")}
        </button>
      </div>

      <CommandSection
        heading={t("keybindings.section.app")}
        rows={appRows}
        conflictCount={appConflicts.size}
        filterActive={filterActive}
        conflictBindings={effectiveBindings}
        commandLabel={commandLabel}
        recordingFor={recordingFor}
        setRecordingFor={setRecordingFor}
        onCommit={(command, kind, value) =>
          setOverride(
            kind === "chord"
              ? { command, chord: value as [string, string] }
              : { command, primary: value[0] as string },
          )
        }
        onUnbind={(command, kind) =>
          setOverride(kind === "chord" ? { command, chord: null } : { command, primary: null })
        }
        onReset={resetCommand}
      />

      <CommandSection
        heading={t("keybindings.section.editor")}
        description={t("keybindings.section.editorDescription")}
        rows={editorRows}
        conflictCount={editorConflicts.size}
        filterActive={filterActive}
        conflictBindings={editorConflictBase}
        commandLabel={commandLabel}
        recordingFor={recordingFor}
        setRecordingFor={setRecordingFor}
        onCommit={(command, _kind, value) =>
          setEditorOverride({ command, primary: value[0] as string })
        }
        onUnbind={(command) => setEditorOverride({ command, primary: null })}
        onReset={resetEditorCommand}
      />
    </div>
  );
}
