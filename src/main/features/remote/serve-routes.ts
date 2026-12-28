import {
  type AgentSender,
  RpcErrorCode,
  type RpcParams,
} from "../../../../packages/remote-protocol/src";
import { InstructionTextSchema } from "../../../shared/chat/instructions";
import type { RelaySender } from "../../../shared/chat/relay";
import type { CliServices } from "../cli/context";
import type { openerOf } from "../cli/sender";
import type { Attachments } from "./attachments";
import type { ConsentControls } from "./consents";
import type { FileWrites } from "./file-writes";
import type { NoteIntake } from "./note-intake";
import { boundedNoteResult, findNote, noteTranscript, type PhotoQuota, readNote } from "./notes";
import { RpcFailure } from "./room";
import { routeMore } from "./serve-routes-more";
import { fitsAsResult, tabOf, unavailable, workspaceOf } from "./serving/common";
import { changeAgentView, changeLayout, readAgentView, readLayout } from "./serving/layout";
import { reorderSessions, serveSessionsList } from "./serving/sessions";
import { holdReceipts } from "./serving/sessions-read";
import type { RemoteServeOptions, RemoteServeRequest } from "./serving/types";
import type { Uploads } from "./uploads";

export interface Route {
  readonly s: CliServices;
  readonly request: RemoteServeRequest;
  readonly from: string;
  readonly watches: RemoteServeOptions;
  readonly controls: ConsentControls;
  readonly relay: RelaySender | undefined;
  readonly openedBy: ReturnType<typeof openerOf>;
  readonly expectedMode: string | undefined;
  readonly attachments: Attachments;
  readonly uploads: Uploads;
  readonly fileWrites: FileWrites;
  readonly photoQuota: PhotoQuota;
  readonly noteIntake: NoteIntake;
  readonly searching: Map<string, number>;
  readonly by: AgentSender | undefined;
  readonly checkCurrent: () => void;
  readonly params: unknown;
}

