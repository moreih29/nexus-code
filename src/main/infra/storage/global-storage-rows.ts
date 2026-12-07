import {
  rootPathFromLocation,
  type WorkspaceLocation,
  WorkspaceLocationSchema,
  type WorkspaceMeta,
  WorkspaceMetaSchema,
  WorkspaceSshLocationSchema,
  type WorkspaceTask,
  WorkspaceTaskSchema,
} from "../../../shared/types/workspace";
import { toWorkspaceColor } from "../../../shared/types/workspace-color";

export const ENTRY_POINT_RECENT_CAP = 20;

interface LocalFolderBookmark {
  kind: "local";
  id: string;
  absPath: string;
  label: string | null;
  favorite: boolean;
  lastUsedAt: number;
  createdAt: number;
}

interface SshFolderBookmark {
  kind: "ssh";
  id: string;
  absPath: string;
  connectionProfileId: string;
  label: string | null;
  favorite: boolean;
  lastUsedAt: number;
  createdAt: number;
}

export type FolderBookmark = LocalFolderBookmark | SshFolderBookmark;

export interface ConnectionProfile {
  id: string;
  label: string | null;
  host: string;
  user: string;
  port: number;
  identityFile: string | null;
  authMode: string;
  favorite: boolean;
  lastUsedAt: number;
  createdAt: number;
}

export interface FolderBookmarkRow {
  id: string;
  abs_path: string;
  kind: string;
  connection_profile_id: string | null;
  label: string | null;
  favorite: number;
  last_used_at: number;
  created_at: number;
}

export interface ConnectionProfileRow {
  id: string;
  label: string | null;
  host: string;
  user: string;
  port: number;
  identity_file: string | null;
  auth_mode: string;
  favorite: number;
  last_used_at: number;
  created_at: number;
}

export function rowToFolderBookmark(row: FolderBookmarkRow): FolderBookmark | null {
  const base = {
    id: row.id,
    absPath: row.abs_path,
    label: row.label,
    favorite: row.favorite === 1,
    lastUsedAt: row.last_used_at,
    createdAt: row.created_at,
  };

  if (row.kind === "ssh") {
    if (!row.connection_profile_id) {
      return null;
    }
    return { kind: "ssh", connectionProfileId: row.connection_profile_id, ...base };
  }

  return { kind: "local", ...base };
}

export function rowToConnectionProfile(row: ConnectionProfileRow): ConnectionProfile {
  return {
    id: row.id,
    label: row.label,
    host: row.host,
    user: row.user,
    port: row.port,
    identityFile: row.identity_file,
    authMode: row.auth_mode,
    favorite: row.favorite === 1,
    lastUsedAt: row.last_used_at,
    createdAt: row.created_at,
  };
}

export interface WorkspaceRow {
  id: string;
  name: string;
  root_path: string;
  location: string | null;
  color: string;
  pinned: number;
  last_opened_at: number;
  sort_order: number;
  pinned_sort_order: number;
  task: string | null;
}

export function fallbackLocalLocation(rootPath: string): WorkspaceLocation {
  return { kind: "local", rootPath };
}

export function rowLocation(row: WorkspaceRow): WorkspaceLocation {
  if (!row.location) {
    return fallbackLocalLocation(row.root_path);
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(row.location);
  } catch {
    return fallbackLocalLocation(row.root_path);
  }

  const parsedLocation = WorkspaceLocationSchema.safeParse(parsedJson);
  if (!parsedLocation.success) {
    return salvageSshLocation(parsedJson) ?? fallbackLocalLocation(row.root_path);
  }

  return parsedLocation.data;
}

export function storedLocationIsValid(row: WorkspaceRow): boolean {
  if (!row.location) return true;
  try {
    return WorkspaceLocationSchema.safeParse(JSON.parse(row.location)).success;
  } catch {
    return false;
  }
}

function salvageSshLocation(value: unknown): WorkspaceLocation | null {
  if (typeof value !== "object" || value === null) return null;
  const stored = value as Record<string, unknown>;
  if (stored.kind !== "ssh") return null;
  let salvaged: Record<string, unknown> = {
    kind: "ssh",
    host: stored.host,
    remotePath: stored.remotePath,
  };
  if (!WorkspaceSshLocationSchema.safeParse(salvaged).success) return null;
  for (const [key, field] of Object.entries(stored)) {
    if (key in salvaged) continue;
    const candidate = { ...salvaged, [key]: field };
    if (WorkspaceSshLocationSchema.safeParse(candidate).success) salvaged = candidate;
  }
  return WorkspaceSshLocationSchema.parse(salvaged);
}

function rowTask(row: WorkspaceRow): WorkspaceTask | undefined {
  if (!row.task) return undefined;
  try {
    const parsed = WorkspaceTaskSchema.safeParse(JSON.parse(row.task));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function normalizeLocation(location: WorkspaceLocation): WorkspaceLocation {
  return WorkspaceLocationSchema.parse(location);
}

export function rowToMeta(row: WorkspaceRow): WorkspaceMeta {
  const location = rowLocation(row);
  return WorkspaceMetaSchema.parse({
    id: row.id,
    name: row.name,
    location,
    rootPath: rootPathFromLocation(location),
    color: toWorkspaceColor(row.color),
    pinned: row.pinned === 1,
    lastOpenedAt: new Date(row.last_opened_at).toISOString(),
    tabs: [],
    sortOrder: row.sort_order,
    pinnedSortOrder: row.pinned_sort_order,
    task: rowTask(row),
  });
}
