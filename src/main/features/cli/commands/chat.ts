import { writeFile } from "node:fs/promises";
import type { RpcParams } from "../../../../../packages/remote-protocol/src";
import { MAX_MESSAGE_BYTES } from "../../remote/room";
import { CliUsageError, exactArgs, type ParsedArgs } from "../args";
import { type CliContext, CliError, resolveWorkspace } from "../context";
import { callerPath, onAppMachine } from "../paths";
import { type CliCommand, output } from "../registry";
import { askPeerCli, DEVICE_FLAG, deviceFlag, resolveDevice } from "../remote";
import { mayWriteHere } from "../sandbox";
import { chatAnswer, chatInstructions } from "./chat-answer";
import { chatInterrupt, chatNew, chatSet } from "./chat-new-set";
import { chatRead, chatSend, chatTool, chatWait } from "./chat-read-send";
import { peerCliChat } from "./chat-remote-wait";
import { resolveChat } from "./chat-shared";
import { WORKSPACE_FLAG } from "./flags";

export { SEND_TIMEOUT_MS } from "./chat-read-send";
export {
  type ChatWaitResult,
  chatAboutText,
  chatAgentFlag,
  chatTranscript,
  checkedInstructions,
  isChatTab,
  readInstructionsFile,
  resolveChat,
  waitOnChat,
  waitOnChats,
} from "./chat-shared";

const chatImage: CliCommand = {
  path: ["chat", "image"],
  args: "<tab> [index]",
  summary: "Read an image from a chat message, tool result, or held message",
  details:
    "Image indexes count from 1. Output is base64 by default. --out creates a new file on the app's machine.",
  flags: {
    message: {
      type: "number",
      value: "N",
      description: "The user message number shown by chat read",
    },
    tool: { type: "string", value: "ID", description: "A tool call's id" },
    held: { type: "string", value: "ID", description: "A held message's id" },
    out: { type: "string", value: "FILE", description: "Write image bytes to a new file" },
    workspace: WORKSPACE_FLAG,
    device: DEVICE_FLAG,
  },
  async run(ctx, { positionals: [selector, given = "1", ...extra], flags }) {
    const index = Number(given) - 1;
    if (!selector || extra.length || !Number.isInteger(index) || index < 0)
      throw new CliUsageError("give a tab and a positive image index");
    const message = typeof flags.message === "number" ? flags.message : undefined;
    const tool = typeof flags.tool === "string" ? flags.tool : undefined;
    const held = typeof flags.held === "string" ? flags.held : undefined;
    if ([message, tool, held].filter((value) => value !== undefined).length !== 1)
      throw new CliUsageError("give one of --message N, --tool ID, or --held ID");
    if (message !== undefined && (!Number.isInteger(message) || message < 0))
      throw new CliUsageError("--message takes the displayed message number");
    if (flags.out !== undefined && !onAppMachine(ctx))
      throw new CliUsageError("--out needs a shell on the app's machine; omit it to read base64");
    const device = await resolveDevice(ctx, deviceFlag(flags));
    const target = device
      ? (await peerCliChat(ctx, device, flags, selector)).ref
      : await localChatRef(ctx, flags, selector);
    let ref: RpcParams<"chat.image">["ref"];
    if (message !== undefined) {
      const request = { ...target, i: message };
      const item = device
        ? await askPeerCli(ctx, device, "chat.entryItem", request)
        : await ctx.services.ui("chat.entryItem", request);
      if (item.kind !== "user") throw new CliError("that is not a user message");
      ref = { kind: "user", itemKey: item.itemKey, index };
    } else if (tool !== undefined) {
      ref = { kind: "tool", toolUseId: tool, index };
    } else {
      ref = { kind: "held", id: held as string, index };
    }
    const image = device
      ? await askPeerCli(ctx, device, "chat.image", { ...target, ref })
      : await ctx.services.ui("chat.image", { ...target, ref, maxChars: MAX_MESSAGE_BYTES - 1024 });
    if (!image.data) throw new CliError("there are no image bytes for that entry");
    const { data, ...metadata } = image;
    const out = typeof flags.out === "string" ? callerPath(ctx, flags.out) : undefined;
    if (out) {
      await mayWriteHere(ctx, out);
      await writeFile(out, Buffer.from(data, "base64"), { flag: "wx" }).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "EEXIST") throw new CliError("image output already exists");
          throw new CliError(`could not save the image (${error.code ?? "write failed"})`);
        },
      );
      return output(`Wrote ${out}.`, { ...metadata, path: out });
    }
    return output(data, { ...metadata, data });
  },
};

async function localChatRef(ctx: CliContext, flags: ParsedArgs["flags"], selector: string) {
  const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
  const tab = await resolveChat(ctx, workspace, selector);
  return { workspaceId: workspace.id, tabId: tab.id };
}

const chatExport: CliCommand = {
  path: ["chat", "export"],
  args: "<tab>",
  summary: "Print the conversation as Markdown",
  flags: {
    stdout: { type: "boolean", description: "Write the Markdown to standard output" },
    workspace: WORKSPACE_FLAG,
  },
  async run(ctx, { positionals, flags }) {
    const [selector] = exactArgs(positionals, "tab") as [string];
    const workspace = resolveWorkspace(ctx, flags.workspace as string | undefined);
    const tab = await resolveChat(ctx, workspace, selector);
    const ref = { workspaceId: workspace.id, tabId: tab.id };
    const { markdown } = await ctx.services.ui("chat.export", ref);
    return output(markdown, { ...ref, markdown });
  },
};

export const chatCommands: CliCommand[] = [
  chatNew,
  chatInstructions,
  chatRead,
  chatExport,
  chatImage,
  chatTool,
  chatSend,
  chatAnswer,
  chatInterrupt,
  chatSet,
  chatWait,
];
