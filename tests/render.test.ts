import { describe, expect, it } from 'vitest';
import { renderMessageLines, windowLines, windowStart } from '../src/tui/render.js';
import type { MessageRecord } from '../src/store/types.js';
import { visibleWidth } from '../src/util/format.js';
import { ownReaction, ownReactionJids, reactionIndexFor } from '../src/store/derive.js';

const CHAT = '5491133333333@s.whatsapp.net';
const OTHER = '5491144444444@s.whatsapp.net';
const GROUP = '120363000000000000@g.us';
const ME = '5491100000000@s.whatsapp.net';

function rec(partial: Partial<MessageRecord>): MessageRecord {
  return {
    id: 'm',
    chatJid: CHAT,
    senderJid: CHAT,
    fromMe: false,
    type: 'text',
    body: 'hola',
    timestamp: new Date(2026, 11, 16, 10, 5, 0).getTime() / 1000,
    status: 'read',
    quoted: null,
    media: null,
    reactions: {},
    deleted: false,
    editedAt: null,
    raw: null,
    viewOnce: false,
    mediaState: 'none',
    mediaPath: null,
    mediaBytes: null,
    downloadedAt: null,
    viewOnceViewed: false,
    ...partial,
  };
}

const NOW = new Date(2026, 11, 16, 15, 30, 0).getTime();
const nameOf = (jid: string) => (jid === ME ? 'Tú' : jid === CHAT ? 'Ana' : jid === OTHER ? 'Beto' : 'Alguien');

