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
  visibleWidth,
  wrapText,
} from '../util/format.js';
import { mediaLabel } from '../whatsapp/content.js';
import type { Tone } from './theme.js';

/** Una línea ya estilizada y recortada al ancho del panel. */
export interface RenderLine {
  text: string;
  /** Alineación dentro del panel: 'left' (ajena), 'right' (propia), 'center' (separador). */
  align?: 'left' | 'right' | 'center';
  /** Si la línea es una burbuja de mensaje (fondo de color propio/ajeno). */
  bubble?: boolean;
  /** Si la burbuja es del propio usuario (derecha, verde). */
  bubbleOwn?: boolean;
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

/** Sangría del bloque de un mensaje: separa el contenido del borde del panel. */
const MSG_INDENT = 2;
/** Sangría del cuerpo respecto al encabezado del mensaje. */
const BODY_INDENT = 4;
/** Padding interior de cada burbuja (espacios a cada lado del texto). */
const BUBBLE_PAD = 1;

function indentLines(
  lines: string[],
  indent: number,
  tone: Tone | undefined,
  msgId: string,
  selected: boolean,
  bold = false,
  italic = false,
  gutter = '  ',
): RenderLine[] {
  const pad = gutter + ' '.repeat(Math.max(0, indent - visibleWidth(gutter)));
  return lines.map((text) => ({ text: pad + text, tone, bold, msgId, inverse: selected, italic }));
}

function separatorLine(label: string, width: number): RenderLine {
  // Separador de día sutil: solo una línea fina con la fecha centrada, en tono
  // dim para que no compita con los mensajes. Los guías de ambos lados sirven
  // de respiro visual sin llenar la anchura.
  const middle = ` ${label} `;
  const remaining = Math.max(0, width - middle.length);
  const left = Math.floor(remaining / 2);
  const right = remaining - left;
  const dash = (n: number) => '─'.repeat(Math.max(0, n));
  const line = remaining >= 4
    ? `${dash(Math.max(0, left - 1))}${middle}${dash(Math.max(0, right - 1))}`
    : label;
  return { text: truncateKeep(line, width), tone: 'dim', align: 'center' };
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

/** Devuelve las iniciales de un nombre para mostrar en el avatar. */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0] + parts[parts.length - 1]![0]).toUpperCase();
}

/**
 * Convierte la lista de mensajes en líneas de terminal con separadores de día,
 * citas, reacciones, acuses y selección. Es una función pura (testeable).
 */
