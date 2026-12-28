import i18next from "i18next";
import { isExternalSchemeAllowed } from "../../../shared/security/url-scheme";
import { isLocalAddress } from "../../services/chat/links";
import { showToast } from "../ui/toast";

export function openRemoteUrl(url: string, deviceName: string): void {
  if (isLocalAddress(url)) {
    showToast({
      kind: "info",
      message: i18next.t("agentView.remote.localAddress", { url, device: deviceName }),
    });
    return;
  }
  if (isExternalSchemeAllowed(url)) window.open(url, "_blank", "noopener,noreferrer");
}