describe('renderMessageLines', () => {
  it('dibuja separador de día, cabecera con hora y autor, y cuerpo indentado', () => {
    const lines = renderMessageLines([rec({})], { width: 50, isGroup: false, nameOf, nowMs: NOW });
    expect(lines[0]).toMatchObject({ tone: 'dim' });
    expect(lines[0]!.text).toContain('Hoy');
    expect(lines[1]).toMatchObject({ text: '  10:05 Ana', msgId: 'm' });
    expect(lines[2]).toMatchObject({ text: '   hola ', msgId: 'm' });
  });

  it('marca mensajes propios, ticks, editados y selección', () => {
    const lines = renderMessageLines(
      [rec({ id: 'a', fromMe: true, senderJid: ME, body: 'mío', status: 'delivered', editedAt: 1 }), rec({ id: 'b', fromMe: true, senderJid: ME, body: 'leído', status: 'read' })],
      { width: 60, isGroup: false, nameOf, nowMs: NOW, selectedId: 'a' },
    );
    const own = lines.filter((l) => l.msgId === 'a');
    expect(own[0]).toMatchObject({ tone: 'own', inverse: true });
    expect(own[0]!.text).toBe('▸ 10:05 Tú ✓✓ editado');
    expect(own[1]).toMatchObject({ tone: 'own', inverse: true, text: expect.stringMatching(/^▏  mío /) });
    expect(own[1]!.text).toContain('10:05');
    // 'b' va agrupado con 'a' (mismo autor, mismo día): no repite cabecera y su
    // cuerpo hereda el desplazamiento del bloque propio. La hora+ ticks sí van
    // al final de la burbuja propia (estilo WhatsApp).
    const other = lines.filter((l) => l.msgId === 'b');
    expect(other.some((l) => l.text.includes('10:05') && !l.text.startsWith('  10:05'))).toBe(true);
    expect(other[other.length - 1]!.text).toMatch(/^▏  leído /);
    expect(other[other.length - 1]!.text).toContain('10:05');
    expect(other.every((l) => l.inverse === false)).toBe(true);
  });

  it('incluye remitente en grupos y cita del mensaje respondido', () => {
    const lines = renderMessageLines(
      [rec({ id: 'g', chatJid: GROUP, senderJid: OTHER, body: 'respuesta', quoted: { id: 'x', senderJid: CHAT, body: 'pregunta' } })],
      { width: 60, isGroup: true, nameOf, nowMs: NOW },
    );
    expect(lines[1]!.text).toBe('  10:05 Beto');
    expect(lines[1]!.bold).toBe(true);
    expect(lines[2]!.text).toContain('│ Ana: pregunta');
    expect(lines[2]!.tone).toBe('dim');
    expect(lines[3]!.text).toBe('   respuesta ');
  });

  it('muestra medios, notas de voz, eliminados y reacciones', () => {
    const lines = renderMessageLines(
      [
        rec({ id: 'img', type: 'image', body: 'mira', media: { mimetype: 'image/jpeg', width: 800, height: 600 } }),
        rec({ id: 'doc', type: 'document', body: '', media: { fileName: 'cf.pdf', fileLength: 2048 } }),
        rec({ id: 'voice', type: 'voice', body: '', media: { seconds: 75 } }),
        rec({ id: 'del', type: 'deleted', deleted: true, body: '', reactions: { a: '👍' } }),
        rec({ id: 'rx', body: 'reaccionado', reactions: { a: '👍', b: '👍', c: '❤️' } }),
      ],
      { width: 60, isGroup: false, nameOf, nowMs: NOW },
    );
    const bodyOf = (id: string) => lines.filter((l) => l.msgId === id).map((l) => l.text);
    expect(bodyOf('img')).toContain('   [Foto · 800×600 · Alt+V para ver] ');
    expect(bodyOf('img')).toContain('   mira ');
    expect(bodyOf('doc')).toContain('   [Documento · cf.pdf (2.0 KB) · Alt+V para abrir] ');
    expect(bodyOf('voice')).toContain('   [Nota de voz · 1:15 · Alt+V para abrir] ');
    expect(bodyOf('del')).toContain('      🚫 Mensaje eliminado');
    expect(bodyOf('del').some((t) => t.includes('👍'))).toBe(false);
    expect(bodyOf('rx')).toContain('      👍 2  ❤️');
  });

  it('etiqueta medios de una sola vez y su estado en la caché local', () => {
    const lines = renderMessageLines(
      [
        rec({
          id: 'vo',
          type: 'image',
          body: 'secreto',
          media: { mimetype: 'image/jpeg', width: 1280, height: 720, viewOnce: true },
          viewOnce: true,
          mediaState: 'downloaded',
        }),
        rec({ id: 'pending', type: 'image', mediaState: 'pending', media: { width: 10, height: 10 } }),
        rec({ id: 'missing', type: 'image', mediaState: 'missing', media: { width: 10, height: 10 } }),
        rec({ id: 'error', type: 'video', mediaState: 'error', media: { seconds: 5 } }),
        rec({ id: 'sticker', type: 'sticker', mediaState: 'downloaded', media: { mimetype: 'image/webp', width: 512, height: 512 } }),
      ],
      { width: 90, isGroup: false, nameOf, nowMs: NOW },
    );
    const bodyOf = (id: string) => lines.filter((l) => l.msgId === id).map((l) => l.text);
    expect(bodyOf('vo')).toContain('   [Foto de una sola vez · 1280×720 · guardada · Alt+V para ver] ');
    expect(bodyOf('vo')).toContain('   secreto ');
    expect(bodyOf('pending')).toContain('   [Foto · 10×10 · descargando…] ');
    expect(bodyOf('missing')).toContain('   [Foto · 10×10 · ya no disponible] ');
    expect(bodyOf('error')).toContain('   [Video · 0:05 · error al descargar · Alt+V reintentar] ');
    expect(bodyOf('sticker')).toContain('   [Sticker · 512×512 · guardada · Alt+V para ver] ');
  });

  it('separa días distintos y respeta el ancho máximo', () => {
    const day1 = new Date(2026, 11, 15, 23, 0, 0).getTime() / 1000;
    const day2 = new Date(2026, 11, 16, 1, 0, 0).getTime() / 1000;
    const lines = renderMessageLines(
      [rec({ id: 'a', timestamp: day1, body: 'una frase bastante larga que debe envolverse en varias líneas sin pasarse del ancho' }), rec({ id: 'b', timestamp: day2 })],
      { width: 34, isGroup: false, nameOf, nowMs: NOW },
    );
    expect(lines.some((l) => l.text.includes('Ayer'))).toBe(true);
    expect(lines.some((l) => l.text.includes('Hoy'))).toBe(true);
    for (const line of lines) expect(visibleWidth(line.text)).toBeLessThanOrEqual(34);
  });
});

