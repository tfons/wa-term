import { shouldUpgradeStatus, type MediaInfo, type MessageStatus, type MessageType, type NormalizedMessage, type QuotedInfo } from '../whatsapp/content.js';
import type { Db } from './db.js';
import type { MessageRecord } from './types.js';

interface MessageRow {
  id: string;
  chat_jid: string;
  sender_jid: string;
  from_me: number;
  type: string;
  body: string;
  timestamp: number;
  status: string;
  quoted_json: string | null;
  media_json: string | null;
  reactions_json: string;
  deleted: number;
  edited_at: number | null;
  raw: string | null;
}

function parseJson<T>(text: string | null, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

function mapMessage(row: MessageRow): MessageRecord {
  return {
    id: row.id,
    chatJid: row.chat_jid,
    senderJid: row.sender_jid,
    fromMe: !!row.from_me,
    type: row.type as MessageType,
    body: row.body,
    timestamp: row.timestamp,
    status: row.status as MessageStatus,
    quoted: parseJson<QuotedInfo | null>(row.quoted_json, null),
    media: parseJson<MediaInfo | null>(row.media_json, null),
    reactions: parseJson<Record<string, string>>(row.reactions_json, {}),
    deleted: !!row.deleted,
    editedAt: row.edited_at,
    raw: row.raw,
  };
}

export class MessageRepo {
  constructor(private readonly db: Db) {}

  get(chatJid: string, id: string): MessageRecord | null {
    const row = this.db.prepare('SELECT * FROM messages WHERE chat_jid = ? AND id = ?').get(chatJid, id) as MessageRow | undefined;
    return row ? mapMessage(row) : null;
  }

  lastByChat(chatJid: string): MessageRecord | null {
    const row = this.db
      .prepare('SELECT * FROM messages WHERE chat_jid = ? ORDER BY timestamp DESC, rowid DESC LIMIT 1')
      .get(chatJid) as MessageRow | undefined;
    return row ? mapMessage(row) : null;
  }

  /** Últimos `limit` mensajes del chat en orden cronológico ascendente. */
  listByChat(chatJid: string, limit = 300): MessageRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM (
           SELECT rowid AS rid, * FROM messages WHERE chat_jid = ? ORDER BY timestamp DESC, rowid DESC LIMIT ?
         ) ORDER BY timestamp ASC, rid ASC`,
      )
      .all(chatJid, limit) as MessageRow[];
    return rows.map(mapMessage);
  }

  /**
   * Inserta o actualiza un mensaje recibido. En conflicto nunca degrada el
   * estado del acuse y conserva las reacciones ya guardadas.
   */
  upsert(msg: NormalizedMessage, opts: { raw?: string | null } = {}): void {
    const existing = this.get(msg.chatJid, msg.id);
    let status = msg.status;
    if (existing && msg.fromMe) {
      status = shouldUpgradeStatus(existing.status, msg.status) ? msg.status : existing.status;
    }
    this.db
      .prepare(
        `INSERT INTO messages (id, chat_jid, sender_jid, from_me, type, body, timestamp, status, quoted_json, media_json, deleted, edited_at, raw)
         VALUES (@id, @chatJid, @senderJid, @fromMe, @type, @body, @timestamp, @status, @quotedJson, @mediaJson, @deleted, @editedAt, @raw)
         ON CONFLICT(chat_jid, id) DO UPDATE SET
           sender_jid = excluded.sender_jid,
           from_me = excluded.from_me,
           type = excluded.type,
           body = excluded.body,
           timestamp = excluded.timestamp,
           status = excluded.status,
           quoted_json = excluded.quoted_json,
           media_json = excluded.media_json,
           deleted = excluded.deleted,
           edited_at = excluded.edited_at,
           raw = COALESCE(excluded.raw, messages.raw)`,
      )
      .run({
        id: msg.id,
        chatJid: msg.chatJid,
        senderJid: msg.senderJid,
        fromMe: msg.fromMe ? 1 : 0,
        type: msg.type,
        body: msg.body,
        timestamp: msg.timestamp,
        status,
        quotedJson: msg.quoted ? JSON.stringify(msg.quoted) : null,
        mediaJson: msg.media ? JSON.stringify(msg.media) : null,
        deleted: msg.deleted ? 1 : 0,
        editedAt: msg.editedAt,
        raw: opts.raw ?? null,
      });
  }

  /** Aplica una edición de contenido sin tocar el estado de entrega. */
  applyEdit(msg: NormalizedMessage): void {
    this.db
      .prepare(
        `UPDATE messages SET type = @type, body = @body, quoted_json = @quotedJson, media_json = @mediaJson,
           edited_at = @editedAt, deleted = 0
         WHERE chat_jid = @chatJid AND id = @id`,
      )
      .run({
        id: msg.id,
        chatJid: msg.chatJid,
        type: msg.type,
        body: msg.body,
        quotedJson: msg.quoted ? JSON.stringify(msg.quoted) : null,
        mediaJson: msg.media ? JSON.stringify(msg.media) : null,
        editedAt: msg.editedAt,
      });
  }

  markDeleted(chatJid: string, id: string): void {
    this.db
      .prepare(
        `UPDATE messages SET type = 'deleted', body = '', deleted = 1, media_json = NULL, quoted_json = NULL,
           reactions_json = '{}', raw = NULL
         WHERE chat_jid = ? AND id = ?`,
      )
      .run(chatJid, id);
  }

  /** Actualiza el acuse solo si representa un avance. Devuelve true si cambió. */
  setStatus(chatJid: string, id: string, next: MessageStatus): boolean {
    const current = this.get(chatJid, id);
    if (!current) return false;
    if (!shouldUpgradeStatus(current.status, next)) return false;
    this.db.prepare('UPDATE messages SET status = ? WHERE chat_jid = ? AND id = ?').run(next, chatJid, id);
    return true;
  }

  setReactions(chatJid: string, id: string, reactions: Record<string, string>): void {
    this.db
      .prepare('UPDATE messages SET reactions_json = ? WHERE chat_jid = ? AND id = ?')
      .run(JSON.stringify(reactions), chatJid, id);
  }

  delete(chatJid: string, id: string): void {
    this.db.prepare('DELETE FROM messages WHERE chat_jid = ? AND id = ?').run(chatJid, id);
  }

  deleteByChat(chatJid: string): void {
    this.db.prepare('DELETE FROM messages WHERE chat_jid = ?').run(chatJid);
  }

  countByChat(chatJid: string): number {
    const row = this.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE chat_jid = ?').get(chatJid) as { n: number };
    return row.n;
  }
}
