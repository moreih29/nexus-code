import type { AccountInfo, CommandInfo, ImageBlock, ModelInfo, ToolResult } from "../model";
import { clearInterrupt, type Draft } from "../model-draft";
import { pushNotice } from "../notices";
import { type Rec, rec, str } from "../values";
import { appliedEffort, settingsChoice, settingsModel } from "./settings-defaults";
import { usageLimitsOf } from "./usage-limits";

export function applyControlRequest(draft: Draft, message: Rec): void {
  const id = str(message.request_id);
  const request = rec(message.request);
  if (!id || !request || request.subtype !== "can_use_tool") return;
  const m = draft.next;
  if (m.permissions.some((p) => p.requestId === id)) return;
  m.permissions = [
    ...m.permissions,
    {
      requestId: id,
      toolName: str(request.tool_name) ?? "",
      displayName: str(request.display_name),
      input: rec(request.input) ?? {},
      description: str(request.description),
      suggestions: Array.isArray(request.permission_suggestions)
        ? request.permission_suggestions
        : [],
      decisionReason: str(request.decision_reason),
      toolUseId: str(request.tool_use_id),
      agentId: str(request.agent_id),
    },
  ];
}

const QUIET_REQUESTS = new Set([
  "get_context_usage",
  "get_usage",
  "mcp_status",
  "file_suggestions",
  "get_settings",
]);

export function applyControlResponse(
  draft: Draft,
  message: Rec,
  seq: number,
  at: number | undefined,
): void {
  const m = draft.next;
  const response = rec(message.response);
  const id = str(response?.request_id);
  if (!id || !m.outgoing[id]) return;
  const { subtype, request } = m.outgoing[id];
  const { [id]: _done, ...rest } = m.outgoing;
  m.outgoing = rest;
  if (response?.subtype === "error") {
    if (subtype === "interrupt") clearInterrupt(m, id);
    if (QUIET_REQUESTS.has(subtype)) return;
    const error = str(response.error) ?? subtype;
    if (subtype === "set_permission_mode" && request.mode === "bypassPermissions") {
      m.bypassBlocked = error;
    }
    pushNotice(draft, { key: `n${seq}`, code: "error", detail: error, at });
    return;
  }
  const body = rec(response?.response) ?? {};
  switch (subtype) {
    case "initialize": {
      m.init = {
        commands: Array.isArray(body.commands)
          ? (body.commands.filter((c) => rec(c) && str(rec(c)?.name)) as CommandInfo[])
          : [],
        models: Array.isArray(body.models)
          ? (body.models.filter((x) => rec(x) && str(rec(x)?.value)) as ModelInfo[])
          : [],
        remoteControl: body.remote_control_available === true,
        outputStyles: Array.isArray(body.available_output_styles)
          ? body.available_output_styles.filter((s): s is string => typeof s === "string")
          : undefined,
        account: accountOf(rec(body.account)),
      };
      if (typeof body.current_permission_mode === "string") {
        m.permissionMode = m.confirmedPermissionMode = body.current_permission_mode;
      }
      m.version = str(body.claude_code_version) ?? m.version;
      return;
    }
    case "set_permission_mode": {
      const mode = str(body.mode) ?? str(request.mode);
      if (mode) m.permissionMode = m.confirmedPermissionMode = mode;
      return;
    }
    case "set_model":
      m.model = str(request.model) ?? m.model;
      m.chosenModel = str(request.model) ?? m.chosenModel;
      return;
    case "apply_flag_settings": {
      const effort = str(rec(request.settings)?.effortLevel);
      if (effort) m.effort = effort;
      return;
    }
    case "get_settings":
      m.model ??= settingsModel(body);
      m.chosenModel ??= settingsChoice(body);
      m.effort ??= appliedEffort(body);
      return;
    case "get_context_usage":
      m.contextUsage = body;
      return;
    case "get_usage": {
      if (!m.usage || usageLimitsOf(body).length > 0) m.usage = body;
      return;
    }
    case "mcp_status":
      m.mcp = Array.isArray(body.mcpServers)
        ? body.mcpServers.flatMap((raw) => {
            const server = rec(raw);
            const name = str(server?.name);
            if (!server || !name) return [];
            return [
              {
                name,
                status: str(server.status) ?? "",
                scope: str(server.scope),
                transport: str(server.transport),
              },
            ];
          })
        : [];
      return;
    case "remote_control":
      m.remoteControl =
        request.enabled === true
          ? { enabled: true, sessionUrl: str(body.session_url) }
          : { enabled: false };
      return;
  }
}

function accountOf(account: Rec | null): AccountInfo | undefined {
  if (!account) return undefined;
  const info: AccountInfo = {
    email: str(account.email),
    organization: str(account.organization),
    subscription: str(account.subscriptionType),
    provider: str(account.apiProvider),
  };
  return Object.values(info).some(Boolean) ? info : undefined;
}

export function userContent(content: unknown): { text: string; images: ImageBlock[] } {
  if (typeof content === "string") return { text: content, images: [] };
  const texts: string[] = [];
  const images: ImageBlock[] = [];
  if (Array.isArray(content)) {
    for (const raw of content) {
      const block = rec(raw);
      if (block?.type === "text") texts.push(str(block.text) ?? "");
      else if (block?.type === "image") {
        const image = imageBlock(block);
        if (image) images.push(image);
      }
    }
  }
  return { text: texts.join("\n"), images };
}

function imageBlock(block: Rec): ImageBlock | null {
  const source = rec(block.source);
  const data = str(source?.data);
  if (source?.type !== "base64" || !data) return null;
  return { mediaType: str(source.media_type) ?? "image/png", data };
}

export function toolResult(block: Rec, structured: unknown): ToolResult {
  const isError = block.is_error === true;
  const content = block.content;
  const images: ImageBlock[] = [];
  let text = "";
  if (typeof content === "string") text = content;
  else if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const raw of content) {
      const part = rec(raw);
      if (part?.type === "text") parts.push(str(part.text) ?? "");
      else if (part?.type === "image") {
        const image = imageBlock(part);
        if (image) images.push(image);
      }
    }
    text = parts.join("\n");
  }
  return { text, isError, ...(structured !== undefined ? { structured } : {}), images };
}
