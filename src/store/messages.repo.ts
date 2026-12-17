import { shouldUpgradeStatus, type MediaInfo, type MessageStatus, type MessageType, type NormalizedMessage, type QuotedInfo } from '../whatsapp/content.js';
import type { Db } from './db.js';
import type { MediaState, MessageRecord } from './types.js';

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
  view_once: number;
  media_state: string;
  media_path: string | null;
  media_bytes: number | null;
  downloaded_at: number | null;
  view_once_viewed: number;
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
    viewOnce: !!row.view_once,
    mediaState: (row.media_state as MediaState) ?? 'none',
    mediaPath: row.media_path,
    mediaBytes: row.media_bytes,
    downloadedAt: row.downloaded_at,
    viewOnceViewed: !!row.view_once_viewed,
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
   * estado del acuse, conserva las reacciones y no pisa el estado de la caché
   * de medios (descarga / acuse viewed).
   */
  upsert(msg: NormalizedMessage, opts: { raw?: string | null } = {}): void {
    const existing = this.get(msg.chatJid, msg.id);
    let status = msg.status;
    if (existing && msg.fromMe) {
      status = shouldUpgradeStatus(existing.status, msg.status) ? msg.status : existing.status;
    }
    const viewOnce = msg.media?.viewOnce ? 1 : 0;
    this.db
      .prepare(
        `INSERT INTO messages (id, chat_jid, sender_jid, from_me, type, body, timestamp, status, quoted_json, media_json, deleted, edited_at, raw, view_once)
         VALUES (@id, @chatJid, @senderJid, @fromMe, @type, @body, @timestamp, @status, @quotedJson, @mediaJson, @deleted, @editedAt, @raw, @viewOnce)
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
           raw = COALESCE(excluded.raw, messages.raw),
           view_once = MAX(messages.view_once, excluded.view_once)`,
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
        viewOnce,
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

  // ------------------------------------------------------------ caché de medios

  /** Registra que el archivo existe en la caché local. */
  setMediaDownloaded(chatJid: string, id: string, info: { path: string; bytes: number; downloadedAt?: number }): void {
    this.db
      .prepare(
        `UPDATE messages SET media_state = 'downloaded', media_path = ?, media_bytes = ?, downloaded_at = ?
         WHERE chat_jid = ? AND id = ?`,
      )
      .run(info.path, info.bytes, info.downloadedAt ?? Math.floor(Date.now() / 1000), chatJid, id);
  }

  /** Cambia el estado de la caché (pending, missing, error, none). */
  setMediaState(chatJid: string, id: string, state: MediaState, opts: { clearPath?: boolean } = {}): void {
    if (opts.clearPath) {
      this.db
        .prepare("UPDATE messages SET media_state = ?, media_path = NULL, media_bytes = NULL WHERE chat_jid = ? AND id = ?")
        .run(state, chatJid, id);
    } else {
      this.db.prepare('UPDATE messages SET media_state = ? WHERE chat_jid = ? AND id = ?').run(state, chatJid, id);
    }
  }

  /** Marca que ya se envió el acuse "viewed" de un mensaje de una sola vez. */
  markViewOnceViewed(chatJid: string, id: string): void {
    this.db.prepare('UPDATE messages SET view_once_viewed = 1 WHERE chat_jid = ? AND id = ?').run(chatJid, id);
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

  // ------------------------------------------------------------ retención

  /**
   * Borra los mensajes que sobran en un chat y devuelve sus rutas de media
   * para que quien llame decida si borra también los archivos.
   *
   * Los dos criterios son independientes y se aplican juntos: un mensaje se
   * borra si está por encima del límite **o** si es más antiguo que la edad
   * máxima. Pasar 0 en cualquiera de los dos lo desactiva (`LIMIT -1` en
   * SQLite significa "sin límite").
   *
   * Se conservan los `limit` más recientes por `timestamp DESC, rowid DESC`,
   * que es el mismo orden con el que se leen las conversaciones: así lo que se
   * ve en pantalla nunca desaparece por una poda.
   *
   * Devolver las rutas y no borrar los archivos aquí es deliberado: el repo no
   * conoce el sistema de archivos, y una caída entre el DELETE y el unlink
   * dejaría huérfanos, no datos corruptos.
   */
  pruneChat(
    chatJid: string,
    opts: { maxMessages?: number; maxAgeDays?: number; now?: number } = {},
  ): { deleted: number; mediaPaths: string[] } {
    const maxMessages = Math.max(0, Math.trunc(opts.maxMessages ?? 0));
    const maxAgeDays = Math.max(0, Math.trunc(opts.maxAgeDays ?? 0));
    if (maxMessages <= 0 && maxAgeDays <= 0) return { deleted: 0, mediaPaths: [] };

    const now = opts.now ?? Math.floor(Date.now() / 1000);
    const cutoff = maxAgeDays > 0 ? now - maxAgeDays * 86_400 : null;

    // Se recogen las rutas ANTES del DELETE: después ya no hay filas de las que
    // sacarlas, y el archivo quedaría en disco sin nadie que lo reclame.
    const mediaPaths = this.db
      .prepare(
        `SELECT media_path FROM messages
         WHERE chat_jid = @chatJid
           AND media_path IS NOT NULL
           AND (
             (@cutoff IS NOT NULL AND timestamp < @cutoff)
             OR (@maxMessages > 0 AND id NOT IN (
                  SELECT id FROM messages WHERE chat_jid = @chatJid
                  ORDER BY timestamp DESC, rowid DESC LIMIT @maxMessages
                ))
           )`,
      )
      .all({ chatJid, cutoff, maxMessages })
      .map((row) => (row as { media_path: string }).media_path);

    const result = this.db
      .prepare(
        `DELETE FROM messages
         WHERE chat_jid = @chatJid
           AND (
             (@cutoff IS NOT NULL AND timestamp < @cutoff)
             OR (@maxMessages > 0 AND id NOT IN (
                  SELECT id FROM messages WHERE chat_jid = @chatJid
                  ORDER BY timestamp DESC, rowid DESC LIMIT @maxMessages
                ))
           )`,
      )
      .run({ chatJid, cutoff, maxMessages });

    return { deleted: result.changes, mediaPaths };
  }

  /**
   * Aplica `pruneChat` a todos los chats. Devuelve el total borrado y las rutas
   * de los medios que quedaron sin mensaje dueño.
   */
  pruneAll(opts: { maxMessages?: number; maxAgeDays?: number; now?: number } = {}): { deleted: number; mediaPaths: string[] } {
    const chats = this.db.prepare('SELECT DISTINCT chat_jid AS jid FROM messages').all() as Array<{ jid: string }>;
    let deleted = 0;
    const mediaPaths: string[] = [];
    const tx = this.db.transaction(() => {
      for (const { jid } of chats) {
        const r = this.pruneChat(jid, opts);
        deleted += r.deleted;
        mediaPaths.push(...r.mediaPaths);
      }
    });
    tx();
    return { deleted, mediaPaths };
  }
}
