import i18next from "i18next";
import { keybindingConflictMessage } from "@/keybindings/conflict-message";
import { useKeybindingsStore } from "@/state/stores/keybindings";
import { hostPlatform, isMac, isWindows } from "@/utils/platform";
import type { CliKeyBinding, CliKeyChange } from "../../../shared/cli/ui";
import {
  appBindingShape,
  BINDABLE_COMMANDS,
  type BindableCommandId,
  type BindingShape,
  editorConflictBindings,
  editorEffectivePrimary,
  isSevereConflict,
  proposedBindingConflicts,
} from "../../../shared/keybindings/edit";
import { EDITOR_COMMANDS } from "../../../shared/keybindings/editor-commands";
import {
  acceleratorToLabel,
  namesSuperKey,
  recordedAccelerator,
} from "../../../shared/keybindings/keybinding-parse";
import { AcceleratorStringSchema } from "../../../shared/keybindings/overrides";
import { UiRequestError } from "./handler";

export function keyBindings(): CliKeyBinding[] {
  const { effectiveBindings, editorOverrides } = useKeybindingsStore.getState();
  return [
    ...effectiveBindings.map(({ command, primary, chord, when }) => ({
      command,
      area: "app" as const,
      primary: primary ? shownKey(primary) : null,
      ...(chord ? { chord: [shownKey(chord[0]), shownKey(chord[1])] as const } : {}),
      ...(when !== undefined ? { when } : {}),
    })),
    ...EDITOR_COMMANDS.map(({ id, defaultPrimary }) => {
      const primary = editorEffectivePrimary(editorOverrides, id, defaultPrimary);
      return {
        command: id,
        area: "editor" as const,
        primary: primary === null ? null : shownKey(primary),
      };
    }),
  ];
}

type KeyTarget =
  | { area: "app"; command: BindableCommandId; shape: BindingShape }
  | { area: "editor"; command: string; shape: BindingShape };

function keyTarget(command: string): KeyTarget {
  const app = BINDABLE_COMMANDS.find((id) => id === command);
  if (app) return { area: "app", command: app, shape: appBindingShape(app) };
  if (EDITOR_COMMANDS.some(({ id }) => id === command))
    return { area: "editor", command, shape: { kind: "primary", when: undefined } };
  throw new UiRequestError(
    `no command "${command}" takes a shortcut; nexus settings keys list shows them`,
  );
}

function checkedKeys(target: KeyTarget, keys: readonly string[]): string[] {
  const chord = target.shape.kind === "chord";
  if (keys.length !== (chord ? 2 : 1)) {
    throw new UiRequestError(
      chord
        ? `${target.command} takes a two-key chord, such as "CmdOrCtrl+K CmdOrCtrl+S"`
        : `${target.command} takes one key, such as "CmdOrCtrl+Shift+P"`,
    );
  }
  const mac = isMac();
  const superKey = isWindows() ? "Windows key" : "Super key";
  return keys.map((key) => {
    if (!mac && namesSuperKey(key)) {
      throw new UiRequestError(
        `"${key}": shortcuts can't use the ${superKey}, as Settings › Keyboard Shortcuts can't record it`,
      );
    }
    if (!AcceleratorStringSchema.safeParse(key).success)
      throw new UiRequestError(`"${key}" is not a key such as CmdOrCtrl+Shift+P`);
    if (mac) return key;
    const recorded = recordedAccelerator(key, false);
    if (recorded === null) {
      throw new UiRequestError(
        `"${key}": Cmd is Ctrl here, so Cmd+Ctrl would take the ${superKey}, which Settings › Keyboard Shortcuts can't record`,
      );
    }
    return recorded;
  });
}

function shownKey(accel: string): string {
  return isMac() ? accel : acceleratorToLabel(accel, { isMac: false, platform: hostPlatform() });
}

export function changeKeys(change: CliKeyChange): string[] {
  const store = useKeybindingsStore.getState();
  if (change.op === "reset" && change.command === undefined) {
    store.resetAll();
    store.resetAllEditor();
    return [];
  }
  const target = keyTarget(change.command as string);
  const { command } = target;
  if (change.op === "reset") {
    if (target.area === "app") store.resetCommand(command);
    else store.resetEditorCommand(command);
    return [];
  }
  if (change.op === "unbind") {
    if (target.area === "editor") store.setEditorOverride({ command, primary: null });
    else if (target.shape.kind === "chord") store.setOverride({ command, chord: null });
    else store.setOverride({ command, primary: null });
    return [];
  }
  const keys = checkedKeys(target, change.keys);
  const conflicts = proposedBindingConflicts({
    command,
    ...target.shape,
    keys,
    bindings:
      target.area === "app"
        ? store.effectiveBindings
        : editorConflictBindings(store.editorOverrides),
    isMac: isMac(),
    isWindows: isWindows(),
  });
  const t = i18next.getFixedT("en", "settings");
  const blocking = conflicts.filter(isSevereConflict);
  if (blocking.length > 0) {
    throw new UiRequestError(
      `${keys.map(shownKey).join(" ")} for ${command}: ${blocking.map((c) => keybindingConflictMessage(t, c)).join("; ")}. ${t("keybindings.conflict.screenSaves")}`,
    );
  }
  if (target.area === "editor") store.setEditorOverride({ command, primary: keys[0] as string });
  else if (target.shape.kind === "chord")
    store.setOverride({ command, chord: [keys[0] as string, keys[1] as string] });
  else store.setOverride({ command, primary: keys[0] as string });
  return conflicts.map((c) => keybindingConflictMessage(t, c));
}
