import type { CliSplitSide } from "../../../../shared/cli/ui";
import { CliUsageError, exactArgs } from "../args";
import { CliError, mayChange, resolveWorkspace } from "../context";
import { workspaceFile } from "../paths";
import { type CliCommand, output } from "../registry";
import { DEVICE_FLAG, deviceFlag, deviceRef, resolveDevice } from "../remote";
import { WORKSPACE_FLAG } from "./flags";
import { evenRatios, SIDES, share } from "./layout";
import type { GroupInfo } from "./layout-support";

import {
  describeView,
  GROUPING_NAME,
  GROUPINGS,
  KEY_FLAG,
  ownValue,
  PANEL_HELP,
  percent,
  resolvePanel,
  SESSION_HELP,
  tabArgs,
  VIEW_NAME,
  VIEWS,
  viewJson,
  viewOf,
  viewTarget,
  writeView,
} from "./view-support";

const viewShow: CliCommand = {
  path: ["view"],
  summary: "Show which view the window shows, or switch to the agent view or the workspaces",
  args: "[agents|workspaces]",
  details:
    "With no argument, tells the view shown. With one, shows that view, as the title bar's\n" +
    "toggle does; the keyboard goes to what is in front there.",
  flags: { device: DEVICE_FLAG },
  async run(ctx, { positionals, flags }) {
    const [word, ...rest] = positionals;
    if (rest.length > 0) throw new CliUsageError("give agents or workspaces");
    if (word === undefined) {
      const view = await viewOf(ctx, flags);
      return output(`The window shows ${VIEW_NAME[view.view]}.`, { view: view.view });
    }
    const target = ownValue(VIEWS, word.toLowerCase());
    if (!target) throw new CliUsageError(`the view is agents or workspaces, not "${word}"`);
    await writeView(ctx, flags, await resolveDevice(ctx, deviceFlag(flags)), {
      op: "show",
      view: target,
    });
    return output(`Showing ${VIEW_NAME[target]}.`, { view: target });
  },
};

const viewLayout: CliCommand = {
  path: ["view", "layout"],
  summary: "Show the agent view's panels and the tabs each holds",
  details:
    'Panels are numbered as other view commands take them. "*" marks the tab each panel\n' +
    "shows. The workspace follows each local tab, and the device follows each remote tab.",
  flags: { device: DEVICE_FLAG },
  async run(ctx, { positionals, flags }) {
    exactArgs(positionals);
    const view = await viewOf(ctx, flags);
    const tabs = new Map([...view.agents, ...view.held].map((tab) => [tab.key, tab]));
    return output(describeView(ctx, view, tabs).join("\n"), viewJson(view, tabs));
  },
};

const viewOpen: CliCommand = {
  path: ["view", "open"],
  summary: "Show a session in the agent view, and the agent view",
  args: "<session|--key KEY>",
  details:
    "Brings it to the front of the panel holding it, else adds it to --panel or the active\n" +
    `panel, which becomes the active one.\n${SESSION_HELP}\n${PANEL_HELP}`,
  flags: {
    device: DEVICE_FLAG,
    panel: { type: "string", value: "PANEL", description: "Add it to this panel" },
    workspace: WORKSPACE_FLAG,
    key: KEY_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const [selector] = tabArgs(positionals, flags);
    const view = await viewOf(ctx, flags);
    const tab = await viewTarget(ctx, view, selector, flags);
    const panel =
      flags.panel === undefined ? undefined : resolvePanel(ctx, view, flags.panel as string);
    const { panelId } = await writeView(
      ctx,
      flags,
      view.device,
      {
        op: "place",
        tab: tab.ref,
        ...(panel ? { panelId: panel.id } : {}),
        show: true,
      },
      "workspaceId" in tab.ref ? tab.ref.workspaceId : undefined,
    );
    return output(`Showing ${tab.title} in the agent view.`, {
      ...tab.json,
      panelId,
    });
  },
};

