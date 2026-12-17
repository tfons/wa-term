import { formatDuration, normalizeSearch } from '../util/format.js';
import { fallbackNameForJid } from '../whatsapp/jid.js';
import { mediaLabel } from '../whatsapp/content.js';
import type { ChatRecord, ContactRecord, MessageRecord } from './types.js';

export interface ChatView extends ChatRecord {
  displayName: string;
  lastPreviewText: string;
}

/** Resuelve el nombre visible de un chat: contacto guardado > nombre del chat > teléfono. */
export function resolveChatName(chat: ChatRecord, contactName: (jid: string) => string | null): string {
  return contactName(chat.jid) || chat.name || (chat.phone ? `+${chat.phone}` : '') || fallbackNameForJid(chat.jid);
}

/** Texto de una línea que resume un mensaje para la lista de chats. */
export function buildPreview(msg: MessageRecord, isGroup: boolean, nameOf: (jid: string) => string): string {
  let text: string;
  if (msg.deleted || msg.type === 'deleted') {
    text = '🚫 Mensaje eliminado';
  } else {
    const label = msg.media?.viewOnce ? `${mediaLabel(msg.type)} (una vez)` : mediaLabel(msg.type);
    switch (msg.type) {
      case 'text':
        text = msg.body;
        break;
      case 'image':
      case 'video':
      case 'document': {
        const detail = msg.body || (msg.type === 'document' ? msg.media?.fileName ?? '' : '');
        text = detail ? `${label} ${detail}` : label;
        break;
      }
      case 'voice':
      case 'audio': {
        const seconds = msg.media?.seconds ? ` (${formatDuration(msg.media.seconds)})` : '';
        text = `${label}${seconds}`;
        break;
      }
      case 'poll':
        text = msg.body.split('\n')[0] || mediaLabel('poll');
        break;
      case 'sticker':
      case 'location':
      case 'contact':
        text = msg.body || label;
        break;
      default:
        text = msg.body || mediaLabel(msg.type) || '';
    }
  }

  const flat = text.replace(/\s+/g, ' ').trim();
  if (msg.fromMe) return `Tú: ${flat}`;
  if (isGroup) return `${nameOf(msg.senderJid)}: ${flat}`;
  return flat;
}

/** Construye la vista de chats con nombres y previews resueltos. */
export function deriveChatViews(
  chats: ChatRecord[],
  contactName: (jid: string) => string | null,
  anyName: (jid: string) => string,
): ChatView[] {
  return chats.map((chat) => ({
    ...chat,
    displayName: resolveChatName(chat, contactName),
    lastPreviewText: chat.lastPreview.replace('{sender}', chat.lastSender ? anyName(chat.lastSender) : ''),
  }));
}

export interface ChatFilter {
  search: string;
  showArchived: boolean;
}

/** Filtra la lista por archivo y búsqueda (nombre o preview), sin distinguir acentos. */
export function filterChatViews(chats: ChatView[], filter: ChatFilter): ChatView[] {
  const query = normalizeSearch(filter.search.trim());
  return chats.filter((chat) => {
    if (chat.archived !== filter.showArchived) return false;
    if (!query) return true;
    return normalizeSearch(chat.displayName).includes(query) || normalizeSearch(chat.lastPreviewText).includes(query);
  });
}

export function totalUnread(chats: ChatRecord[]): number {
  return chats.reduce((sum, c) => sum + (c.unread > 0 ? c.unread : 0), 0);
}

/** Busca contactos por nombre, notify o teléfono. */
export function searchContacts(contacts: ContactRecord[], query: string, limit = 50): ContactRecord[] {
  const q = normalizeSearch(query.trim());
  const filtered = q
    ? contacts.filter((c) => normalizeSearch(`${c.name ?? ''} ${c.notify ?? ''} ${c.phone ?? ''}`).includes(q))
    : contacts;
  return filtered.slice(0, limit);
}

/**
 * JIDs con los que WhatsApp identifica a la propia cuenta.
 *
 * Son tres y hay que probarlos todos: `meJid` (teléfono), `meLid` (el
 * identificador opaco, que puede llegar vacío) y el literal `'me'`, que es lo
 * que usa el optimista local cuando aún no hay socket. Antes esto se escribía
 * a mano en tres sitios y uno de ellos comparaba contra un JID inexistente, así
 * que la reacción propia no se reconocía nunca.
 */
export function ownReactionJids(meJid: string | null | undefined, meLid: string | null | undefined): string[] {
  const jids = [meJid, meLid, 'me'].filter((j): j is string => Boolean(j));
  return [...new Set(jids)];
}

/**
 * Emoji con el que la propia cuenta reaccionó a un mensaje, o `null`.
 *
 * `reactions` es un mapa `jid → emoji`, y una misma cuenta reacciona una sola
 * vez, así que basta con el primer JID propio que aparezca.
 */
export function ownReaction(
  reactions: Record<string, string>,
  meJid: string | null | undefined,
  meLid: string | null | undefined,
): string | null {
  const propios = ownReactionJids(meJid, meLid);
  for (const [jid, emoji] of Object.entries(reactions)) {
    if (propios.includes(jid) && emoji) return emoji;
  }
  return null;
}

/**
 * Índice del emoji propio dentro de la lista rápida del selector.
 *
 * Si la propia reacción no está en la lista (o no hay reacción propia) devuelve
 * 0, que es la posición inicial razonable del selector. Se usa `Math.max(0, …)`
 * y no `-1` porque el selector no tiene una posición "ninguna".
 */
export function reactionIndexFor(
  reactions: Record<string, string>,
  meJid: string | null | undefined,
  meLid: string | null | undefined,
  quick: readonly string[],
): number {
  const mine = ownReaction(reactions, meJid, meLid);
  if (!mine) return 0;
  const idx = quick.indexOf(mine);
  return idx >= 0 ? idx : 0;
}

/** Agrupa reacciones por emoji conservando el orden de aparición. */
export function summarizeReactions(reactions: Record<string, string>): Array<{ emoji: string; count: number }> {
  const order: string[] = [];
  const counts = new Map<string, number>();
  for (const emoji of Object.values(reactions)) {
    if (!emoji) continue;
    if (!counts.has(emoji)) {
      counts.set(emoji, 0);
      order.push(emoji);
    }
    counts.set(emoji, (counts.get(emoji) ?? 0) + 1);
  }
  return order.map((emoji) => ({ emoji, count: counts.get(emoji) ?? 0 }));
}
