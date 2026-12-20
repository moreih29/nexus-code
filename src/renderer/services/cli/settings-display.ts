import { useBookmarkBarStore } from "@/state/stores/browser-bookmark-bar";
import { useChatFontStore } from "@/state/stores/chat-font";
import { useEditorFontStore } from "@/state/stores/editor-font";
import { ICON_THEMES, useIconThemeStore } from "@/state/stores/icon-theme";
import {
  INACTIVE_PANEL_DIM_DEFAULT,
  INACTIVE_PANEL_DIM_MAX,
  INACTIVE_PANEL_DIM_MIN,
  useInactivePanelDimStore,
} from "@/state/stores/inactive-panel-dim";
import { useLanguageStore } from "@/state/stores/language";
import { useNotificationsStore } from "@/state/stores/notifications";
import { usePreviewDefaultsStore } from "@/state/stores/preview-defaults";
import { useTerminalStore } from "@/state/stores/terminal";
import { useThemeStore } from "@/state/stores/theme";
import { useWindowOpacityStore } from "@/state/stores/window-opacity";
import {
  LIMIT_RESUME_DEFAULTS,
  LIMIT_RESUME_MESSAGE_LINE,
} from "../../../shared/chat/limit-resume-settings";
import { DEFAULT_THEME } from "../../../shared/design-tokens";
import { SUPPORTED_LANGUAGES, type SupportedLanguage } from "../../../shared/i18n";
import { sameShellChoice } from "../../../shared/pty/shell";
import {
  DEFAULT_TASK_AGENT,
  TASK_AGENTS,
  type TaskAgent,
} from "../../../shared/sessions/task-agent";
import { ThemePreferenceSchema } from "../../../shared/types/app-state";
import { CHAT_FONT_SIZE, CHAT_FONT_SIZE_MAX, CHAT_FONT_SIZE_MIN } from "../chat/chat-font";
import { builtInViewMode, PREVIEW_FORMATS } from "../editor/preview/previewable";
import { loadShellMenu } from "../terminal/installed-shells";
import {
  type CliSetting,
  EDITOR_FONT_SIZE,
  EDITOR_LINE_HEIGHT,
  FONT_FAMILY,
  FONT_SIZE,
  family,
  LINE_HEIGHTS,
  limitResumeNumber,
  OPEN_IN,
  SYSTEM_SHELL,
  save,
  shellNamedNow,
  TERMINAL_FONT_SIZE,
} from "./settings-support";

