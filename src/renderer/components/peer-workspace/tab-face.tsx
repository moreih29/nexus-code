import type { TFunction } from "i18next";
import type { ReactNode } from "react";
import type { RemoteSession } from "../../../../packages/remote-protocol/src/rpc";
import { sessionParentName } from "../../services/agent-sessions/model";
import { remoteTitle } from "../../services/remote/display-name";
import { sessionGoalView } from "../../services/remote/goal";
import type { PeerDiffTab, PeerFileTab, PeerSessionTab } from "../../state/stores/peer-workspace";
import { ProfileMark } from "../agent-profiles/tab-profile";
import { peerProfileName } from "../agent-view/remote-profile-chip";
import { RemoteStateGlyph } from "../agent-view/remote-session-row";
import { GoalBadge } from "../chat/goal-bar";
import { formatDiffRefPair } from "../editor/format-diff-refs";
import { withParentHint } from "../workspace/tabs/parent-hint";
import { TabFace } from "../workspace/tabs/tab-face";
import { TabFileIcon, TabTypeIcon } from "../workspace/tabs/tab-icons";

export interface PeerTabFace {
  readonly icon: ReactNode;
  readonly name: string;
  readonly suffix?: string;
  readonly face: ReactNode;
}

const DEFAULT_TITLES = {
  terminal: "terminal.default_title",
  claude: "chat.tab_title",
  codex: "chat.codex.tab_title",
} as const;

export function peerSessionFace(
  t: TFunction,
  tab: PeerSessionTab,
  sessions: readonly RemoteSession[] | undefined,
): PeerTabFace {
  const { target, gone } = tab;
  const { kind } = target;
  const session = sessions?.find(({ tabId }) => tabId === target.tabId);
  const opener = session?.openedBy;
  const parentTab =
    opener && !opener.device
      ? sessions?.find(({ tabId }) => tabId === opener.tabId)?.title
      : undefined;
  const name = remoteTitle(target.title) || t(DEFAULT_TITLES[kind]);
  const suffix = gone ? t("peerWorkspace.sessionGone") : undefined;
  const icon = <TabTypeIcon type={kind} />;
  const choosesProfile = sessions?.some(({ profile }) => profile && profile !== "default");
  const { profile } = target;
  const goal = session?.goal;
  return {
    icon,
    name,
    suffix,
    face: (
      <TabFace
        icon={icon}
        glyph={!gone && <RemoteStateGlyph target={target} />}
        name={name}
        suffix={suffix}
        title={withParentHint(
          t,
          name,
          opener &&
            sessionParentName({ ...opener, kind: opener.kind ?? "tab" }, remoteTitle(parentTab)),
          opener?.device,
        )}
        marks={
          kind !== "terminal" &&
          !gone && (
            <>
              {goal && (
                <GoalBadge
                  tab={{
                    goal: sessionGoalView(goal, kind),
                    running: goal.running,
                    startedAt: goal.startedAt,
                  }}
                />
              )}
              {profile && choosesProfile && <ProfileMark name={peerProfileName(profile, t)} />}
            </>
          )
        }
      />
    ),
  };
}

export function peerPlainFace(type: "git.commit" | "note", name: string): PeerTabFace {
  const icon = <TabTypeIcon type={type} />;
  return { icon, name, face: <TabFace icon={icon} name={name} title={name} /> };
}

export function peerPathFace(
  tab: PeerFileTab | PeerDiffTab,
  name: string,
  notes: readonly (string | null)[],
  color: string | undefined,
): PeerTabFace {
  const icon =
    tab.type === "peer.diff" ? <TabTypeIcon type="editor.diff" /> : <TabFileIcon name={name} />;
  const refs =
    tab.type === "peer.diff"
      ? tab.side === "staged"
        ? formatDiffRefPair("HEAD", "INDEX")
        : formatDiffRefPair("INDEX", "WORKING")
      : null;
  const suffix = [...notes, refs].filter(Boolean).join(" · ") || undefined;
  return {
    icon,
    name,
    suffix,
    face: <TabFace icon={icon} name={name} suffix={suffix} title={tab.path} color={color} />,
  };
}
