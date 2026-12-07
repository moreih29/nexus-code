import i18next from "i18next";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ChatCommand,
  ChatPanel,
  ChatSettings,
} from "../../../../packages/remote-protocol/src";
import type { ComposerController } from "../../components/chat/composer-draft";
import { showToast } from "../../components/ui/toast";
import { ipcCallResult } from "../../ipc/client";
import { copyText } from "../../utils/clipboard";
import {
  type AppCommand,
  copyIndex,
  nthAnswer,
  RESTART_AFTER,
  terminalCommandOf,
} from "../chat/app-commands";
import type { ChatModel, CommandInfo } from "../chat/model";
import { type ChatTabState, type CommandCard, emptyTabState, type RevealPart } from "../chat/store";
import { hereCommandOf, hereCommandsOf, hereLinkOf, inTerminalLineOf } from "./here-commands";
import { sentToPeerChat } from "./peer-chat-sent";

import {
  answerInCard,
  answerOf,
  CARD_AFTER_MS,
  type PeerChatRef,
  type PeerComposerDeps,
  type PeerFolders,
  peerComposerController,
} from "./peer-composer-controller";
import {
  commandInfosOf,
  commandOf,
  describe,
  type HereCommandDeps,
  heldQueueOf,
  helpText,
  NO_COMMANDS,
  withSettings,
} from "./peer-composer-parts";

export interface PeerComposer {
  controller: ComposerController;
  state: ChatTabState;
  commands: CommandInfo[];
  onCommand: (text: string) => boolean;
  card: CommandCard | undefined;
  closeCard: () => void;
}

