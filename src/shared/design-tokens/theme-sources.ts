export interface ThemeSource {
  id: string;
  name: string;
  base: "dark" | "light";

  bg: {
    primary: string;
    secondary: string;
    floating: string;
  };
  fg: {
    primary: string;
    muted: string;
  };

  selection: string;
  selectionSolid: string;
  lineHighlight: string;
  cursor: string;
  border: string;
  accent: string;
  findHighlight: string;
  indentGuide: string;

  syntax: {
    keyword: string;
    string: string;
    number: string;
    comment: string;
    function: string;
    type: string;
    variable: string;
    constant: string;
    property: string;
    operator: string;
    tag: string;
    attribute: string;
    namespace: string;
    regexp: string;
    invalid: string;
    parameter: string;
    method: string;
  };

  ansi: {
    black: string;
    red: string;
    green: string;
    yellow: string;
    blue: string;
    magenta: string;
    cyan: string;
    white: string;
    brightBlack: string;
    brightRed: string;
    brightGreen: string;
    brightYellow: string;
    brightBlue: string;
    brightMagenta: string;
    brightCyan: string;
    brightWhite: string;
  };

  success: string;
  warning: string;
  error: string;
  info: string;

  claudeAttentionFg?: string;
}

import { FIRST_THEMES } from "./theme-sources-first";
import { MORE_THEMES } from "./theme-sources-more";

export const THEME_SOURCES = [
  ...FIRST_THEMES,
  ...MORE_THEMES,
] as const satisfies readonly ThemeSource[];

export type ThemeId = (typeof THEME_SOURCES)[number]["id"];

export const DEFAULT_THEME: ThemeId = "github-dark";

export const THEME_SOURCE_BY_ID: Record<ThemeId, ThemeSource> = Object.fromEntries(
  THEME_SOURCES.map((s) => [s.id, s]),
) as Record<ThemeId, ThemeSource>;