const viewOpenFile: CliCommand = {
  path: ["view", "open-file"],
  summary: "Open a workspace file in an agent view panel",
  args: "<file>",
  details: `Uses the same path rules as nexus open. Opens in the active panel unless --panel is given.\n${PANEL_HELP}`,
  flags: {
    device: DEVICE_FLAG,
    panel: { type: "string", value: "PANEL", description: "Open the file in this panel" },
    workspace: WORKSPACE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const [input] = exactArgs(positionals, "file") as [string];
    const device = await resolveDevice(ctx, deviceFlag(flags));
    if (device) {
      const panelId =
        typeof flags.panel === "string"
          ? resolvePanel(ctx, await viewOf(ctx, flags), flags.panel).id
          : undefined;
      const opened = await writeView(ctx, flags, device, {
        op: "openFile",
        path: input,
        ...(panelId ? { panelId } : {}),
      });
      return output(`Opened ${input} in the agent view on "${device.name}".`, {
        path: input,
        device: deviceRef(device),
        ...opened,
      });
    }
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const { relPath, filePath } = workspaceFile(ctx, workspace, input);
    const kind = await ctx.services.stat(workspace.id, relPath);
    if (kind === null) throw new CliError(`no such file: ${relPath}`);
    if (kind === "dir") throw new CliError(`${relPath} is a folder`);
    const panelId =
      typeof flags.panel === "string"
        ? resolvePanel(ctx, await viewOf(ctx, flags), flags.panel).id
        : undefined;
    await mayChange(ctx, workspace, { kind: "open", detail: relPath });
    const opened = await ctx.services.ui("agentView.openFile", {
      workspaceId: workspace.id,
      filePath,
      ...(panelId !== undefined ? { panelId } : {}),
    });
    return output(`Opened ${relPath} in the agent view.`, {
      workspaceId: workspace.id,
      path: relPath,
      ...opened,
    });
  },
};

const WHERE: Record<CliSplitSide, string> = {
  left: "left of",
  right: "right of",
  up: "above",
  down: "below",
};

const viewSplit: CliCommand = {
  path: ["view", "split"],
  summary: "Move a session into a new panel beside its panel, or beside another",
  args: "<session|--key KEY> <left|right|up|down>",
  details:
    "Splits the panel holding the session, or the active one if none does, unless --of\n" +
    "names another. The active panel stays as it was.\n" +
    `${SESSION_HELP}\n${PANEL_HELP}`,
  flags: {
    device: DEVICE_FLAG,
    of: { type: "string", value: "PANEL", description: "Split this panel instead" },
    workspace: WORKSPACE_FLAG,
    key: KEY_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const [selector, sideWord] = tabArgs(positionals, flags, "side") as [string, string];
    const side = SIDES[sideWord.toLowerCase()];
    if (!side) throw new CliUsageError(`the side is left, right, up or down, not "${sideWord}"`);
    const view = await viewOf(ctx, flags);
    const tab = await viewTarget(ctx, view, selector, flags);
    const of =
      flags.of !== undefined
        ? resolvePanel(ctx, view, flags.of as string)
        : (view.panels.find((p) => p.tabIds.includes(tab.key)) ??
          (view.panels.find((p) => p.id === view.activePanelId) as GroupInfo));
    const { panelId } = await writeView(
      ctx,
      flags,
      view.device,
      {
        op: "place",
        tab: tab.ref,
        panelId: of.id,
        side,
        show: false,
      },
      "workspaceId" in tab.ref ? tab.ref.workspaceId : undefined,
    );
    return output(`Moved ${tab.title} into a new panel ${WHERE[side]} panel ${of.number}.`, {
      ...tab.json,
      panelId,
    });
  },
};