export function renderMessageLines(messages: MessageRecord[], opts: RenderMessagesOptions): RenderLine[] {
  const width = Math.max(20, Math.floor(opts.width));
  const lines: RenderLine[] = [];
  let previousDay = '';
  let previousAuthor = '';

  for (const msg of messages) {
    const selected = !!opts.selectedId && opts.selectedId === msg.id;
    const msgId = msg.id;
    const ts = msg.timestamp;

    const day = dayKey(ts);
    const newDay = day !== previousDay;
    if (newDay) {
      if (previousDay !== '') lines.push({ text: '', msgId: undefined });
      lines.push(separatorLine(formatDateSeparator(ts, opts.nowMs ?? Date.now()), width));
      previousDay = day;
    }

    const own = msg.fromMe;
    const deleted = msg.deleted || msg.type === 'deleted';
    const author = own ? 'Tú' : opts.nameOf(msg.senderJid);

    // Agrupación: dos mensajes seguidos del mismo autor dentro del mismo día
    // son una sola intervención. Repetir el nombre en cada uno convierte una
    // conversación en una lista de cabeceras y esconde lo que importa, que es
    // el texto. Basta con dejar un poco de aire entre bloques.
    //
    // El primer mensaje de la lista nunca agrupa: `previousAuthor` arranca
    // vacío, así que ningún autor real coincide con él.
    const sameAuthor = author === previousAuthor && !newDay;
    const grouped = sameAuthor && !deleted;

    const blockIndent = MSG_INDENT;
    const gutter = own ? '▏ ' : '  ';
    const available = Math.max(12, width - blockIndent);
    const bodyWidth = Math.max(8, available - (BODY_INDENT - MSG_INDENT));
    const clock = formatClock(ts);
    const ticks = own && !deleted ? statusTicks(msg.status) : '';
    const edited = msg.editedAt ? 'editado' : '';
    const suffix = [ticks, edited].filter(Boolean).join(' ');

    if (!grouped) {
      // El aire entre bloques distintos es lo que hace legible el agrupado;
      // sin él, dos mensajes seguidos parecen uno con dos párrafos.
      if (!newDay && lines.length > 0) lines.push({ text: '', msgId: undefined });
      const marker = selected ? '▸ ' : gutter;
      const fixed = visibleWidth(marker) + clock.length + 1 + (author ? 1 + author.length : 0) + (suffix ? 1 + suffix.length : 0);
      const authorText = truncate(author, Math.max(4, available - fixed));
      const headerText = `${marker}${clock} ${authorText}${suffix ? ` ${suffix}` : ''}`;
      const tone: Tone | undefined = deleted ? 'dim' : own ? 'own' : undefined;
      lines.push({
        text: truncateKeep(headerText, width),
        tone,
        bold: !deleted && !own && opts.isGroup,
        italic: deleted,
        inverse: selected,
        msgId,
        align: own ? 'right' : 'left',
      });
    }

    if (msg.quoted && !deleted) {
      const quotedAuthor = opts.nameOf(msg.quoted.senderJid ?? '');
      const quotedText = msg.quoted.body || '…';
      const quoteLine = `│ ${quotedAuthor}: ${quotedText}`;
      for (const wrapped of wrapText(quoteLine, bodyWidth)) {
        lines.push({
          text: gutter + ' '.repeat(Math.max(0, blockIndent + 2 - visibleWidth(gutter))) + wrapped,
          tone: 'dim',
          italic: true,
          msgId,
          inverse: selected,
          align: own ? 'right' : 'left',
        });
      }
    }

    if (deleted) {
      lines.push(
        ...indentLines(['🚫 Mensaje eliminado'], blockIndent + BODY_INDENT, 'dim', msgId, selected, false, true, gutter),
      );
    } else {
      const bodyTone: Tone | undefined = own ? 'own' : undefined;
      switch (msg.type) {
        case 'text':
        case 'unknown':
        case 'location':
        case 'contact':
        case 'poll': {
          const wrapped = wrapText(msg.body || '', bodyWidth);
          const bubbleLines: RenderLine[] = [];
          const lastIdx = wrapped.length - 1;
          for (const [i, w] of wrapped.entries()) {
            const padInner = ' '.repeat(BUBBLE_PAD);
            let padded = `${padInner}${w}${padInner}`;
            // En mensajes propios, la hora y los ticks van al final de la última
            // línea de la burbuja, alineados a la derecha (estilo WhatsApp).
            if (own && i === lastIdx && !deleted) {
              const meta = `${clock}${suffix ? ` ${suffix}` : ''}`;
              const metaLen = visibleWidth(meta);
              const padLen = Math.max(0, bodyWidth - visibleWidth(padded) - metaLen);
              padded = `${padded}${' '.repeat(padLen)}${meta}`;
            }
            bubbleLines.push({
              text: gutter + padded,
              tone: bodyTone,
              msgId,
              inverse: selected,
              bubble: true,
              bubbleOwn: own,
              align: own ? 'right' : 'left',
            });
          }
          lines.push(...bubbleLines);
          break;
        }
        case 'image':
        case 'video':
        case 'document':
        case 'voice':
        case 'audio':
        case 'sticker': {
          const header = mediaHeader(msg);
          const bubbleLines: RenderLine[] = [];
          const lastIdx = wrapText(header, bodyWidth).length - 1;
          const wrappedHeader = wrapText(header, bodyWidth);
          for (const [i, w] of wrappedHeader.entries()) {
            const padInner = ' '.repeat(BUBBLE_PAD);
            let padded = `${padInner}${w}${padInner}`;
            if (own && i === lastIdx && !deleted) {
              const meta = `${clock}${suffix ? ` ${suffix}` : ''}`;
              const metaLen = visibleWidth(meta);
              const padLen = Math.max(0, bodyWidth - visibleWidth(padded) - metaLen);
              padded = `${padded}${' '.repeat(padLen)}${meta}`;
            }
            bubbleLines.push({
              text: gutter + padded,
              tone: 'accent',
              msgId,
              inverse: selected,
              bubble: true,
              bubbleOwn: own,
              align: own ? 'right' : 'left',
            });
          }
          lines.push(...bubbleLines);
          if (msg.body) {
            const captionLines: RenderLine[] = [];
            const wrappedCaption = wrapText(msg.body, bodyWidth);
            const lastIdx = wrappedCaption.length - 1;
            for (const [i, w] of wrappedCaption.entries()) {
              const padInner = ' '.repeat(BUBBLE_PAD);
              let padded = `${padInner}${w}${padInner}`;
              if (own && i === lastIdx && !deleted) {
                const meta = `${clock}${suffix ? ` ${suffix}` : ''}`;
                const metaLen = visibleWidth(meta);
                const padLen = Math.max(0, bodyWidth - visibleWidth(padded) - metaLen);
                padded = `${padded}${' '.repeat(padLen)}${meta}`;
              }
              captionLines.push({
                text: gutter + padded,
                tone: bodyTone,
                msgId,
                inverse: selected,
                bubble: true,
                bubbleOwn: own,
                align: own ? 'right' : 'left',
              });
            }
            lines.push(...captionLines);
          }
          break;
        }
        default: {
          const wrapped = wrapText(msg.body || '', bodyWidth);
          const bubbleLines: RenderLine[] = [];
          const lastIdx = wrapped.length - 1;
          for (const [i, w] of wrapped.entries()) {
            const padInner = ' '.repeat(BUBBLE_PAD);
            let padded = `${padInner}${w}${padInner}`;
            if (own && i === lastIdx && !deleted) {
              const meta = `${clock}${suffix ? ` ${suffix}` : ''}`;
              const metaLen = visibleWidth(meta);
              const padLen = Math.max(0, bodyWidth - visibleWidth(padded) - metaLen);
              padded = `${padded}${' '.repeat(padLen)}${meta}`;
            }
            bubbleLines.push({
              text: gutter + padded,
              tone: bodyTone,
              msgId,
              inverse: selected,
              bubble: true,
              bubbleOwn: own,
              align: own ? 'right' : 'left',
            });
          }
          lines.push(...bubbleLines);
        }
      }
    }

    if (opts.showReactions !== false && !deleted) {
      const summary = summarizeReactions(msg.reactions);
      if (summary.length > 0) {
        const text = summary.map((r) => (r.count > 1 ? `${r.emoji} ${r.count}` : r.emoji)).join('  ');
        lines.push({
          text: gutter + ' '.repeat(Math.max(0, blockIndent + BODY_INDENT - visibleWidth(gutter))) + truncateKeep(text, bodyWidth),
          tone: 'accent',
          msgId,
          inverse: selected,
          align: own ? 'right' : 'left',
        });
      }
    }

    previousAuthor = author;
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
