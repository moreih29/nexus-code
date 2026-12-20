import { app, type WebContents } from "electron";

let appUserAgent: string | null = null;

export function browserUserAgent(userAgent: string): string {
  return userAgent.replace(/\) \S+\/\S+ (Chrome\/)/, ") $1").replace(/ Electron\/\S+/, "");
}

export function keepAppUserAgent(contents: WebContents): void {
  if (appUserAgent === null) {
    appUserAgent = app.userAgentFallback;
    app.userAgentFallback = browserUserAgent(appUserAgent);
  }
  contents.setUserAgent(appUserAgent);
}
