import type { FitAddon } from "@xterm/addon-fit";
import type { ILinkHandler, ILinkProvider, ITheme, IWindowsPty } from "@xterm/xterm";
import type { AnsiBufferLike, AnsiLineLike } from "./buffer-ansi";

export type Disposable = { dispose: () => void };

type OscHandlerCallback = (data: string) => boolean | Promise<boolean>;
export type CsiParamsLike = ReadonlyArray<number | number[]>;

interface ParserLike {
  registerOscHandler: (ident: number, callback: OscHandlerCallback) => Disposable;
  registerCsiHandler: (
    id: { prefix?: string; intermediates?: string; final: string },
    callback: (params: CsiParamsLike) => boolean,
  ) => Disposable;
  registerEscHandler: (
    id: { intermediates?: string; final: string },
    callback: () => boolean,
  ) => Disposable;
}

export interface BufferLike extends AnsiBufferLike {
  readonly type: "normal" | "alternate";
  readonly length?: number;
  getLine?(y: number): AnsiLineLike | undefined;
  readonly cursorX?: number;
  readonly cursorY?: number;
  readonly baseY?: number;
  readonly viewportY?: number;
}

export interface MarkerLike {
  readonly line: number;
  dispose: () => void;
}

export interface TerminalLike {
  readonly element?: HTMLElement;
  readonly textarea?: HTMLTextAreaElement;
  readonly rows: number;
  readonly cols: number;
  readonly parser: ParserLike;
  readonly buffer: {
    readonly active: BufferLike;
    readonly normal?: BufferLike;
    readonly onBufferChange?: (callback: () => void) => Disposable;
  };
  readonly modes: {
    readonly applicationCursorKeysMode: boolean;
    readonly bracketedPasteMode: boolean;
    readonly sendFocusMode: boolean;
  };
  options: {
    theme: ITheme | undefined;
    fontSize: number;
    cursorStyle: string;
    fontFamily: string;
    linkHandler?: ILinkHandler | null;
    windowsPty?: IWindowsPty;
    reflowCursorLine?: boolean;
  };
  dispose: () => void;
  loadAddon: (addon: Disposable) => void;
  onData: (callback: (data: string) => void) => Disposable;
  onSelectionChange: (callback: () => void) => Disposable;
  onTitleChange: (callback: (title: string) => void) => Disposable;
  getSelection: () => string;
  clearSelection: () => void;
  open: (parent: HTMLElement) => void;
  onResize?: (callback: () => void) => Disposable;
  onWriteParsed: (callback: () => void) => Disposable;
  registerLinkProvider: (provider: ILinkProvider) => Disposable;
  onRender: (callback: () => void) => Disposable;
  refresh: (start: number, end: number) => void;
  write: (data: string, callback?: () => void) => void;
  paste: (data: string) => void;
  attachCustomKeyEventHandler: (handler: (event: KeyboardEvent) => boolean) => void;
  focus: () => void;
  resize: (cols: number, rows: number) => void;
  scrollLines: (amount: number) => void;
  registerMarker: (cursorYOffset?: number) => MarkerLike;
  readonly markers?: readonly MarkerLike[];
}

export type FitAddonLike = Pick<FitAddon, "dispose" | "fit" | "proposeDimensions">;
export type CreateLigaturesAddon = () => Disposable;
export type ResizeObserverLike = Pick<ResizeObserver, "disconnect" | "observe">;