export const DISPLAY_SETTINGS: readonly CliSetting[] = [
  {
    key: "appearance.theme",
    summary: "The color theme",
    type: "choice",
    choices: ThemePreferenceSchema.options,
    get: () => {
      const value = useThemeStore.getState().preference;
      return { value, changed: value !== DEFAULT_THEME };
    },
    set: (value) => useThemeStore.getState().setPreference(value as typeof DEFAULT_THEME),
    reset: () => useThemeStore.getState().setPreference(DEFAULT_THEME),
  },
  {
    key: "browser.bookmarkBar",
    summary: "Whether browser tabs show the bookmarks bar",
    type: "boolean",
    get: () => {
      const value = !useBookmarkBarStore.getState().hidden;
      return { value, changed: !value };
    },
    set: (value) => useBookmarkBarStore.getState().setHidden(value !== true),
    reset: () => useBookmarkBarStore.getState().setHidden(false),
  },
  {
    key: "appearance.language",
    summary: "The app's language",
    type: "choice",
    choices: SUPPORTED_LANGUAGES,
    get: () => ({ value: useLanguageStore.getState().preference, changed: false }),
    set: (value) => useLanguageStore.getState().setPreference(value as SupportedLanguage),
  },
  {
    key: "appearance.iconTheme",
    summary: "The file icons",
    type: "choice",
    choices: ICON_THEMES,
    get: () => {
      const value = useIconThemeStore.getState().preference;
      return { value, changed: value !== "minimal" };
    },
    set: (value) =>
      useIconThemeStore.getState().setPreference(value as (typeof ICON_THEMES)[number]),
    reset: () => useIconThemeStore.getState().setPreference("minimal"),
  },
  {
    key: "appearance.windowOpacity",
    summary: "How opaque the window is; some systems apply it on restart",
    type: "number",
    min: 0.2,
    max: 1,
    get: () => {
      const value = useWindowOpacityStore.getState().opacity;
      return { value, changed: value !== 1 };
    },
    set: (value) => useWindowOpacityStore.getState().setOpacity(value as number),
    reset: () => useWindowOpacityStore.getState().setOpacity(1),
  },
  {
    key: "appearance.inactivePanelDim",
    summary: "How much groups other than the focused one are dimmed, as a multiple",
    type: "number",
    min: INACTIVE_PANEL_DIM_MIN,
    max: INACTIVE_PANEL_DIM_MAX,
    get: () => {
      const value = useInactivePanelDimStore.getState().dim;
      return { value, changed: value !== INACTIVE_PANEL_DIM_DEFAULT };
    },
    set: (value) => useInactivePanelDimStore.getState().setDim(value as number),
    reset: () => useInactivePanelDimStore.getState().setDim(INACTIVE_PANEL_DIM_DEFAULT),
  },
  {
    key: "editor.fontSize",
    summary: "The editor's font size, in pixels",
    type: "integer",
    ...FONT_SIZE,
    get: () => {
      const size = useEditorFontStore.getState().size;
      return { value: size ?? EDITOR_FONT_SIZE, changed: size !== undefined };
    },
    set: (value) => useEditorFontStore.getState().setSize(value as number),
    reset: () => useEditorFontStore.getState().setSize(undefined),
  },
  {
    key: "editor.fontFamily",
    summary: "The editor's font, as CSS names it; \"\" for the system's",
    type: "text",
    ...FONT_FAMILY,
    get: () => {
      const value = useEditorFontStore.getState().family;
      return { value: value ?? "", changed: value !== undefined };
    },
    set: (value) => useEditorFontStore.getState().setFamily(family(value)),
    reset: () => useEditorFontStore.getState().setFamily(undefined),
  },
  {
    key: "editor.ligatures",
    summary: "Whether the editor joins characters such as => into ligatures",
    type: "boolean",
    get: () => {
      const value = useEditorFontStore.getState().ligatures;
      return { value: value ?? false, changed: value !== undefined };
    },
    set: (value) => useEditorFontStore.getState().setLigatures(value as boolean),
    reset: () => useEditorFontStore.getState().setLigatures(undefined),
  },
  {
    key: "editor.lineHeight",
    summary: "The editor's line height, as a multiple of the font size",
    type: "choice",
    choices: LINE_HEIGHTS,
    get: () => {
      const value = useEditorFontStore.getState().lineHeight;
      return { value: (value ?? EDITOR_LINE_HEIGHT).toFixed(1), changed: value !== undefined };
    },
    set: (value) => useEditorFontStore.getState().setLineHeight(Number(value) as 1.0 | 1.2 | 1.4),
    reset: () => useEditorFontStore.getState().setLineHeight(undefined),
  },
  ...PREVIEW_FORMATS.map(
    ({ engine, extensions }): CliSetting => ({
      key: `editor.openIn.${engine}`,
      summary: `What ${extensions.join(", ")} files open in: their source or their preview`,
      type: "choice",
      choices: OPEN_IN,
      get: () => {
        const chosen = usePreviewDefaultsStore.getState().byFormat[engine];
        const mode = chosen ?? builtInViewMode(engine);
        return { value: mode === "raw" ? "source" : "preview", changed: chosen !== undefined };
      },
      set: (value) =>
        usePreviewDefaultsStore
          .getState()
          .setDefault(engine, value === "source" ? "raw" : "preview"),
      reset: () => usePreviewDefaultsStore.getState().setDefault(engine, undefined),
    }),
  ),
  {
    key: "terminal.fontSize",
    summary: "The terminal's font size, in pixels",
    type: "integer",
    ...FONT_SIZE,
    get: () => {
      const size = useTerminalStore.getState().fontSize;
      return { value: size ?? TERMINAL_FONT_SIZE, changed: size !== undefined };
    },
    set: (value) => useTerminalStore.getState().setFontSize(value as number),
    reset: () => useTerminalStore.getState().setFontSize(undefined),
  },
  {
    key: "terminal.fontFamily",
    summary: "The terminal's font, as CSS names it; \"\" for the system's",
    type: "text",
    ...FONT_FAMILY,
    get: () => {
      const value = useTerminalStore.getState().fontFamily;
      return { value: value ?? "", changed: value !== undefined };
    },
    set: (value) => useTerminalStore.getState().setFontFamily(family(value)),
    reset: () => useTerminalStore.getState().setFontFamily(undefined),
  },
  {
    key: "terminal.ligatures",
    summary: "Whether the terminal joins characters such as => into ligatures",
    type: "boolean",
    get: () => {
      const value = useTerminalStore.getState().fontLigatures;
      return { value: value ?? false, changed: value !== undefined };
    },
    set: (value) => useTerminalStore.getState().setFontLigatures(value as boolean),
    reset: () => useTerminalStore.getState().setFontLigatures(undefined),
  },
  {
    key: "terminal.cursorStyle",
    summary: "The terminal's cursor",
    type: "choice",
    choices: ["block", "underline", "bar"],
    get: () => {
      const value = useTerminalStore.getState().cursorStyle;
      return { value: value ?? "block", changed: value !== undefined };
    },
    set: (value) =>
      useTerminalStore.getState().setCursorStyle(value as "block" | "underline" | "bar"),
    reset: () => useTerminalStore.getState().setCursorStyle(undefined),
  },
  {
    key: "terminal.shell",
    summary:
      'The shell new terminals of local workspaces run: a name or id "nexus terminal shells" lists, or system',
    type: "choice",
    get: async () => {
      const { entries } = await loadShellMenu();
      const { shell } = useTerminalStore.getState();
      const chosen = shell && entries.find((e) => sameShellChoice(e.choice, shell));
      const value =
        shell === undefined
          ? SYSTEM_SHELL
          : (chosen?.name ??
            `${shell.kind === "detected" ? shell.id : "a removed shell"} (not found)`);
      return {
        value,
        changed: shell !== undefined,
        choices: [SYSTEM_SHELL, ...entries.map((e) => e.name)],
      };
    },
    parse: async (input) =>
      (await shellNamedNow(input)) === null
        ? { error: `no shell is named "${input}"; nexus terminal shells lists them` }
        : { value: input.trim() },
    set: async (value) => {
      const shell = await shellNamedNow(String(value));
      if (shell !== null) useTerminalStore.getState().setShell(shell);
    },
    reset: () => useTerminalStore.getState().setShell(undefined),
  },
  {
    key: "terminal.taskAgent",
    summary: "What the agent list's [+] (Claude for a terminal) and a new task open",
    type: "choice",
    choices: TASK_AGENTS,
    get: () => {
      const value = useTerminalStore.getState().taskAgent;
      return { value: value ?? DEFAULT_TASK_AGENT, changed: value !== undefined };
    },
    set: (value) => useTerminalStore.getState().setTaskAgent(value as TaskAgent),
    reset: () => useTerminalStore.getState().setTaskAgent(undefined),
  },
  {
    key: "chat.fontSize",
    summary:
      "The size of replies in Claude and Codex tabs, in pixels; their other text scales with it",
    type: "integer",
    min: CHAT_FONT_SIZE_MIN,
    max: CHAT_FONT_SIZE_MAX,
    get: () => {
      const size = useChatFontStore.getState().size;
      return { value: size ?? CHAT_FONT_SIZE, changed: size !== undefined };
    },
    set: (value) => useChatFontStore.getState().setSize(value as number),
    reset: () => useChatFontStore.getState().setSize(undefined),
  },
  {
    key: "chat.fontFamily",
    summary: 'The font of Claude and Codex tabs, as CSS names it; "" for the app\'s',
    type: "text",
    maxLength: FONT_FAMILY.maxLength,
    pattern: {
      test: /^[A-Za-z0-9\s,'"-]*$/,
      says: "a font family is letters, digits, spaces, hyphens, commas and quotes",
    },
    get: () => {
      const value = useChatFontStore.getState().family;
      return { value: value ?? "", changed: value !== undefined };
    },
    set: (value) => useChatFontStore.getState().setFamily(family(value)),
    reset: () => useChatFontStore.getState().setFamily(undefined),
  },
  {
    key: "chat.limitResume",
    summary: "Whether a subscription's chat tab goes on by itself once its usage limit resets",
    type: "boolean",
    get: () => {
      const value = useNotificationsStore.getState().limitResume;
      return { value, changed: !value };
    },
    set: (value) => {
      useNotificationsStore.getState().setLimitResume(value as boolean);
      save({ chatLimitResume: value as boolean });
    },
    reset: () => {
      useNotificationsStore.getState().setLimitResume(true);
      save({ chatLimitResume: true });
    },
  },
  limitResumeNumber(
    "chat.limitResumeDelayMinutes",
    "chatLimitResumeDelayMinutes",
    "Minutes to wait after the usage limit resets",
  ),
  limitResumeNumber(
    "chat.limitResumeMaxTries",
    "chatLimitResumeMaxTries",
    "Maximum attempts to resume after a usage limit",
  ),
  limitResumeNumber(
    "chat.limitResumeDeadlineHours",
    "chatLimitResumeDeadlineHours",
    "Hours after a stop during which the app may resume automatically",
  ),
  {
    key: "chat.limitResumeMessage",
    summary: 'The resume message; "" for the default in the app\'s language',
    type: "text",
    pattern: { test: LIMIT_RESUME_MESSAGE_LINE, says: "the message must be on one line" },
    get: () => {
      const value = useNotificationsStore
        .getState()
        .limitResumeOptions.chatLimitResumeMessage.trim();
      return { value, changed: value !== LIMIT_RESUME_DEFAULTS.chatLimitResumeMessage };
    },
    set: (value) =>
      useNotificationsStore
        .getState()
        .setLimitResumeOptions({ chatLimitResumeMessage: String(value).trim() }),
    reset: () =>
      useNotificationsStore.getState().setLimitResumeOptions({
        chatLimitResumeMessage: LIMIT_RESUME_DEFAULTS.chatLimitResumeMessage,
      }),
  },
];
