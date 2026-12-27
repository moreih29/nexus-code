import { z } from "zod";

export const PrivacyKindSchema = z.enum([
  "microphone",
  "camera",
  "screen",
  "location",
  "localNetwork",
  "filesAndFolders",
  "automation",
  "notifications",
]);
export type PrivacyKind = z.infer<typeof PrivacyKindSchema>;

export const MediaPrivacyKindSchema = z.enum(["microphone", "camera"]);
export type MediaPrivacyKind = z.infer<typeof MediaPrivacyKindSchema>;

export function isMediaPrivacyKind(kind: PrivacyKind): kind is MediaPrivacyKind {
  return kind === "microphone" || kind === "camera";
}

const PrivacyStatusSchema = z.enum(["granted", "denied", "not-asked"]);
export type PrivacyStatus = z.infer<typeof PrivacyStatusSchema>;

export const PrivacyItemSchema = z.object({
  kind: PrivacyKindSchema,
  status: PrivacyStatusSchema.nullable(),
});
export type PrivacyItem = z.infer<typeof PrivacyItemSchema>;

export function isLocalNetworkHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host.includes(":")) return /^(?:fe[89ab]|f[cd])/.test(host);
  const parts = host.split(".");
  if (parts.length === 4 && parts.every((part) => /^\d{1,3}$/.test(part))) {
    const [first, second] = parts.map(Number);
    return (
      first === 10 ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168) ||
      (first === 169 && second === 254)
    );
  }
  return host.endsWith(".local") || (host !== "localhost" && host !== "" && !host.includes("."));
}

export function mayLackLocalNetworkAccess(
  platform: string,
  failure: { readonly url: string; readonly description: string },
): boolean {
  if (platform !== "darwin") return false;
  const host = URL.parse(failure.url)?.hostname ?? "";
  if (!isLocalNetworkHost(host)) return false;
  return (
    failure.description === "ERR_ADDRESS_UNREACHABLE" ||
    (host.endsWith(".local") && failure.description === "ERR_NAME_NOT_RESOLVED")
  );
}