describe('ventanas de líneas', () => {
  it('muestra el final por defecto y termina en el mensaje seleccionado', () => {
    const lines = Array.from({ length: 10 }, (_, i) => ({ text: `linea ${i}`, msgId: i < 5 ? 'a' : 'b' }));
    expect(windowLines(lines, 3).map((l) => l.text)).toEqual(['linea 7', 'linea 8', 'linea 9']);
    expect(windowLines(lines, 3, 'a').map((l) => l.text)).toEqual(['linea 2', 'linea 3', 'linea 4']);
    expect(windowLines(lines, 50).length).toBe(10);
    expect(windowLines(lines, 3, 'inexistente').map((l) => l.text)).toEqual(['linea 7', 'linea 8', 'linea 9']);
  });

  it('calcula el inicio de la ventana de chats', () => {
    expect(windowStart(0, 3, 5)).toBe(0);
    expect(windowStart(0, 20, 5)).toBe(0);
    expect(windowStart(10, 20, 5)).toBe(8);
    expect(windowStart(19, 20, 5)).toBe(15);
    expect(windowStart(2, 20, 1)).toBe(2);
  });
});

describe('reacción propia', () => {
  const ME = '5491100000000@s.whatsapp.net';
  const ME_LID = '99887766554433@lid';
  const OTRO = '5491144444444@s.whatsapp.net';
  const QUICK = ['👍', '❤️', '😂', '😮'] as const;

  it('encuentra la reacción propia por el JID de teléfono', () => {
    expect(ownReaction({ [ME]: '❤️', [OTRO]: '👍' }, ME, ME_LID)).toBe('❤️');
  });

  it('encuentra la reacción propia por el LID', () => {
    // Este era el caso que fallaba: el mensaje llegaba con LID y la comparación
    // solo miraba el JID de teléfono.
    expect(ownReaction({ [ME_LID]: '😂' }, ME, ME_LID)).toBe('😂');
  });

  it('encuentra la reacción optimista guardada como "me"', () => {
    expect(ownReaction({ me: '😮' }, ME, ME_LID)).toBe('😮');
  });

  it('devuelve null cuando no hay reacción propia', () => {
    expect(ownReaction({ [OTRO]: '👍' }, ME, ME_LID)).toBeNull();
    expect(ownReaction({}, ME, ME_LID)).toBeNull();
  });

  it('tolera que el LID venga vacío o nulo', () => {
    expect(ownReaction({ [ME]: '👍' }, ME, '')).toBe('👍');
    expect(ownReaction({ [ME]: '👍' }, ME, null)).toBe('👍');
    expect(ownReaction({ [ME]: '👍' }, ME, undefined)).toBe('👍');
  });

  it('no confunde una reacción vacía con una propia', () => {
    expect(ownReaction({ [ME]: '' }, ME, ME_LID)).toBeNull();
  });

  it('ownReactionJids no repite JIDs y descarta los vacíos', () => {
    expect(ownReactionJids(ME, ME)).toEqual([ME, 'me']);
    expect(ownReactionJids('', null)).toEqual(['me']);
    expect(ownReactionJids(ME, ME_LID).sort()).toEqual([ME, ME_LID, 'me'].sort());
  });

  it('reactionIndexFor devuelve la posición del emoji propio', () => {
    expect(reactionIndexFor({ [ME]: '😂' }, ME, ME_LID, QUICK)).toBe(2);
    expect(reactionIndexFor({ [ME_LID]: '😮' }, ME, ME_LID, QUICK)).toBe(3);
  });

  it('reactionIndexFor cae a 0 sin reacción propia o si el emoji no está en la lista', () => {
    expect(reactionIndexFor({ [OTRO]: '😂' }, ME, ME_LID, QUICK)).toBe(0);
    expect(reactionIndexFor({ [ME]: '🚀' }, ME, ME_LID, QUICK)).toBe(0);
  });
});
