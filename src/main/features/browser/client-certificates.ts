import type { BaseWindow, Certificate, WebContents } from "electron";
import { tryGetMainT } from "../../i18n";

export const CLIENT_CERTIFICATE_CHOICES_MAX = 8;

export function certificateLabel(
  certificate: Pick<Certificate, "subjectName" | "issuerName">,
): string {
  return certificate.issuerName && certificate.issuerName !== certificate.subjectName
    ? `${certificate.subjectName} (${certificate.issuerName})`
    : certificate.subjectName;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export type CertificateAsk = "ask" | "none" | "default";

export function installClientCertificateChoice(
  kindOf: (contents: WebContents) => CertificateAsk,
  windowOf: (contents: WebContents) => BaseWindow | null,
): void {
  const { app, dialog } = require("electron") as typeof import("electron");
  app.on("select-client-certificate", (event, contents, url, list, callback) => {
    const kind = contents ? kindOf(contents) : "default";
    if (kind === "default") return;
    event.preventDefault();
    if (kind === "none" || list.length === 0) {
      (callback as (certificate?: Certificate) => void)();
      return;
    }
    const choices = list.slice(0, CLIENT_CERTIFICATE_CHOICES_MAX);
    const t = tryGetMainT();
    const host = hostOf(url);
    const options = {
      type: "question" as const,
      message: t
        ? t("dialog:clientCertificate.message", { host })
        : `Choose a certificate to send to ${host}`,
      buttons: [
        ...choices.map(certificateLabel),
        t ? t("dialog:clientCertificate.none") : "Continue without a certificate",
      ],
      cancelId: choices.length,
      defaultId: choices.length,
    };
    const window = contents ? windowOf(contents) : null;
    const shown = window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options);
    void shown.then(
      ({ response }) => (callback as (certificate?: Certificate) => void)(choices[response]),
      () => (callback as (certificate?: Certificate) => void)(),
    );
  });
}