export async function route(route: Route) {
  const { s, request, from, watches, controls, relay, openedBy, checkCurrent, params } = route;
  const { git } = watches;
  const { method } = request;
  switch (request.method) {
    case "sessions.list":
      return serveSessionsList(
        s,
        git,
        watches.notes,
        from,
        controls,
        request.id,
        watches.deviceSchema?.(from),
      );
    case "sessions.reorder":
      checkCurrent();
      return reorderSessions(s, params as RpcParams<"sessions.reorder">);
    case "sessions.markSeen": {
      checkCurrent();
      const receipt = params as RpcParams<"sessions.markSeen">;
      const held = holdReceipts(s, receipt.seen);
      try {
        const result = await s.ui("sessions.markSeen", receipt);
        held.taken();
        return result;
      } catch (error) {
        held.failed();
        return unavailable(error);
      }
    }
    case "notes.read":
      return readNote(s, request.params as RpcParams<"notes.read">);
    case "notes.transcript":
      return noteTranscript(s, request.params as RpcParams<"notes.transcript">);
    case "settings.instructions": {
      const { workspaceId, agent, profileId } = params as RpcParams<"settings.instructions">;
      if (!workspaceOf(s, workspaceId))
        throw new RpcFailure(RpcErrorCode.NotFound, "no such workspace");
      return s
        .ui("settings.instructions", { workspaceId, agent, ...(profileId ? { profileId } : {}) })
        .catch(unavailable);
    }
    case "settings.instructions.set": {
      const edit = params as RpcParams<"settings.instructions.set">;
      const { workspaceId, text } = edit;
      if (!workspaceOf(s, workspaceId))
        throw new RpcFailure(RpcErrorCode.NotFound, "no such workspace");
      const scope =
        edit.layer === "profile"
          ? { kind: "profile" as const, id: edit.profileId }
          : edit.layer === "all"
            ? { kind: "all" as const }
            : edit.layer === "workspace"
              ? { kind: "workspace" as const, id: workspaceId }
              : { kind: "agent" as const, agent: edit.layer };
      return s.ui("settings.instructions.set", { scope, text }).catch(unavailable);
    }
    case "notes.speakers": {
      const { workspaceId, note, recording, change } = params as RpcParams<"notes.speakers">;
      const { id } = await findNote(s, workspaceId, note);
      const result = await s
        .ui("note.speakers", { workspaceId, noteId: id, recording, change }, 5 * 60_000)
        .catch(unavailable);
      return { noteId: id, ...result };
    }
    case "notes.voiceSuggestions.list":
    case "notes.voiceSuggestions.change": {
      const { workspaceId, note, recording } = params as RpcParams<"notes.voiceSuggestions.list">;
      const { id } = await findNote(s, workspaceId, note);
      const action =
        method === "notes.voiceSuggestions.change"
          ? (params as RpcParams<"notes.voiceSuggestions.change">).action
          : { op: "list" as const };
      const result = await s
        .ui("note.voiceSuggestions", { workspaceId, noteId: id, recording, action }, 5 * 60_000)
        .catch(unavailable);
      return boundedNoteResult({ noteId: id, ...result });
    }
    case "notes.voiceNames.list":
      return boundedNoteResult(
        await s.ui("note.voiceNames", { action: { op: "list" } }).catch(unavailable),
      );
    case "notes.voiceNames.delete": {
      const { workspaceId, name } = params as RpcParams<"notes.voiceNames.delete">;
      if (!workspaceOf(s, workspaceId))
        throw new RpcFailure(RpcErrorCode.NotFound, "no such workspace");
      await s.ui("note.voiceNames", { action: { op: "delete", name } }).catch(unavailable);
      return {};
    }
    case "browser.permissions": {
      const { workspaceId } = params as RpcParams<"browser.permissions">;
      if (!workspaceOf(s, workspaceId))
        throw new RpcFailure(RpcErrorCode.NotFound, "no such workspace");
      const reply = await s.ui("browser.permissions", { workspaceId }).catch(unavailable);
      if (!fitsAsResult(reply))
        throw new RpcFailure(
          RpcErrorCode.Unavailable,
          "browser permission settings exceed one frame",
        );
      return reply;
    }
    case "browser.devtools": {
      const { workspaceId, tabId } = params as RpcParams<"browser.devtools">;
      await tabOf(s, workspaceId, tabId, ["browser"]);
      return s.ui("browser.devtools", { workspaceId, tabId }).catch(unavailable);
    }
    case "layout.get":
      return readLayout(s, (params as RpcParams<"layout.get">).workspaceId);
    case "layout.change":
      return changeLayout(s, params as RpcParams<"layout.change">, controls.terminal);
    case "agentView.get":
      return readAgentView(s);
    case "agentView.change":
      return changeAgentView(s, params as RpcParams<"agentView.change">, watches.files?.fs);
    case "worktree.new": {
      const { workspaceId, name, prompt, show, start } =
        request.params as RpcParams<"worktree.new">;
      const base = workspaceOf(s, workspaceId);
      if (!base || base.task)
        throw new RpcFailure(RpcErrorCode.InvalidParams, "choose the worktree's parent workspace");
      if (start && "command" in start && start.command && !controls.terminal)
        throw new RpcFailure(
          RpcErrorCode.Forbidden,
          "a worktree command requires terminal control",
        );
      const created = await s
        .ui(
          "task.create",
          {
            parentId: workspaceId,
            name,
            prompt,
            show,
            ...(start ? { start } : {}),
            ...(relay && prompt.trim() ? { from: relay } : {}),
            ...(openedBy ? { openedBy } : {}),
          },
          5 * 60_000,
        )
        .catch(unavailable);
      if (
        created.tabId &&
        "command" in created.start &&
        created.start.command.trim() &&
        prompt.trim()
      )
        s.startedAgents.mark(
          { workspaceId: created.workspaceId, tabId: created.tabId },
          s.clock.now(),
        );
      return created;
    }
    case "worktree.remove": {
      const { workspaceId, force, deleteBranch } = request.params as RpcParams<"worktree.remove">;
      if (!workspaceOf(s, workspaceId)?.task)
        throw new RpcFailure(RpcErrorCode.InvalidParams, "choose a worktree");
      if (!(watches.controls?.() ?? controls).terminal) {
        const { tabs } = await s.ui("tabs.list", { workspaceId }).catch(unavailable);
        if (
          s.hasRunningTerminals?.(workspaceId) ||
          tabs.some((tab) => tab.type === "terminal" && !tab.dead && !tab.unstarted)
        ) {
          throw new RpcFailure(
            RpcErrorCode.Forbidden,
            "removing a worktree with running terminals requires terminal control",
          );
        }
      }
      return s
        .ui("task.remove", { taskId: workspaceId, force, deleteBranch }, 5 * 60_000)
        .then(() => ({}), unavailable);
    }
    case "chat.entryItem": {
      const entry = request.params as RpcParams<"chat.entryItem">;
      const { workspaceId, tabId, i } = entry;
      await tabOf(s, workspaceId, tabId, ["claude", "codex"]);
      return s.ui("chat.entryItem", { workspaceId, tabId, i }).catch(unavailable);
    }
    case "chat.instructions.set": {
      const { workspaceId, tabId, text } = request.params as RpcParams<"chat.instructions.set">;
      if (!InstructionTextSchema.safeParse(text).success)
        throw new RpcFailure(RpcErrorCode.InvalidParams, "invalid session instruction text");
      await tabOf(s, workspaceId, tabId, ["claude", "codex"]);
      checkCurrent();
      const { instructions } = await s
        .ui("chat.instructions", { workspaceId, tabId, text })
        .catch(unavailable);
      return { instructions };
    }
    case "chat.instructions": {
      const { workspaceId, tabId } = request.params as RpcParams<"chat.instructions">;
      await tabOf(s, workspaceId, tabId, ["claude", "codex"]);
      return s.ui("chat.instructions", { workspaceId, tabId }).catch(unavailable);
    }
    default:
      return routeMore(route);
  }
}
