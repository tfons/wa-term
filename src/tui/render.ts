import { summarizeReactions } from '../store/derive.js';
import type { MessageRecord } from '../store/types.js';
import {
  formatBytes,
  formatClock,
  formatDateSeparator,
  formatDuration,
  dayKey,
  statusTicks,
  truncate,
  truncateKeep,
  wrapText,
} from '../util/format.js';
import { mediaLabel } from '../whatsapp/content.js';
import type { Tone } from './theme.js';

/** Una línea ya estilizada y recortada al ancho del panel. */
export interface RenderLine {
  text: string;
  tone?: Tone;
  bold?: boolean;
  italic?: boolean;
  inverse?: boolean;
  msgId?: string;
}

export interface RenderMessagesOptions {
  /** Ancho interior del panel de conversación. */
  width: number;
  isGroup: boolean;
  selectedId?: string | null;
  /** Nombre visible de un JID (contacto, "Tú", etc.). */
  nameOf: (jid: string) => string;
  nowMs?: number;
  showReactions?: boolean;
}

function indentLines(lines: string[], indent: number, tone: Tone | undefined, msgId: string, selected: boolean, bold = false): RenderLine[] {
  const pad = ' '.repeat(indent);
  return lines.map((text) => ({ text: pad + text, tone, bold, msgId, inverse: selected }));
}

function separatorLine(label: string, width: number): RenderLine {
  const middle = ` ${label} `;
  const remaining = Math.max(0, width - middle.length);
  const left = Math.floor(remaining / 2);
  const right = remaining - left;
  const dashes = (n: number) => '─'.repeat(Math.max(0, n));
  const line = (remaining >= 4 ? `${dashes(Math.max(0, left - 1))}${middle}${dashes(Math.max(0, right - 1))}` : label);
  return { text: truncateKeep(line, width), tone: 'dim' };
}

function mediaHeader(msg: MessageRecord): string {
  const m = msg.media;
  // mediaLabel devuelve "[Foto]"; aquí las etiquetas van dentro de "[...]".
  const label = mediaLabel(msg.type).replace(/^\[|\]$/g, '');
  const previewable = msg.type === 'image' || msg.type === 'sticker';
  const viewOnce = msg.viewOnce || !!m?.viewOnce;
  const parts: string[] = [viewOnce ? `${label} de una sola vez` : label];

  switch (msg.type) {
    case 'image':
    case 'video':
      if (m?.seconds) parts.push(formatDuration(m.seconds));
      if (m?.width && m?.height) parts.push(`${m.width}×${m.height}`);
      break;
    case 'voice':
    case 'audio':
      if (m?.seconds) parts.push(formatDuration(m.seconds));
      break;
    case 'sticker':
      if (m?.width && m?.height) parts.push(`${m.width}×${m.height}`);
      break;
    case 'document': {
      const doc = [m?.fileName, m?.fileLength ? `(${formatBytes(m.fileLength)})` : ''].filter(Boolean).join(' ');
      if (doc) parts.push(doc);
      break;
    }
    default:
      break;
  }

  // Estado de la caché local y cómo abrirlo.
  switch (msg.mediaState) {
    case 'pending':
      parts.push('descargando…');
      break;
    case 'missing':
      parts.push('ya no disponible');
      break;
    case 'error':
      parts.push('error al descargar', 'Alt+V reintentar');
      break;
    case 'downloaded':
      parts.push(previewable ? 'guardada' : 'descargada', previewable ? 'Alt+V para ver' : 'Alt+V para abrir');
      break;
    default:
      parts.push(previewable ? 'Alt+V para ver' : 'Alt+V para abrir');
      break;
  }

  return `[${parts.join(' · ')}]`;
}

/**
 * Convierte la lista de mensajes en líneas de terminal con separadores de día,
 * citas, reacciones, acuses y selección. Es una función pura (testeable).
 */
