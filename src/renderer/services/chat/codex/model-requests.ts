import { fileMention } from "../composer-input";
import type { ImageBlock, ModelInfo, PermissionRequest, ToolCall, UserItem } from "../model";
import { num, rec, str } from "../model-draft";
import { CODEX_INIT_PROMPT } from "./commands";
import type { CodexDraft, CodexLimitWindow, CodexModel, CodexRateLimits, Rec } from "./model";

const SHELL_SCRIPT = /^(?:\S*\/)?(?:bash|zsh|sh) -l?c (.+)$/s;

const POWERSHELL_SCRIPT =
  /^(?:"[^"]*[\\/]|[^\s"]*[\\/])?(?:powershell|pwsh)(?:\.exe)?"? -Command (.+)$/is;

export function shownCommand(command: string): string {
  const script = (SHELL_SCRIPT.exec(command) ?? POWERSHELL_SCRIPT.exec(command))?.[1];
  return (script === undefined ? null : shellWord(script)) ?? command;
}

export function shellName(command: string): "PowerShell" | "Bash" | "Shell" {
  if (POWERSHELL_SCRIPT.test(command)) return "PowerShell";
  if (SHELL_SCRIPT.test(command)) return "Bash";
  return "Shell";
}

function shellWord(text: string): string | null {
  let word = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'") {
      const end = text.indexOf("'", i + 1);
      if (end < 0) return null;
      word += text.slice(i + 1, end);
      i = end + 1;
    } else if (ch === '"') {
      i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === "$" || text[i] === "`") return null;
        if (text[i] === "\\" && '"\\$`\n'.includes(text[i + 1] ?? "")) i++;
        word += text[i++];
      }
      if (i >= text.length) return null;
      i++;
    } else if (ch === "\\") {
      word += text[i + 1] ?? "";
      i += 2;
    } else if (/[\s;&|<>()$`*?[\]{}~#]/.test(ch)) {
      return null;
    } else {
      word += ch;
      i++;
    }
  }
  return word;
}

export function hunksOf(diff: string, kind: string | undefined): { lines: string[] }[] {
  const lines = diff.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (lines.length === 0) return [];
  if (!lines.some((line) => line.startsWith("@@"))) {
    const mark = kind === "add" ? "+" : kind === "delete" ? "-" : "";
    return [{ lines: mark ? lines.map((line) => `${mark}${line}`) : lines }];
  }
  const hunks: { lines: string[] }[] = [];
  for (const line of lines) {
    if (line.startsWith("@@")) {
      hunks.push({ lines: [] });
      continue;
    }
    if (!line.startsWith("\\")) hunks.at(-1)?.lines.push(line);
  }
  return hunks;
}

export function withoutMoveTail(diff: string): string {
  return diff.replace(/\n\nMoved to: [^\n]*$/, "");
}

export function originalsFor(
  originals: Readonly<Record<string, string | null>>,
  files: readonly string[],
): Record<string, string | null> {
  const known = new Map<string, string | null>();
  for (const [path, before] of Object.entries(originals)) known.set(pathKey(path), before);
  const found: Record<string, string | null> = {};
  for (const file of files) {
    const before = known.get(pathKey(file));
    if (before !== undefined) found[file] = before;
  }
  return found;
}

function pathKey(path: string): string {
  return /^[A-Za-z]:[\\/]/.test(path) ? path.replace(/\\/g, "/").toLowerCase() : path;
}

function changedPathOf(tool: ToolCall): string {
  const input = rec(tool.input);
  const path = str(input?.file_path) ?? "";
  const from = str(input?.moved_from);
  return from ? `${from} → ${path}` : path;
}

export function toolIdsOf(m: CodexModel, itemId: string): string[] {
  return Object.keys(m.tools).filter((id) => id === itemId || id.startsWith(`${itemId}:`));
}

const SESSION_SUGGESTION = { type: "session" };

export function applyServerRequest(
  draft: CodexDraft,
  key: string,
  method: string,
  params: Rec,
): void {
  const m = draft.next;
  m.requests = { ...m.requests, [key]: { method, params } };
  const permission = permissionOf(m, key, method, params);
  if (permission) {
    m.toolCompletedSeq = undefined;
    m.permissions = [...m.permissions.filter((p) => p.requestId !== key), permission];
  }
}

function permissionOf(
  m: CodexModel,
  key: string,
  method: string,
  params: Rec,
): PermissionRequest | null {
  const itemId = str(params.itemId);
  const reason = str(params.reason);
  switch (method) {
    case "item/commandExecution/requestApproval": {
      const tool = itemId ? m.tools[itemId] : undefined;
      const known = rec(tool?.input);
      const command = str(params.command);
      return {
        requestId: key,
        toolName: "Bash",
        displayName: command ? shellName(command) : (tool?.displayName ?? shellName("")),
        input: {
          command: shownCommand(command ?? "") || (str(known?.command) ?? ""),
          cwd: str(params.cwd) ?? str(known?.cwd),
        },
        description: reason,
        suggestions: [SESSION_SUGGESTION],
        toolUseId: itemId,
      };
    }
    case "item/fileChange/requestApproval": {
      const tools = itemId ? toolIdsOf(m, itemId).map((id) => m.tools[id]) : [];
      const paths = tools.map(changedPathOf).filter(Boolean);
      const structuredPatch = tools.flatMap((t) => {
        const hunks = (rec(t.result?.structured)?.structuredPatch ?? []) as { lines: string[] }[];
        const moved = str(rec(t.input)?.moved_from) !== undefined;
        if (tools.length === 1 && !moved) return hunks;
        if (hunks.length === 0) return moved ? [{ lines: [changedPathOf(t)] }] : [];
        return [{ lines: [changedPathOf(t), ...hunks[0].lines] }, ...hunks.slice(1)];
      });
      const input = { file_path: paths.join(", ") };
      return {
        requestId: key,
        toolName: "Edit",
        input,
        description: reason,
        suggestions: [SESSION_SUGGESTION],
        toolUseId: tools[0]?.id,
        preview: {
          id: itemId ?? key,
          name: "Edit",
          input,
          status: "running",
          parentToolUseId: null,
          result: { text: "", isError: false, structured: { structuredPatch }, images: [] },
        },
      };
    }
    case "item/permissions/requestApproval":
      return {
        requestId: key,
        toolName: "Permissions",
        input: rec(params.permissions) ?? {},
        description: reason,
        decisionReason: describePermissions(rec(params.permissions)),
        suggestions: [SESSION_SUGGESTION],
      };
    case "item/tool/requestUserInput": {
      const questions = Array.isArray(params.questions) ? params.questions : [];
      return {
        requestId: key,
        toolName: "AskUserQuestion",
        input: {
          questions: questions.flatMap((raw) => {
            const q = rec(raw);
            const question = str(q?.question);
            if (!q || !question) return [];
            const options = Array.isArray(q.options) ? q.options : [];
            return [
              {
                id: str(q.id),
                question,
                header: str(q.header),
                multiSelect: false,
                options: options.flatMap((o) => {
                  const label = str(rec(o)?.label);
                  return label ? [{ label, description: str(rec(o)?.description) }] : [];
                }),
              },
            ];
          }),
        },
        suggestions: [],
      };
    }
  }
  return null;
}

function describePermissions(permissions: Rec | null): string | undefined {
  if (!permissions) return undefined;
  const parts: string[] = [];
  if (permissions.network) parts.push("network");
  const fs = rec(permissions.fileSystem);
  if (fs) {
    for (const [access, paths] of Object.entries(fs)) {
      if (Array.isArray(paths) && paths.length > 0) parts.push(`${access}: ${paths.join(", ")}`);
    }
  }
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

export function shownUserText(text: string): string {
  return text.trim() === CODEX_INIT_PROMPT.trim() ? "/init" : text;
}

export function userInputOf(input: unknown): Pick<UserItem, "text" | "images"> {
  const texts: string[] = [];
  const mentions: string[] = [];
  const images: ImageBlock[] = [];
  for (const raw of Array.isArray(input) ? input : []) {
    const part = rec(raw);
    switch (part?.type) {
      case "text":
        texts.push(str(part.text) ?? "");
        break;
      case "image": {
        const image = dataImage(str(part.url));
        if (image) images.push(image);
        break;
      }
      case "localImage":
      case "mention": {
        const path = str(part.path);
        if (path) mentions.push(fileMention(path));
        break;
      }
    }
  }
  const text = shownUserText(texts.join("\n"));
  if (mentions.length === 0) return { text, images };
  return { text: text ? `${text}\n\n${mentions.join(" ")}` : mentions.join(" "), images };
}

function dataImage(url: string | undefined): ImageBlock | null {
  const match = url ? /^data:([^;,]+);base64,(.*)$/s.exec(url) : null;
  return match ? { mediaType: match[1], data: match[2] } : null;
}

export function codexModelsOf(data: unknown): ModelInfo[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap((raw) => {
    const model = rec(raw);
    const value = str(model?.model) ?? str(model?.id);
    if (!model || !value || model.hidden === true) return [];
    const efforts = Array.isArray(model.supportedReasoningEfforts)
      ? model.supportedReasoningEfforts.flatMap((e) => {
          const effort = str(rec(e)?.reasoningEffort);
          return effort ? [effort] : [];
        })
      : [];
    const tiers = Array.isArray(model.serviceTiers) ? model.serviceTiers.map(rec) : [];
    const tierIds = tiers.flatMap((tier) => str(tier?.id) ?? []);
    if (!Array.isArray(model.serviceTiers) && Array.isArray(model.additionalSpeedTiers)) {
      for (const tier of model.additionalSpeedTiers) {
        if (tier === "fast" || tier === "priority") tierIds.push("priority");
      }
    }
    const fast = tiers.find(
      (tier) =>
        tier &&
        (str(tier.name)?.toLowerCase() === "fast" || tier.id === "priority" || tier.id === "fast"),
    );
    const tierId = str(fast?.id);
    return [
      {
        value,
        ...(model.isDefault === true ? { isDefault: true } : {}),
        ...(tierIds.length ? { serviceTiers: tierIds } : {}),
        ...(tierId
          ? {
              fastTier: {
                id: tierId,
                description: str(fast?.description),
                isDefault: model.defaultServiceTier === tierId,
              },
            }
          : {}),
        displayName: str(model.displayName),
        description: str(model.description),
        supportedEffortLevels: efforts,
      },
    ];
  });
}

function limitWindowOf(raw: unknown): CodexLimitWindow | undefined {
  const window = rec(raw);
  const usedPercent = num(window?.usedPercent);
  if (usedPercent === undefined) return undefined;
  return {
    usedPercent,
    ...(num(window?.windowDurationMins) !== undefined
      ? { windowMins: num(window?.windowDurationMins) }
      : {}),
    ...(num(window?.resetsAt) !== undefined ? { resetsAt: num(window?.resetsAt) } : {}),
  };
}

export function rateLimitsOf(raw: unknown): CodexRateLimits | undefined {
  const snapshot = rec(raw);
  const primary = limitWindowOf(snapshot?.primary);
  const secondary = limitWindowOf(snapshot?.secondary);
  if (!primary && !secondary) return undefined;
  const limitId = str(snapshot?.limitId);
  return {
    ...(limitId ? { limitId } : {}),
    ...(primary ? { primary } : {}),
    ...(secondary ? { secondary } : {}),
  };
}

export function mergeRateLimits(
  prev: CodexRateLimits | undefined,
  raw: unknown,
): CodexRateLimits | undefined {
  const next = rateLimitsOf(raw);
  if (!next) return prev;
  if (prev?.limitId && next.limitId && prev.limitId !== next.limitId) return prev;
  const primary = next.primary ?? prev?.primary;
  const secondary = next.secondary ?? prev?.secondary;
  const limitId = prev?.limitId ?? next.limitId;
  return {
    ...(limitId ? { limitId } : {}),
    ...(primary ? { primary } : {}),
    ...(secondary ? { secondary } : {}),
  };
}

export function accountOf(raw: unknown): { type: string } | null {
  const account = rec(raw);
  return account ? { type: str(account.type) ?? "unknown" } : null;
}
