import stringWidth from 'string-width';

const graphemeSegmenter = new Intl.Segmenter('es', { granularity: 'grapheme' });

const WEEKDAYS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
const MONTHS = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];

/** Ancho visible (en celdas de terminal) de un texto. */
export function visibleWidth(text: string): number {
  return stringWidth(text);
}

function graphemes(text: string): string[] {
  return Array.from(graphemeSegmenter.segment(text), (s) => s.segment);
}

/** Recorta un texto a `width` celdas visibles añadiendo `…` si hace falta. */
export function truncate(text: string, width: number, ellipsis = '…'): string {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (width <= 0) return '';
  if (visibleWidth(clean) <= width) return clean;
  const ellipsisWidth = visibleWidth(ellipsis);
  const budget = Math.max(0, width - ellipsisWidth);
  let out = '';
  let used = 0;
  for (const g of graphemes(clean)) {
    const w = visibleWidth(g);
    if (used + w > budget) break;
    out += g;
    used += w;
  }
  return out + ellipsis;
}

/**
 * Recorta a `width` celdas visibles sin recortar ni colapsar espacios:
 * para líneas ya formateadas (cabeceras con sangría, separadores, etc.).
 */
export function truncateKeep(text: string, width: number, ellipsis = '…'): string {
  if (width <= 0) return '';
  if (visibleWidth(text) <= width) return text;
  const budget = Math.max(0, width - visibleWidth(ellipsis));
  let out = '';
  let used = 0;
  for (const g of graphemes(text)) {
    const w = visibleWidth(g);
    if (used + w > budget) break;
    out += g;
    used += w;
  }
  return out + ellipsis;
}

/** Recorta por la izquierda (útil para inputs largos): conserva el final. */
export function truncateStart(text: string, width: number, ellipsis = '…'): string {
  if (width <= 0) return '';
  if (visibleWidth(text) <= width) return text;
  const ellipsisWidth = visibleWidth(ellipsis);
  const budget = Math.max(0, width - ellipsisWidth);
  const parts = graphemes(text);
  let out = '';
  let used = 0;
  for (let i = parts.length - 1; i >= 0; i--) {
    const g = parts[i]!;
    const w = visibleWidth(g);
    if (used + w > budget) break;
    out = g + out;
    used += w;
  }
  return ellipsis + out;
}

export function padEndVisible(text: string, width: number): string {
  const w = visibleWidth(text);
  return w >= width ? text : text + ' '.repeat(width - w);
}

export function padStartVisible(text: string, width: number): string {
  const w = visibleWidth(text);
  return w >= width ? text : ' '.repeat(width - w) + text;
}

export function centerVisible(text: string, width: number): string {
  const w = visibleWidth(text);
  if (w >= width) return text;
  const left = Math.floor((width - w) / 2);
  return ' '.repeat(left) + text;
}

function splitGraphemeByWidth(text: string, maxWidth: number): [head: string, tail: string] {
  let head = '';
  let used = 0;
  const parts = graphemes(text);
  let index = 0;
  for (; index < parts.length; index++) {
    const g = parts[index]!;
    const w = visibleWidth(g);
    if (used + w > maxWidth && head !== '') break;
    head += g;
    used += w;
  }
  return [head, parts.slice(index).join('')];
}

/**
 * Envuelve texto respetando el ancho visible (emojis y CJK cuentan doble),
 * saltos de línea explícitos y palabras largas sin espacios.
 */
export function wrapText(text: string, maxWidth: number): string[] {
  const width = Math.max(1, Math.floor(maxWidth));
  const source = String(text ?? '').replace(/\r\n?/g, '\n');
  const out: string[] = [];

  for (const paragraph of source.split('\n')) {
    if (paragraph.trim() === '') {
      out.push('');
      continue;
    }
    const words = paragraph.split(/[ \t]+/).filter((w) => w.length > 0);
    let line = '';
    let started = false;

    const flush = () => {
      if (started) out.push(line);
      line = '';
      started = false;
    };

    for (const word of words) {
      if (!started) {
        let rest = word;
        while (visibleWidth(rest) > width) {
          const [head, tail] = splitGraphemeByWidth(rest, width);
          out.push(head);
          rest = tail;
        }
        line = rest;
        started = true;
      } else if (visibleWidth(line) + 1 + visibleWidth(word) <= width) {
        line += ' ' + word;
      } else {
        flush();
        let rest = word;
        while (visibleWidth(rest) > width) {
          const [head, tail] = splitGraphemeByWidth(rest, width);
          out.push(head);
          rest = tail;
        }
        line = rest;
        started = true;
      }
    }
    flush();
  }

  return out.length > 0 ? out : [''];
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Diferencia en días de calendario locales entre `tsSec` y `nowMs`. */
function calendarDayDiff(tsSec: number, nowMs: number): number {
  const then = new Date(tsSec * 1000);
  const now = new Date(nowMs);
  return Math.round((startOfDay(now) - startOfDay(then)) / 86_400_000);
}

/** HH:MM en hora local a partir de un timestamp en segundos. */
export function formatClock(tsSec: number): string {
  if (!tsSec || !Number.isFinite(tsSec)) return '';
  const d = new Date(tsSec * 1000);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** Hora compacta para la lista de chats: HH:MM, "ayer", día de semana o fecha. */
export function formatChatTime(tsSec: number | null | undefined, nowMs: number = Date.now()): string {
  if (!tsSec) return '';
  const diff = calendarDayDiff(tsSec, nowMs);
  const d = new Date(tsSec * 1000);
  if (diff <= 0) return formatClock(tsSec);
  if (diff === 1) return 'ayer';
  if (diff < 7) return WEEKDAYS[d.getDay()]!;
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${String(d.getFullYear()).slice(-2)}`;
}

/** Separador de día para la conversación: "Hoy", "Ayer" o "16 dic 2026". */
export function formatDateSeparator(tsSec: number, nowMs: number = Date.now()): string {
  const diff = calendarDayDiff(tsSec, nowMs);
  if (diff === 0) return 'Hoy';
  if (diff === 1) return 'Ayer';
  const d = new Date(tsSec * 1000);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** Clave de día local (para agrupar mensajes por fecha). */
export function dayKey(tsSec: number): string {
  const d = new Date(tsSec * 1000);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[unit]}`;
}

/** 75 → "1:15"; 7 → "0:07". */
export function formatDuration(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const m = Math.floor(s / 60);
  return `${m}:${pad2(s % 60)}`;
}

export function statusTicks(status: string): string {
  switch (status) {
    case 'pending':
      return '🕓';
    case 'sent':
      return '✓';
    case 'delivered':
      return '✓✓';
    case 'read':
    case 'played':
      return '✓✓';
    case 'error':
      return '⚠';
    default:
      return '';
  }
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = graphemes(parts[0]!)[0] ?? '?';
  const second = parts.length > 1 ? (graphemes(parts[parts.length - 1]!)[0] ?? '') : '';
  return (first + second).toUpperCase();
}

/** Normaliza para búsquedas: minúsculas y sin diacríticos. */
export function normalizeSearch(text: string): string {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}