const viewMove: CliCommand = {
  path: ["view", "move"],
  summary: "Move a session into another panel, or to another place in its own",
  args: "<session|--key KEY> <panel>",
  details:
    "--at puts it at that place among the panel's sessions, counting from 1. The active\n" +
    `panel stays as it was.\n${SESSION_HELP}\n${PANEL_HELP}`,
  flags: {
    device: DEVICE_FLAG,
    at: { type: "number", value: "N", description: "Put it at place N of the panel's sessions" },
    workspace: WORKSPACE_FLAG,
    key: KEY_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const [selector, panelSelector] = tabArgs(positionals, flags, "panel") as [string, string];
    const at = flags.at as number | undefined;
    if (at !== undefined && at < 1) throw new CliUsageError("--at counts from 1");
    const view = await viewOf(ctx, flags);
    const tab = await viewTarget(ctx, view, selector, flags);
    const panel = resolvePanel(ctx, view, panelSelector);
    const key = tab.key;
    if (panel.tabIds.includes(key) && at === undefined) {
      throw new CliError(
        `${tab.title} is already in panel ${panel.number}; --at moves it within it`,
      );
    }
    await writeView(
      ctx,
      flags,
      view.device,
      {
        op: "place",
        tab: tab.ref,
        panelId: panel.id,
        ...(at === undefined ? {} : { index: at - 1 }),
        show: false,
      },
      "workspaceId" in tab.ref ? tab.ref.workspaceId : undefined,
    );
    return output(
      `Moved ${tab.title} to panel ${panel.number}${at === undefined ? "" : `, place ${at}`}.`,
      { ...tab.json, panelId: panel.id },
    );
  },
};

const viewRemove: CliCommand = {
  path: ["view", "remove"],
  summary: "Take a session out of the agent view; its tab stays in its workspace",
  args: "<session|--key KEY>",
  details: `A panel left empty closes, unless it is the only one.\n${SESSION_HELP}`,
  flags: {
    device: DEVICE_FLAG,
    workspace: WORKSPACE_FLAG,
    key: KEY_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const [selector] = tabArgs(positionals, flags);
    const view = await viewOf(ctx, flags);
    const tab = await viewTarget(ctx, view, selector, flags);
    if (!view.panels.some((p) => p.tabIds.includes(tab.key))) {
      throw new CliError(`${tab.title} is not in the agent view`);
    }
    await writeView(
      ctx,
      flags,
      view.device,
      { op: "remove", tab: tab.ref },
      "workspaceId" in tab.ref ? tab.ref.workspaceId : undefined,
    );
    return output(`Took ${tab.title} out of the agent view.`, {
      ...tab.json,
    });
  },
};

const viewClose: CliCommand = {
  path: ["view", "close"],
  summary: "Close a panel of the agent view; its sessions' tabs stay in their workspaces",
  args: "<panel>",
  details: `The only panel left is emptied instead.\n${PANEL_HELP}`,
  flags: { device: DEVICE_FLAG },
  async run(ctx, { positionals, flags }) {
    const [selector] = exactArgs(positionals, "panel") as [string];
    const view = await viewOf(ctx, flags);
    const panel = resolvePanel(ctx, view, selector);
    const { removed = 0 } = await writeView(ctx, flags, view.device, {
      op: "close",
      panelId: panel.id,
    });
    return output(
      `Closed panel ${panel.number}; ${removed} session${removed === 1 ? "" : "s"} left the agent view.`,
      { panelId: panel.id, removed },
    );
  },
};

