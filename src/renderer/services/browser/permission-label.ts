const PERMISSION_LABEL_I18N_KEY: Record<string, string> = {
  "clipboard-read": "clipboardRead",
  "clipboard-sanitized-write": "clipboardSanitizedWrite",
  "display-capture": "displayCapture",
  fullscreen: "fullscreen",
  geolocation: "geolocation",
  "idle-detection": "idleDetection",
  media: "media",
  mediaKeySystem: "mediaKeySystem",
  midi: "midi",
  midiSysex: "midiSysex",
  notifications: "notifications",
  pointerLock: "pointerLock",
  keyboardLock: "keyboardLock",
  openExternal: "openExternal",
  "speaker-selection": "speakerSelection",
  "storage-access": "storageAccess",
  "top-level-storage-access": "topLevelStorageAccess",
  "window-management": "windowManagement",
  unknown: "unknown",
  fileSystem: "fileSystem",
};

export function permissionLabelKey(permission: string): string {
  return `browserPermissions.permissionLabel.${PERMISSION_LABEL_I18N_KEY[permission] ?? "unknown"}`;
}
