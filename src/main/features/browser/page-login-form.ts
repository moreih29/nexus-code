const FIND_FIELDS = `
  const shown = (el) => {
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return box.width > 0 && box.height > 0 && style.visibility !== "hidden" && !el.disabled && !el.readOnly;
  };
  const passwords = [...document.querySelectorAll('input[type="password"]')].filter(shown);
  const password = passwords[0] ?? null;
  const usernameFor = (field) => {
    const scope = field.form ?? document;
    const inputs = [...scope.querySelectorAll("input")].filter(
      (el) => shown(el) && ["text", "email", "tel", ""].includes((el.getAttribute("type") ?? "").toLowerCase()),
    );
    let found = null;
    for (const el of inputs) {
      if (field.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING) found = el;
    }
    return found;
  };
`;

export const HAS_LOGIN_FORM = `(() => {${FIND_FIELDS}
  return password !== null;
})()`;

export const READ_LOGIN_FORM = `(() => {${FIND_FIELDS}
  const filled = passwords.find((el) => el.value) ?? null;
  if (!filled) return null;
  return { username: usernameFor(filled)?.value ?? "", password: filled.value };
})()`;

export function fillLoginForm(username: string, password: string): string {
  return `(() => {${FIND_FIELDS}
  if (!password) return false;
  const put = (el, value) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    el.focus();
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const user = usernameFor(password);
  if (user && ${JSON.stringify(username)}) put(user, ${JSON.stringify(username)});
  put(password, ${JSON.stringify(password)});
  return true;
})()`;
}