export function renderMessageLines(messages: MessageRecord[], opts: RenderMessagesOptions): RenderLine[] {
  const width = Math.max(20, Math.floor(opts.width));
  const bodyWidth = Math.max(8, width - 4);
  const lines: RenderLine[] = [];
  let previousDay = '';

  for (const msg of messages) {
    const selected = !!opts.selectedId && opts.selectedId === msg.id;
    const msgId = msg.id;
    const ts = msg.timestamp;

    const day = dayKey(ts);
    if (day !== previousDay) {
      if (previousDay !== '') lines.push({ text: '', msgId: undefined });
      lines.push(separatorLine(formatDateSeparator(ts, opts.nowMs ?? Date.now()), width));
      previousDay = day;
    }

    const own = msg.fromMe;
    const deleted = msg.deleted || msg.type === 'deleted';
    const author = own ? 'Tú' : opts.nameOf(msg.senderJid);
    const clock = formatClock(ts);
    const ticks = own && !deleted ? statusTicks(msg.status) : '';
    const edited = msg.editedAt ? ' · editado' : '';
    const suffix = [ticks, edited.trim()].filter(Boolean).join(' ');
    const marker = selected ? '▸ ' : '  ';
    const fixed = 2 + clock.length + 1 + (suffix ? 1 + suffix.length : 0);
    const authorText = truncate(author, Math.max(4, width - fixed));
    const headerText = `${marker}${clock} ${authorText}${suffix ? ` ${suffix}` : ''}`;
    const tone: Tone | undefined = deleted ? 'dim' : own ? 'own' : undefined;

    lines.push({
      text: truncateKeep(headerText, width),
      tone,
      bold: !deleted && !own && opts.isGroup,
      italic: deleted,
      inverse: selected,
      msgId,
    });

    if (msg.quoted && !deleted) {
      const quotedAuthor = opts.nameOf(msg.quoted.senderJid ?? '');
      const quotedText = msg.quoted.body || '…';
      const quoteLine = `│ ${quotedAuthor}: ${quotedText}`;
      for (const wrapped of wrapText(quoteLine, bodyWidth)) {
        lines.push({ text: '  ' + wrapped, tone: 'dim', italic: true, msgId, inverse: selected });
      }
    }

    if (deleted) {
      lines.push(...indentLines(['🚫 Mensaje eliminado'], 4, 'dim', msgId, selected));
    } else {
      switch (msg.type) {
        case 'text':
        case 'unknown':
        case 'location':
        case 'contact':
        case 'poll': {
          const wrapped = wrapText(msg.body || '', bodyWidth);
          lines.push(...indentLines(wrapped, 4, own ? 'own' : undefined, msgId, selected));
          break;
        }
        case 'image':
        case 'video':
        case 'document':
        case 'voice':
        case 'audio':
        case 'sticker': {
          const header = mediaHeader(msg);
          lines.push(...indentLines(wrapText(header, bodyWidth), 4, 'accent', msgId, selected));
          if (msg.body) {
            lines.push(...indentLines(wrapText(msg.body, bodyWidth), 4, own ? 'own' : undefined, msgId, selected));
          }
          break;
        }
        default: {
          const wrapped = wrapText(msg.body || '', bodyWidth);
          lines.push(...indentLines(wrapped, 4, own ? 'own' : undefined, msgId, selected));
        }
      }
    }

    if (opts.showReactions !== false && !deleted) {
      const summary = summarizeReactions(msg.reactions);
      if (summary.length > 0) {
        const text = summary.map((r) => (r.count > 1 ? `${r.emoji} ${r.count}` : r.emoji)).join('  ');
        lines.push({ text: '    ' + truncateKeep(text, bodyWidth), tone: 'accent', msgId, inverse: selected });
      }
    }
  }

  return lines;
}

/**
 * Devuelve la ventana visible de líneas: muestra el final de la conversación
 * o, si hay un mensaje seleccionado más antiguo, las líneas que terminan en él.
 */
export function windowLines(lines: RenderLine[], height: number, selectedId?: string | null): RenderLine[] {
  const h = Math.max(1, Math.floor(height));
  if (lines.length <= h) return lines;
  let end = lines.length - 1;
  if (selectedId) {
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i]!.msgId === selectedId) {
        end = i;
        break;
      }
    }
  }
  // Si el mensaje seleccionado es el último, mostrar el final natural.
  const start = Math.max(0, end - h + 1);
  return lines.slice(start, start + h);
}

/** Índice de la ventana visible para una lista de chats. */
export function windowStart(selectedIndex: number, listLength: number, visibleHeight: number): number {
  const h = Math.max(1, visibleHeight);
  if (listLength <= h) return 0;
  const center = selectedIndex - Math.floor(h / 2);
  return Math.min(Math.max(0, center), listLength - h);
}
