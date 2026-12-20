import { existsSync } from "node:fs";
import { join } from "node:path";
import { KEYCHAIN_ITEMS, type KeychainItem } from "../../../shared/keychain";

export const SEALED_FILES = {
  remoteAccount: "remote-account.bin",
  remoteKey: "remote-key.bin",
  profileKeys: "profile-api-keys.bin",
  voices: "remembered-voices.bin",
  passwords: "browser-passwords.bin",
} as const;

const ITEM_FILES: Record<KeychainItem, readonly string[]> = {
  remote: [SEALED_FILES.remoteAccount, SEALED_FILES.remoteKey],
  profileKeys: [SEALED_FILES.profileKeys],
  voices: [SEALED_FILES.voices],
  passwords: [SEALED_FILES.passwords],
};

export function sealedItems(userData: string): KeychainItem[] {
  return KEYCHAIN_ITEMS.filter((item) =>
    ITEM_FILES[item].some((name) => existsSync(join(userData, name))),
  );
}
