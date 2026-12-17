import type { NormalizedMessage } from '../whatsapp/content.js';

export interface ChatRecord {
  jid: string;
  name: string | null;
  phone: string | null;
  isGroup: boolean;
  unread: number;
  archived: boolean;
  pinned: boolean;
  mutedUntil: number | null;
  /** Segundos Unix del último mensaje conocido. */
  lastMessageAt: number | null;
  lastPreview: string;
  /** JID del autor del último mensaje (para resolver su nombre al vuelo). */
  lastSender: string;
  updatedAt: number;
}

export interface ChatUpsertInput {
  jid: string;
  name?: string | null;
  phone?: string | null;
  isGroup?: boolean;
  unread?: number;
  archived?: boolean;
  pinned?: boolean;
  mutedUntil?: number | null;
}

export interface ContactRecord {
  jid: string;
  name: string | null;
  notify: string | null;
  phone: string | null;
  updatedAt: number;
}

/** Estado de la caché local del medio de un mensaje. */
export type MediaState = 'none' | 'pending' | 'downloaded' | 'missing' | 'error';

/** Mensaje tal como se guarda en SQLite. */
export interface MessageRecord extends NormalizedMessage {
  /** emoji por JID del autor de la reacción ("" si no hay). */
  reactions: Record<string, string>;
  /** JSON del WAMessage original; solo se conserva si el mensaje tiene medios. */
  raw: string | null;
  /** true si el mensaje llegó (o se envió) como "ver una sola vez". */
  viewOnce: boolean;
  mediaState: MediaState;
  /** Ruta relativa a la carpeta de datos (`media/...`) si está descargado. */
  mediaPath: string | null;
  mediaBytes: number | null;
  /** Segundos Unix de la descarga. */
  downloadedAt: number | null;
  /** Ya se envió el acuse "viewed" (solo view-once entrantes). */
  viewOnceViewed: boolean;
}
