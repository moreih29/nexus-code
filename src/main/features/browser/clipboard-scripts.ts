export const CLIPBOARD_REFUSED =
  "A headless tab does not copy to the clipboard of this computer or paste from it.";

export const REFUSE_CLIPBOARD = `(() => {
  const key = Symbol.for("nexus.clipboard");
  if (globalThis[key]) return;
  const kinds = ["copy", "cut", "paste"];
  const proto = Document.prototype;
  const run = proto.execCommand;
  const tell = () => console.warn(${JSON.stringify(CLIPBOARD_REFUSED)});
  const refuse = (event) => {
    if (!event.isTrusted) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type !== "paste" && event.clipboardData) event.clipboardData.clearData();
    tell();
  };
  const guarded = function execCommand(command, ...rest) {
    if (!kinds.includes(String(command).toLowerCase())) return run.call(this, command, ...rest);
    tell();
    return false;
  };
  proto.execCommand = guarded;
  for (const kind of kinds) addEventListener(kind, refuse, true);
  const release = () => {
    if (proto.execCommand === guarded) proto.execCommand = run;
    for (const kind of kinds) removeEventListener(kind, refuse, true);
    delete globalThis[key];
  };
  Object.defineProperty(globalThis, key, { value: release, configurable: true });
})()`;

export const ALLOW_CLIPBOARD = `(() => {
  const release = globalThis[Symbol.for("nexus.clipboard")];
  if (release) release();
})()`;
