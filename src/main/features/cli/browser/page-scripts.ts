export const PREPARE_FILL = `function (text) {
  const el = this;
  if (el instanceof HTMLSelectElement) {
    const options = [...el.options];
    const wanted = text.trim().toLowerCase();
    const pick =
      options.find((o) => o.value === text) ||
      options.find((o) => o.label === text) ||
      options.find((o) => o.label.trim().toLowerCase() === wanted);
    if (!pick) return { error: "it has no option " + JSON.stringify(text) + "; it has " + options.map((o) => JSON.stringify(o.label)).join(", ") };
    el.value = pick.value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return { kind: "set", value: pick.label };
  }
  if (el instanceof HTMLInputElement) {
    const type = el.type.toLowerCase();
    if (["checkbox", "radio", "button", "submit", "reset", "image", "file", "hidden"].includes(type)) {
      return { error: "a " + type + " input takes no text; use nexus browser click" };
    }
    if (el.disabled || el.readOnly) return { error: "it is disabled or read-only" };
    if (["date", "time", "datetime-local", "month", "week", "color", "range"].includes(type)) {
      el.focus();
      el.value = text;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return { kind: "set", value: el.value };
    }
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    if (el.disabled || el.readOnly) return { error: "it is disabled or read-only" };
    el.focus();
    el.select();
    return { kind: "text" };
  }
  if (el.isContentEditable) {
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return { kind: "text" };
  }
  if (el.editContext) {
    el.focus();
    return { kind: "keys" };
  }
  return { error: "it is not a text field, a select or an editable element" };
}`;

export const DISABLED = `function () {
  const el = this.nodeType === 1 ? this : this.parentElement;
  return !!el && !!el.closest(':is(button, input, select, textarea, option):disabled, [aria-disabled="true"]');
}`;

export const ARM_PROMPT = `function (text) {
  const windows = [];
  const collect = (win) => {
    windows.push(win);
    for (let i = 0; i < win.frames.length; i++) {
      try { if (win.frames[i].document) collect(win.frames[i]); } catch {}
    }
  };
  collect(window);
  const kept = windows.map((win) => win.prompt);
  const answer = (message) => {
    windows.forEach((win, i) => { try { win.prompt = kept[i]; } catch {} });
    console.info("prompt(" + JSON.stringify(String(message === undefined ? "" : message)) + ") answered " + JSON.stringify(text));
    return text;
  };
  for (const win of windows) win.prompt = answer;
}`;