const viewResize: CliCommand = {
  path: ["view", "resize"],
  summary: "Set the share of the space a panel takes beside its neighbor",
  args: "<panel> <percent>",
  details:
    "Sets the panel's share of the split it is in, the innermost one by default; --width\n" +
    `or --height picks the innermost split side by side, or one above the other.\n${PANEL_HELP}`,
  flags: {
    device: DEVICE_FLAG,
    width: { type: "boolean", description: "The split it shares the width in" },
    height: { type: "boolean", description: "The split it shares the height in" },
  },
  async run(ctx, { positionals, flags }) {
    const [selector, size] = exactArgs(positionals, "panel", "percent") as [string, string];
    const ratio = share(size);
    if (flags.width === true && flags.height === true) {
      throw new CliUsageError("give --width or --height, not both");
    }
    const direction = flags.width === true ? "columns" : flags.height === true ? "rows" : undefined;
    const view = await viewOf(ctx, flags);
    const panel = resolvePanel(ctx, view, selector);
    const place = [...panel.ancestors]
      .reverse()
      .find((a) => direction === undefined || a.split.direction === direction);
    if (!place) {
      const where =
        direction === "columns"
          ? "side by side with"
          : direction === "rows"
            ? "above or below"
            : "beside";
      throw new CliError(`panel ${panel.number} is not ${where} another panel`);
    }
    await writeView(ctx, flags, view.device, {
      op: "ratios",
      ratios: [{ splitId: place.split.id, ratio: place.side === "first" ? ratio : 1 - ratio }],
    });
    const dimension = place.split.direction === "columns" ? "width" : "height";
    return output(
      `Panel ${panel.number} now takes ${percent(ratio)} of the ${dimension} it shares.`,
      { panelId: panel.id, splitId: place.split.id, share: ratio },
    );
  },
};

const viewEven: CliCommand = {
  path: ["view", "even"],
  summary: "Give every panel of the agent view the same share of its row or column",
  flags: { device: DEVICE_FLAG },
  async run(ctx, { positionals, flags }) {
    exactArgs(positionals);
    const view = await viewOf(ctx, flags);
    const ratios = evenRatios(view.root);
    if (ratios.length > 0) await writeView(ctx, flags, view.device, { op: "ratios", ratios });
    return output(
      ratios.length > 0
        ? `Evened out ${view.panels.length} panels.`
        : "The agent view has one panel.",
      { ratios },
    );
  },
};

const viewFocus: CliCommand = {
  path: ["view", "focus"],
  summary: "Make a panel the active one, with the keyboard in it while the agent view shows",
  args: "<panel>",
  details: PANEL_HELP,
  flags: { device: DEVICE_FLAG },
  async run(ctx, { positionals, flags }) {
    const [selector] = exactArgs(positionals, "panel") as [string];
    const view = await viewOf(ctx, flags);
    const panel = resolvePanel(ctx, view, selector);
    await writeView(ctx, flags, view.device, { op: "focus", panelId: panel.id });
    return output(`Panel ${panel.number} is the active one.`, { panelId: panel.id });
  },
};

const viewGroup: CliCommand = {
  path: ["view", "group"],
  summary: "Show how the agent view's list groups its agents, or group them by status or workspace",
  args: "[status|workspace]",
  details:
    "With no argument, tells the grouping. With one, groups the list that way, as the\n" +
    "switch above it does; the app keeps it across restarts.",
  flags: { device: DEVICE_FLAG },
  async run(ctx, { positionals, flags }) {
    const [word, ...rest] = positionals;
    if (rest.length > 0) throw new CliUsageError("give status or workspace");
    if (word === undefined) {
      const view = await viewOf(ctx, flags);
      return output(`The agent view lists its agents ${GROUPING_NAME[view.grouping]}.`, {
        grouping: view.grouping,
      });
    }
    const grouping = ownValue(GROUPINGS, word.toLowerCase());
    if (!grouping) throw new CliUsageError(`the grouping is status or workspace, not "${word}"`);
    await writeView(ctx, flags, await resolveDevice(ctx, deviceFlag(flags)), {
      op: "group",
      grouping,
    });
    return output(`The agent view lists its agents ${GROUPING_NAME[grouping]}.`, { grouping });
  },
};

export const viewCommands: CliCommand[] = [
  viewShow,
  viewLayout,
  viewOpen,
  viewOpenFile,
  viewSplit,
  viewMove,
  viewRemove,
  viewClose,
  viewResize,
  viewEven,
  viewFocus,
  viewGroup,
];
