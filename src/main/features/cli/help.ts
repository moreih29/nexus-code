import { type FlagSpec, GLOBAL_FLAGS } from "./args";
import type { CliCommand } from "./registry";

const SHARED_FLAGS = ["workspace", "tab", "device"] as const;

const IDS_NOTE =
  'Ids may be shortened to any unique prefix; a workspace or tab may also be named by its name or title. "." is the current one.';

const GROUP_GUIDES: Readonly<Record<string, string>> = {
  browser: [
    'Open a page with "nexus browser open URL --headless": a tab of this session alone, not shown',
    "to the user, which the other commands use without --tab. ELEMENT is a ref from the last",
    "snapshot (e12) or a CSS selector. Read with snapshot (--find TEXT, --within ELEMENT) or text;",
    "act with click, fill, type and press. Actions say what changed: a new URL, a dialog, a",
    "download, or that nothing did. Chain commands with && to save calls.",
  ].join("\n"),
};

function usageLine(command: CliCommand): string {
  return [
    "nexus",
    ...command.path,
    command.args ?? "",
    Object.keys(command.flags ?? {}).length ? "[flags]" : "",
  ]
    .filter(Boolean)
    .join(" ");
}

export { usageLine };

function flagName(name: string, spec: FlagSpec): string {
  const value = spec.type === "boolean" ? "" : ` ${spec.value ?? spec.type.toUpperCase()}`;
  return `--${name}${value}`;
}

function flagLines(flags: Record<string, FlagSpec>): string[] {
  const rows = Object.entries(flags).map(([name, spec]) => {
    const short = spec.short ? `-${spec.short}, ` : "";
    return [`${short}${flagName(name, spec)}`, spec.description] as const;
  });
  const width = Math.max(0, ...rows.map(([left]) => left.length));
  return rows.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`);
}

export function commandHelp(command: CliCommand): string {
  const lines = [`usage: ${usageLine(command)}`, "", command.summary];
  if (command.details) lines.push("", command.details);
  const flags = command.flags ?? {};
  if (Object.keys(flags).length > 0) lines.push("", "flags:", ...flagLines(flags));
  lines.push(
    "",
    `global flags: ${Object.keys(GLOBAL_FLAGS)
      .map((f) => `--${f}`)
      .join(", ")}`,
  );
  return `${lines.join("\n")}\n`;
}

function groupsOf(commands: readonly CliCommand[]): Map<string, CliCommand[]> {
  const groups = new Map<string, CliCommand[]>();
  for (const command of commands) {
    if (command.hidden) continue;
    const group = command.path[0] as string;
    groups.set(group, [...(groups.get(group) ?? []), command]);
  }
  return groups;
}

function named(command: CliCommand, from: number): string {
  return [command.path.slice(from).join(" "), command.args ?? ""].filter(Boolean).join(" ");
}

function shortLine(command: CliCommand, from: number): string {
  return `  ${named(command, from)} — ${command.summary}`;
}

function groupHelp(group: string, listed: readonly CliCommand[]): string {
  const shared = new Map<string, FlagSpec>();
  const lines = listed.map((command) => {
    const own: string[] = [];
    for (const [name, spec] of Object.entries(command.flags ?? {})) {
      if ((SHARED_FLAGS as readonly string[]).includes(name)) {
        if (!shared.has(name)) shared.set(name, spec);
      } else own.push(flagName(name, spec));
    }
    const flags = own.length > 0 ? ` [${own.join(" ")}]` : "";
    return `  ${named(command, 1)}${flags} — ${command.summary}`;
  });
  const guide = GROUP_GUIDES[group];
  return [
    `nexus ${group} <command> [args] [--json | --jsonl]`,
    ...(guide ? ["", guide] : []),
    "",
    ...lines,
    "",
    ...[...shared].map(([name, spec]) => `${flagName(name, spec)}: ${spec.description}`),
    `"nexus ${group} <command> --help" for a command's details. ${IDS_NOTE}`,
  ].join("\n");
}

function allHelp(groups: ReadonlyMap<string, readonly CliCommand[]>): string {
  const lines = ["nexus <command> [args] [--json | --jsonl]"];
  for (const [group, listed] of groups) {
    if (listed.length === 1) lines.push(shortLine(listed[0] as CliCommand, 0));
    else lines.push(`${group}:`, ...listed.map((command) => shortLine(command, 1)));
  }
  lines.push('"nexus <command> --help" for a command\'s flags.', IDS_NOTE);
  return lines.join("\n");
}

function indexHelp(groups: ReadonlyMap<string, readonly CliCommand[]>): string {
  const singles: string[] = [];
  const families: string[] = [];
  for (const [group, listed] of groups) {
    if (listed.length === 1) {
      singles.push(shortLine(listed[0] as CliCommand, 0));
      continue;
    }
    const words = [...new Set(listed.map((command) => command.path[1] ?? ""))].filter(Boolean);
    families.push(`  ${group}: ${words.join(", ")}`);
  }
  return [
    "nexus drives NexusCode from its terminals: workspaces, terminals, editors and the browser.",
    "usage: nexus <command> [args] [--json | --jsonl]",
    "",
    ...singles,
    "",
    'groups ("nexus help GROUP" lists one\'s commands and flags, "nexus help all" every command):',
    ...families,
    "",
    `"nexus <command> --help" for a command's flags. ${IDS_NOTE}`,
  ].join("\n");
}

export function overviewHelp(commands: readonly CliCommand[], group?: string): string {
  const groups = groupsOf(commands);
  if (group === "all") return `${allHelp(groups)}\n`;
  const listed = group ? groups.get(group) : undefined;
  if (group && listed && listed.length > 1) return `${groupHelp(group, listed)}\n`;
  return `${indexHelp(groups)}\n`;
}
