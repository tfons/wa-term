import { describe, expect, it } from 'vitest';
import {
  centerVisible,
  formatBytes,
  formatChatTime,
  formatClock,
  formatDateSeparator,
  formatDuration,
  normalizeSearch,
  padEndVisible,
  padStartVisible,
  statusTicks,
  truncate,
  truncateStart,
  visibleWidth,
  wrapText,
} from '../src/util/format.js';

describe('format', () => {
  it('calcula el ancho visible con emojis y CJK', () => {
    expect(visibleWidth('hola')).toBe(4);
    expect(visibleWidth('👍')).toBe(2);
    expect(visibleWidth('中文')).toBe(4);
  });

  it('trunca respetando el ancho visible y añade elipsis', () => {
    expect(truncate('hola mundo', 6)).toBe('hola …');
    expect(truncate('hola', 10)).toBe('hola');
    expect(truncate('hola mundo', 0)).toBe('');
    expect(truncate('😀😀😀😀', 5)).toBe('😀😀…');
    expect(visibleWidth(truncate('😀😀😀😀', 5))).toBeLessThanOrEqual(5);
    expect(truncate('  varias   espacios  ', 30)).toBe('varias espacios');
  });

  it('trunca por el inicio conservando el final', () => {
    expect(truncateStart('abcdefghij', 5)).toBe('…ghij');
    expect(truncateStart('abc', 5)).toBe('abc');
    expect(truncateStart('😀😀😀😀', 5)).toBe('…😀😀');
  });

  it('rellena y centra según ancho visible', () => {
    expect(padEndVisible('ab', 5)).toBe('ab   ');
    expect(padStartVisible('ab', 5)).toBe('   ab');
    expect(centerVisible('ab', 6)).toBe('  ab');
    expect(centerVisible('👍', 4)).toBe(' 👍');
    expect(visibleWidth(centerVisible('hola', 11) + 'hola')).toBeLessThanOrEqual(11);
    expect(padEndVisible('👍', 4)).toBe('👍  ');
  });

  it('envuelve texto por ancho visible', () => {
    expect(wrapText('hola mundo', 5)).toEqual(['hola', 'mundo']);
    expect(wrapText('uno dos tres', 7)).toEqual(['uno dos', 'tres']);
    expect(wrapText('a\n\nb', 10)).toEqual(['a', '', 'b']);
    expect(wrapText('', 10)).toEqual(['']);
    expect(wrapText('😀😀😀', 4)).toEqual(['😀😀', '😀']);
    expect(wrapText('supercalifragilistico', 6)).toEqual(['superc', 'alifra', 'gilist', 'ico']);
    for (const line of wrapText('texto con palabras largas como supercalifragilisticoespialidoso', 9)) {
      expect(visibleWidth(line)).toBeLessThanOrEqual(9);
    }
  });

  it('formatea horas y fechas relativas', () => {
    const now = new Date(2026, 11, 16, 15, 30, 0).getTime();
    const morning = new Date(2026, 11, 16, 9, 5, 0).getTime() / 1000;
    const yesterday = new Date(2026, 11, 15, 23, 0, 0).getTime() / 1000;
    const threeDaysAgo = new Date(2026, 11, 13, 12, 0, 0).getTime() / 1000;
    const lastYear = new Date(2025, 0, 2, 12, 0, 0).getTime() / 1000;

    expect(formatClock(morning)).toBe('09:05');
    expect(formatChatTime(morning, now)).toBe('09:05');
    expect(formatChatTime(yesterday, now)).toBe('ayer');
    expect(formatChatTime(threeDaysAgo, now)).toBe('dom');
    expect(formatChatTime(lastYear, now)).toBe('02/01/25');
    expect(formatChatTime(null, now)).toBe('');

    expect(formatDateSeparator(morning, now)).toBe('Hoy');
    expect(formatDateSeparator(yesterday, now)).toBe('Ayer');
    expect(formatDateSeparator(lastYear, now)).toBe('2 ene 2025');
  });

  it('formatea tamaños, duraciones, ticks y búsqueda', () => {
    expect(formatBytes(0)).toBe('');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
    expect(formatDuration(7)).toBe('0:07');
    expect(formatDuration(75)).toBe('1:15');
    expect(statusTicks('pending')).toBe('🕓');
    expect(statusTicks('sent')).toBe('✓');
    expect(statusTicks('delivered')).toBe('✓✓');
    expect(statusTicks('read')).toBe('✓✓');
    expect(statusTicks('error')).toBe('⚠');
    expect(normalizeSearch('Ñoño ACENTUADO')).toBe('nono acentuado');
  });
});
