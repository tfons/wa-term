import type { Db } from './db.js';
import type { ChatRecord, ChatUpsertInput } from './types.js';

interface ChatRow {
  jid: string;
  name: string | null;
  phone: string | null;
  is_group: number;
  unread: number;
  archived: number;
  pinned: number;
  muted_until: number | null;
  last_message_at: number | null;
  last_preview: string;
  last_sender: string;
  updated_at: number;
}

function mapChat(row: ChatRow): ChatRecord {
  return {
    jid: row.jid,
    name: row.name,
    phone: row.phone,
    isGroup: !!row.is_group,
    unread: row.unread,
    archived: !!row.archived,
    pinned: !!row.pinned,
    mutedUntil: row.muted_until,
    lastMessageAt: row.last_message_at,
    lastPreview: row.last_preview,
    lastSender: row.last_sender,
    updatedAt: row.updated_at,
  };
}

export class ChatRepo {
  constructor(private readonly db: Db) {}

  upsert(input: ChatUpsertInput): void {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO chats (jid, name, phone, is_group, unread, archived, pinned, muted_until, updated_at)
         VALUES (@jid, @name, @phone, @isGroup, @unread, @archived, @pinned, @mutedUntil, @updatedAt)
         ON CONFLICT(jid) DO UPDATE SET
           name = COALESCE(excluded.name, chats.name),
           phone = COALESCE(excluded.phone, chats.phone),
           is_group = excluded.is_group,
           unread = CASE WHEN @hasUnread = 1 THEN excluded.unread ELSE chats.unread END,
           archived = CASE WHEN @hasArchived = 1 THEN excluded.archived ELSE chats.archived END,
           pinned = CASE WHEN @hasPinned = 1 THEN excluded.pinned ELSE chats.pinned END,
           muted_until = CASE WHEN @hasMuted = 1 THEN excluded.muted_until ELSE chats.muted_until END,
           updated_at = excluded.updated_at`,
      )
      .run({
        jid: input.jid,
        name: input.name ?? null,
        phone: input.phone ?? null,
        isGroup: input.isGroup === undefined ? (input.jid.endsWith('@g.us') ? 1 : 0) : input.isGroup ? 1 : 0,
        unread: input.unread ?? 0,
        archived: input.archived === undefined ? 0 : input.archived ? 1 : 0,
        pinned: input.pinned === undefined ? 0 : input.pinned ? 1 : 0,
        mutedUntil: input.mutedUntil ?? null,
        hasUnread: input.unread === undefined ? 0 : 1,
        hasArchived: input.archived === undefined ? 0 : 1,
        hasPinned: input.pinned === undefined ? 0 : 1,
        hasMuted: input.mutedUntil === undefined ? 0 : 1,
        updatedAt: now,
      });
  }

  get(jid: string): ChatRecord | null {
    const row = this.db.prepare('SELECT * FROM chats WHERE jid = ?').get(jid) as ChatRow | undefined;
    return row ? mapChat(row) : null;
  }

  /** Todos los chats, con fijados primero y luego por actividad reciente. */
  list(): ChatRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM chats ORDER BY pinned DESC, COALESCE(last_message_at, 0) DESC, updated_at DESC')
      .all() as ChatRow[];
    return rows.map(mapChat);
  }

  setUnread(jid: string, unread: number): void {
    this.db
      .prepare('UPDATE chats SET unread = ?, updated_at = ? WHERE jid = ?')
      .run(Math.max(0, Math.floor(unread)), Date.now(), jid);
  }

  addUnread(jid: string, delta: number): void {
    this.db
      .prepare('UPDATE chats SET unread = MAX(0, unread + ?), updated_at = ? WHERE jid = ?')
      .run(delta, Date.now(), jid);
  }

  setArchived(jid: string, archived: boolean): void {
    this.db
      .prepare('UPDATE chats SET archived = ?, updated_at = ? WHERE jid = ?')
      .run(archived ? 1 : 0, Date.now(), jid);
  }

  setLastMessage(jid: string, ts: number | null, preview: string, lastSender: string): void {
    this.db
      .prepare('UPDATE chats SET last_message_at = ?, last_preview = ?, last_sender = ?, updated_at = ? WHERE jid = ?')
      .run(ts, preview, lastSender, Date.now(), jid);
  }

  remove(jid: string): void {
    this.db.prepare('DELETE FROM chats WHERE jid = ?').run(jid);
  }

  count(): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM chats').get() as { n: number };
    return row.n;
  }
}