export function usePeerComposer({
  ref,
  agent,
  model,
  panel,
  active,
  filesRefused,
  onError,
  folders,
  here,
  paneCommands = NO_COMMANDS,
  onOpened,
  submissionContext,
}: {
  ref: PeerChatRef;
  agent: "claude" | "codex";
  model: ChatModel;
  folders?: PeerFolders;
  panel?: ChatPanel | null;
  active: boolean;
  filesRefused: string;
  onError: (message: string) => void;
  here?: HereCommandDeps;
  paneCommands?: readonly AppCommand[];
  onOpened?: (tabId: string, draft?: string) => void;
  submissionContext?: PeerComposerDeps["submissionContext"];
}): PeerComposer {
  const { deviceId, workspaceId, tabId } = ref;
  const [settings, setSettings] = useState<ChatSettings | null>(null);
  const [commands, setCommands] = useState<ChatCommand[]>([]);
  const [reveal, setReveal] = useState<{ part: RevealPart; seq: number } | undefined>();
  const runsWith = `${model.model}|${model.effort}|${model.permissionMode}|${model.process}`;

  // biome-ignore lint/correctness/useExhaustiveDependencies: asked again as what it runs with changes
  useEffect(() => {
    if (!active) return;
    let live = true;
    void ipcCallResult("remote", "peerChatSettings", { deviceId, workspaceId, tabId }).then(
      (result) => {
        if (live && result.ok) setSettings(result.value);
      },
    );
    return () => {
      live = false;
    };
  }, [deviceId, workspaceId, tabId, active, runsWith]);

  const codexThread = agent === "codex" ? model.sessionId : undefined;
  const codexProcess = agent === "codex" ? model.process : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a Codex restart or profile move changes its capabilities
  useEffect(() => {
    if (!active) return;
    let live = true;
    void ipcCallResult("remote", "peerChatCommands", { deviceId, workspaceId, tabId }).then(
      (result) => {
        if (live && result.ok) setCommands(result.value.commands);
      },
    );
    return () => {
      live = false;
    };
  }, [deviceId, workspaceId, tabId, active, codexThread, codexProcess]);

  const [held] = useState<{
    settings: ChatSettings | null;
    onError: (message: string) => void;
    can: ChatPanel["can"];
    queued: ChatPanel["held"];
    folders: PeerFolders | undefined;
    here: HereCommandDeps | undefined;
    onOpened: ((tabId: string, draft?: string) => void) | undefined;
    submissionContext: PeerComposerDeps["submissionContext"];
  }>({
    settings: null,
    onError,
    can: undefined,
    queued: undefined,
    folders,
    here,
    onOpened,
    submissionContext,
  });
  held.settings = settings;
  held.onError = onError;
  held.can = panel?.can;
  held.queued = panel?.held;
  held.folders = folders;
  held.here = here;
  held.onOpened = onOpened;
  held.submissionContext = submissionContext;
  const controller = useMemo(
    () =>
      peerComposerController({
        ref: { deviceId, workspaceId, tabId },
        agent,
        settings: () => held.settings,
        onSettings: setSettings,
        filesRefused,
        onError: (message) => held.onError(message),
        onRevealed: (seq) => setReveal((now) => (now?.seq === seq ? undefined : now)),
        can: () => held.can,
        held: () => held.queued,
        folders: () => held.folders,
        submissionContext: () => held.submissionContext?.() ?? { baseline: 0 },
      }),
    [deviceId, workspaceId, tabId, agent, filesRefused, held],
  );

  const [card, setCard] = useState<CommandCard | undefined>();
  const cards = useRef(0);
  const closeCard = useCallback(() => setCard(undefined), []);

  const terminal = Boolean(here?.terminal);
  const hereCommands = useMemo(
    () => hereCommandsOf(agent, commands, terminal),
    [agent, commands, terminal],
  );
  const runHere = useCallback(
    (name: string, args: string, title: string, deps: HereCommandDeps) => {
      const t = i18next.t.bind(i18next);
      const link = hereLinkOf(name);
      if (link) {
        deps.openUrl(link);
        return;
      }
      if (terminalCommandOf(name, args) && deps.terminal) {
        const line = inTerminalLineOf(name, args);
        if (line === null) {
          showToast({ kind: "warning", message: t("agentView.remote.terminalArgument") });
          return;
        }
        deps.terminal.run(line);
        const restart = deps.terminal.restart;
        cards.current += 1;
        const id = `peer-card-${cards.current}`;
        setCard({
          id,
          title,
          text: t("chat.commands.in_terminal", { command: line }),
          ...(RESTART_AFTER.has(name) && restart
            ? {
                sections: [
                  {
                    title: t("chat.commands.restart_after"),
                    empty: "",
                    rows: [
                      {
                        id: "restart",
                        label: t("chat.commands.restart_hint"),
                        actions: [
                          {
                            label: t("chat.commands.restart"),
                            run: () => {
                              setCard((now) => (now?.id === id ? undefined : now));
                              restart();
                            },
                          },
                        ],
                      },
                    ],
                  },
                ],
              }
            : {}),
        });
        return;
      }
      switch (name) {
        case "copy": {
          const n = copyIndex(args);
          const answer = n === null ? null : nthAnswer(deps.items(), n);
          if (answer === null) {
            showToast({ kind: "warning", message: t("chat.commands.copy_none") });
            return;
          }
          copyText(answer);
          showToast({ kind: "info", message: t("chat.commands.copied") });
          return;
        }
        case "diff": {
          const shown = deps.showChanges();
          if (!shown) return;
          cards.current += 1;
          setCard({ id: `peer-card-${cards.current}`, title, ...shown });
          return;
        }
        case "exit":
          deps.exit?.();
          return;
        case "status": {
          if (!deps.status) return;
          cards.current += 1;
          setCard({ id: `peer-card-${cards.current}`, title, text: deps.status() });
          return;
        }
        case "help":
          cards.current += 1;
          setCard({
            id: `peer-card-${cards.current}`,
            title,
            text: helpText(
              agent,
              commands,
              hereCommands.map((c) => c.name),
            ),
          });
          return;
      }
    },
    [agent, commands, hereCommands],
  );

  const onCommand = useCallback(
    (text: string): boolean => {
      const ran = held.here
        ? hereCommandOf(agent, commands, text, Boolean(held.here.terminal))
        : null;
      if (ran && held.here) {
        runHere(ran.name, ran.args, text.trim(), held.here);
        return true;
      }
      const found = commandOf(commands, text, agent);
      if (!found) return false;
      if (found.kind === "command") {
        cards.current += 1;
        const id = `peer-card-${cards.current}`;
        const title = text.trim();
        const fill = (next: CommandCard | undefined) =>
          setCard((now) => (now === undefined || now.id === id ? next : now));
        let waited = false;
        const timer = setTimeout(() => {
          waited = true;
          setCard({ id, title, loading: true });
        }, CARD_AFTER_MS);
        void answerOf(
          sentToPeerChat({ deviceId, workspaceId, tabId }, () =>
            ipcCallResult("remote", "peerChatCommand", {
              deviceId,
              workspaceId,
              tabId,
              name: found.name,
              ...(found.args ? { args: found.args } : {}),
            }),
          ),
        ).then(
          (said) => {
            clearTimeout(timer);
            if (said.tabId) {
              held.onOpened?.(said.tabId, found.name === "fork" ? found.args : undefined);
            }
            const message = said.message;
            if (message && (said.card ?? answerInCard(message, waited))) {
              fill({ id, title, text: message });
              return;
            }
            if (waited) fill(undefined);
            if (message) showToast({ kind: "info", message });
          },
          (error: Error) => {
            clearTimeout(timer);
            if (waited) fill({ id, title, error: error.message });
            else onError(error.message);
          },
        );
        return true;
      }
      if (found.value === undefined) {
        if (found.sets !== "permissionMode") {
          setReveal((now) => ({ part: found.sets as RevealPart, seq: (now?.seq ?? 0) + 1 }));
        }
        return true;
      }
      void answerOf(
        ipcCallResult("remote", "peerChatConfigure", {
          deviceId,
          workspaceId,
          tabId,
          [found.sets]: found.value,
        }),
      ).then(setSettings, (error: Error) => onError(error.message));
      return true;
    },
    [agent, commands, deviceId, workspaceId, tabId, onError, held, runHere],
  );

  const queue = useMemo(() => heldQueueOf(panel?.held), [panel?.held]);
  const state = useMemo<ChatTabState>(
    () => ({
      ...emptyTabState(),
      phase: "ready",
      model: withSettings(model, settings),
      queue,
      ...(reveal ? { reveal } : {}),
    }),
    [model, settings, reveal, queue],
  );
  const infos = useMemo(
    () => [
      ...commandInfosOf(commands),
      ...(here
        ? hereCommands.map((c) => ({
            name: c.name,
            description: describe(agent, c.name),
            ...(c.argumentHint ? { argumentHint: c.argumentHint } : {}),
          }))
        : []),
      ...paneCommands
        .filter((c) => !commands.some((listed) => listed.name === c.name))
        .map((c) => ({
          name: c.name,
          description: describe(agent, c.name),
          ...(c.argumentHint ? { argumentHint: c.argumentHint } : {}),
        })),
    ],
    [agent, commands, hereCommands, here, paneCommands],
  );
  return { controller, state, commands: infos, onCommand, card, closeCard };
}
