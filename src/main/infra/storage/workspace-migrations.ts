import { DEFAULT_GIT_PANEL_STATE } from "../../../shared/git/types-operations";
import { hasColumn, type Migration, runMigrations, type SqliteDb } from "./migrations";

export function sqliteStringLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export function addColumnIfMissing(
  db: SqliteDb,
  tableName: string,
  columnName: string,
  columnSql: string,
): void {
  if (hasColumn(db, tableName, columnName)) return;
  db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnSql};`);
}

export const WORKSPACE_DB_MIGRATIONS: Migration[] = [
  { version: 1, up: () => {} },
  {
    version: 2,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS expanded_paths (
          rel_path TEXT NOT NULL PRIMARY KEY
        );
      `);
    },
  },
  {
    version: 3,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS git_panel_state (
          key   TEXT NOT NULL PRIMARY KEY,
          value TEXT NOT NULL
        );
      `);
    },
  },
  {
    version: 4,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS panel_view_options (
          panel_kind       TEXT    NOT NULL PRIMARY KEY,
          view_mode        TEXT    NOT NULL,
          compact_folders  INTEGER NOT NULL DEFAULT 0
        );
      `);
    },
  },
  {
    version: 5,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS git_panel_state (
          key   TEXT NOT NULL PRIMARY KEY,
          value TEXT NOT NULL
        );
      `);
      addColumnIfMissing(
        db,
        "git_panel_state",
        "commit_options",
        `commit_options TEXT NOT NULL DEFAULT ${sqliteStringLiteral(
          JSON.stringify(DEFAULT_GIT_PANEL_STATE.commitOptions),
        )}`,
      );
      addColumnIfMissing(
        db,
        "git_panel_state",
        "autofetch_interval_min",
        "autofetch_interval_min INTEGER NOT NULL DEFAULT 0",
      );
      addColumnIfMissing(
        db,
        "git_panel_state",
        "autofetch_manual_paused",
        "autofetch_manual_paused INTEGER NOT NULL DEFAULT 0",
      );
      addColumnIfMissing(
        db,
        "git_panel_state",
        "protected_branches",
        `protected_branches TEXT NOT NULL DEFAULT ${sqliteStringLiteral(
          JSON.stringify(DEFAULT_GIT_PANEL_STATE.protectedBranches),
        )}`,
      );
    },
  },
  {
    version: 6,
    up: (db) => {
      if (hasColumn(db, "panel_view_options", "compact_folders")) {
        db.exec("ALTER TABLE panel_view_options DROP COLUMN compact_folders;");
      }
    },
  },
  {
    version: 7,
    up: (db) => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS origin_permissions (
          origin      TEXT    NOT NULL,
          permission  TEXT    NOT NULL,
          decision    TEXT    NOT NULL CHECK(decision IN ('allow','block')),
          updated_at  INTEGER NOT NULL,
          PRIMARY KEY (origin, permission)
        );
        CREATE INDEX IF NOT EXISTS idx_origin_permissions_origin
          ON origin_permissions(origin);
      `);
    },
  },
  {
    version: 8,
    up: (db) => {
      if (hasColumn(db, "origin_permissions", "profile")) return;
      if (!hasColumn(db, "origin_permissions", "origin")) {
        db.exec(`
          ALTER TABLE origin_permissions_by_profile RENAME TO origin_permissions;
          CREATE INDEX IF NOT EXISTS idx_origin_permissions_origin
            ON origin_permissions(origin);
        `);
        return;
      }
      db.exec(`
        DROP TABLE IF EXISTS origin_permissions_by_profile;
        CREATE TABLE origin_permissions_by_profile (
          origin      TEXT    NOT NULL,
          permission  TEXT    NOT NULL,
          decision    TEXT    NOT NULL CHECK(decision IN ('allow','block')),
          updated_at  INTEGER NOT NULL,
          profile     TEXT    NOT NULL DEFAULT '',
          PRIMARY KEY (profile, origin, permission)
        );
        INSERT INTO origin_permissions_by_profile (origin, permission, decision, updated_at)
          SELECT origin, permission, decision, updated_at FROM origin_permissions;
        DROP TABLE origin_permissions;
        ALTER TABLE origin_permissions_by_profile RENAME TO origin_permissions;
        CREATE INDEX IF NOT EXISTS idx_origin_permissions_origin
          ON origin_permissions(origin);
      `);
    },
  },
];

export function applyWorkspaceMigrations(db: SqliteDb): void {
  runMigrations(db, WORKSPACE_DB_MIGRATIONS, 1);
}
