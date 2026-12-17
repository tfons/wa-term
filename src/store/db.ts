import Database from 'better-sqlite3';
import { dirname } from 'node:path';
import { ensurePrivateDir, ensurePrivateFile } from '../util/perms.js';

export type Db = Database.Database;

/** Versión actual del esquema (PRAGMA user_version). */
export const SCHEMA_VERSION = 2;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS chats (
  jid TEXT PRIMARY KEY,
  name TEXT,
  phone TEXT,
  is_group INTEGER NOT NULL DEFAULT 0,
  unread INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  pinned INTEGER NOT NULL DEFAULT 0,
  muted_until INTEGER,
  last_message_at INTEGER,
  last_preview TEXT NOT NULL DEFAULT '',
  last_sender TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_chats_activity ON chats(last_message_at DESC);

CREATE TABLE IF NOT EXISTS contacts (
  jid TEXT PRIMARY KEY,
  name TEXT,
  notify TEXT,
  phone TEXT,
  updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT NOT NULL,
  chat_jid TEXT NOT NULL,
  sender_jid TEXT NOT NULL DEFAULT '',
  from_me INTEGER NOT NULL DEFAULT 0,
  type TEXT NOT NULL DEFAULT 'text',
  body TEXT NOT NULL DEFAULT '',
  timestamp INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'sent',
  quoted_json TEXT,
  media_json TEXT,
  reactions_json TEXT NOT NULL DEFAULT '{}',
  deleted INTEGER NOT NULL DEFAULT 0,
  edited_at INTEGER,
  raw TEXT,
  view_once INTEGER NOT NULL DEFAULT 0,
  media_state TEXT NOT NULL DEFAULT 'none',
  media_path TEXT,
  media_bytes INTEGER,
  downloaded_at INTEGER,
  view_once_viewed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (chat_jid, id)
);
CREATE INDEX IF NOT EXISTS idx_messages_chat_ts ON messages(chat_jid, timestamp);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS contact_aliases (
  jid TEXT PRIMARY KEY,
  canonical_jid TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'lid',
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_contact_aliases_canonical ON contact_aliases(canonical_jid);
`;

/** Columnas añadidas en la versión 1 (medios y view-once). */
const V1_COLUMNS: Array<[name: string, definition: string]> = [
  ['view_once', 'INTEGER NOT NULL DEFAULT 0'],
  ['media_state', "TEXT NOT NULL DEFAULT 'none'"],
  ['media_path', 'TEXT'],
  ['media_bytes', 'INTEGER'],
  ['downloaded_at', 'INTEGER'],
  ['view_once_viewed', 'INTEGER NOT NULL DEFAULT 0'],
];

/**
 * Crea el esquema y aplica migraciones incrementales. Es idempotente: se puede
 * llamar en cada apertura y también sobre bases de datos de versiones previas.
 */
export function migrate(db: Db): void {
  db.exec(SCHEMA);

  const existing = new Set((db.prepare('PRAGMA table_info(messages)').all() as Array<{ name: string }>).map((c) => c.name));
  for (const [name, definition] of V1_COLUMNS) {
    if (!existing.has(name)) {
      db.exec(`ALTER TABLE messages ADD COLUMN ${name} ${definition}`);
    }
  }

  const version = Number((db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined)?.user_version ?? 0);
  if (version < SCHEMA_VERSION) {
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
  }
}

/**
 * Abre (o crea) la base de datos. Usa ':memory:' en tests.
 *
 * `cache.db` guarda todo el historial, así que en POSIX se crea con 0600 en una
 * carpeta 0700. Hay que aplicarlo aquí y no solo en las rutas porque
 * better-sqlite3 crea el archivo por su cuenta, sin modo. Además, el modo WAL
 * añade `cache.db-wal` y `cache.db-shm`, que también pueden contener mensajes:
 * se ajustan después de activar el journal, que es cuando aparecen.
 */
export function openDatabase(file: string): Db {
  if (file !== ':memory:') {
    ensurePrivateDir(dirname(file));
  }
  const db = new Database(file);
  if (file !== ':memory:') {
    ensurePrivateFile(file);
    db.pragma('journal_mode = WAL');
    // Las sidecar de WAL existen a partir de este punto.
    ensurePrivateFile(`${file}-wal`);
    ensurePrivateFile(`${file}-shm`);
  }
  db.pragma('synchronous = NORMAL');
  migrate(db);
  return db;
}
