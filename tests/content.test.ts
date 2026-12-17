import { describe, expect, it } from 'vitest';
import { proto, type WAMessage } from '@whiskeysockets/baileys';
import {
  describeContent,
  extractInlineReaction,
  isViewOnceContent,
  normalizeEditedContent,
  normalizeMessage,
  shouldUpgradeStatus,
  statusFromCode,
  toNumber,
} from '../src/whatsapp/content.js';

const ME = '5491100000000@s.whatsapp.net';
const CHAT = '5491133333333@s.whatsapp.net';
const GROUP = '120363000000000000@g.us';

function raw(partial: Partial<WAMessage> & { key: WAMessage['key']; message: WAMessage['message'] }): WAMessage {
  return {
    messageTimestamp: 1_700_000_000,
    status: proto.WebMessageInfo.Status.SERVER_ACK,
    ...partial,
  } as WAMessage;
}

describe('content', () => {
  it('convierte números, Long y milisegundos', () => {
    expect(toNumber(42)).toBe(42);
    expect(toNumber({ toNumber: () => 7 })).toBe(7);
    expect(toNumber(null)).toBe(0);
    expect(normalizeMessage(raw({ key: { id: 'm1', remoteJid: CHAT, fromMe: false }, message: { conversation: 'hola' }, messageTimestamp: 1_700_000_000_000 as any }))?.timestamp).toBe(1_700_000_000);
  });

  it('mapea estados y solo permite avanzar', () => {
    expect(statusFromCode(0)).toBe('error');
    expect(statusFromCode(1)).toBe('pending');
    expect(statusFromCode(2)).toBe('sent');
    expect(statusFromCode(3)).toBe('delivered');
    expect(statusFromCode(4)).toBe('read');
    expect(statusFromCode(5)).toBe('played');
    expect(shouldUpgradeStatus('sent', 'delivered')).toBe(true);
    expect(shouldUpgradeStatus('read', 'delivered')).toBe(false);
    expect(shouldUpgradeStatus('read', 'error')).toBe(false);
    expect(shouldUpgradeStatus('sent', 'error')).toBe(true);
    expect(shouldUpgradeStatus('pending', 'sent')).toBe(true);
  });

  it('normaliza texto entrante en chat directo', () => {
    const msg = normalizeMessage(raw({ key: { id: 'm1', remoteJid: CHAT, fromMe: false }, message: { conversation: 'hola' } }), { meJid: ME });
    expect(msg).toMatchObject({
      id: 'm1',
      chatJid: CHAT,
      senderJid: CHAT,
      fromMe: false,
      type: 'text',
      body: 'hola',
      status: 'read',
      quoted: null,
      media: null,
      deleted: false,
      editedAt: null,
    });
  });

  it('normaliza texto extendido con cita', () => {
    const rawMsg = raw({
      key: { id: 'm2', remoteJid: CHAT, fromMe: false },
      message: {
        extendedTextMessage: {
          text: 'respuesta',
          contextInfo: {
            stanzaId: 'm1',
            participant: CHAT,
            quotedMessage: { conversation: 'pregunta original' },
          },
        },
      },
    });
    const msg = normalizeMessage(rawMsg)!;
    expect(msg.type).toBe('text');
    expect(msg.body).toBe('respuesta');
    expect(msg.quoted).toEqual({ id: 'm1', senderJid: CHAT, body: 'pregunta original' });
  });

  it('normaliza imágenes con caption y medios', () => {
    const msg = normalizeMessage(
      raw({
        key: { id: 'img', remoteJid: CHAT, fromMe: false },
        message: { imageMessage: { caption: 'mira', mimetype: 'image/jpeg', width: 800, height: 600, fileLength: 1234 } },
      }),
    )!;
    expect(msg.type).toBe('image');
    expect(msg.body).toBe('mira');
    expect(msg.media).toMatchObject({ mimetype: 'image/jpeg', width: 800, height: 600, fileLength: 1234 });
  });

  it('distingue nota de voz de audio y documentos', () => {
    const voice = normalizeMessage(raw({ key: { id: 'a1', remoteJid: CHAT }, message: { audioMessage: { ptt: true, seconds: 7, mimetype: 'audio/ogg' } } }))!;
    expect(voice.type).toBe('voice');
    expect(voice.media?.seconds).toBe(7);
    expect(voice.status).toBe('read'); // los mensajes entrantes no necesitan acuse propio
    const doc = normalizeMessage(
      raw({ key: { id: 'd1', remoteJid: CHAT }, message: { documentMessage: { fileName: 'cf.pdf', mimetype: 'application/pdf', fileLength: 2048, caption: 'factura' } } }),
    )!;
    expect(doc.type).toBe('document');
    expect(doc.body).toBe('factura');
    expect(doc.media).toMatchObject({ fileName: 'cf.pdf', fileLength: 2048 });
  });

  it('normaliza encuestas, ubicación y contactos', () => {
    const poll = normalizeMessage(
      raw({
        key: { id: 'p1', remoteJid: CHAT },
        message: { pollCreationMessage: { name: '¿Cena?', options: [{ optionName: 'Sí' }, { optionName: 'No' }] } },
      }),
    )!;
    expect(poll.type).toBe('poll');
    expect(poll.body).toBe('¿Cena?\n• Sí\n• No');
    const loc = normalizeMessage(raw({ key: { id: 'l1', remoteJid: CHAT }, message: { locationMessage: { name: 'Oficina', degreesLatitude: -34.6, degreesLongitude: -58.4 } } }))!;
    expect(loc.type).toBe('location');
    expect(loc.body).toContain('Oficina');
    const contact = normalizeMessage(raw({ key: { id: 'c1', remoteJid: CHAT }, message: { contactMessage: { displayName: 'Ana', vcard: 'BEGIN:VCARD' } } }))!;
    expect(contact).toMatchObject({ type: 'contact', body: 'Ana' });
  });

  it('mapea revocaciones y ediciones dentro de protocolMessage', () => {
    const revoked = normalizeMessage(
      raw({
        key: { id: 'r1', remoteJid: CHAT },
        message: { protocolMessage: { type: proto.Message.ProtocolMessage.Type.REVOKE, key: { id: 'm1' } } },
      }),
    )!;
    expect(revoked).toMatchObject({ type: 'deleted', deleted: true, body: '' });

    const edited = normalizeMessage(
      raw({
        key: { id: 'm1', remoteJid: CHAT },
        message: { protocolMessage: { type: proto.Message.ProtocolMessage.Type.MESSAGE_EDIT, editedMessage: { conversation: 'texto corregido' } } },
        messageTimestamp: 1_700_000_100,
      }),
    )!;
    expect(edited).toMatchObject({ id: 'm1', type: 'text', body: 'texto corregido', editedAt: 1_700_000_100 });
  });

  it('ignora reacciones, protocolo interno, chats ignorados y vacíos', () => {
    expect(normalizeMessage(raw({ key: { id: 'x', remoteJid: CHAT }, message: { reactionMessage: { text: '👍', key: { id: 'm1' } } } }))).toBeNull();
    expect(normalizeMessage(raw({ key: { id: 'x', remoteJid: CHAT }, message: { protocolMessage: { type: 3 } } }))).toBeNull();
    expect(normalizeMessage(raw({ key: { id: 'x', remoteJid: 'status@broadcast' }, message: { conversation: 'estado' } }))).toBeNull();
    expect(normalizeMessage(raw({ key: { id: 'x', remoteJid: '123@newsletter' }, message: { conversation: 'canal' } }))).toBeNull();
    expect(normalizeMessage(raw({ key: { id: 'x', remoteJid: CHAT }, message: {} }))).toBeNull();
    expect(normalizeMessage(null)).toBeNull();
  });

  it('usa el participante como remitente en grupos y soporta efímeros', () => {
    const rawGroup = raw({
      key: { id: 'g1', remoteJid: GROUP, fromMe: false, participant: '5491122222222:4@s.whatsapp.net' },
      message: { ephemeralMessage: { message: { extendedTextMessage: { text: 'hola grupo' } } } } as any,
    });
    const msg = normalizeMessage(rawGroup, { meJid: ME })!;
    expect(msg).toMatchObject({ chatJid: GROUP, senderJid: '5491122222222@s.whatsapp.net', body: 'hola grupo' });
  });

  it('normaliza ediciones y reacciones embebidas', () => {
    const edited = normalizeEditedContent({ id: 'm1', remoteJid: CHAT, fromMe: true }, { conversation: 'nuevo' } as any, 1_700_000_200, { meJid: ME })!;
    expect(edited).toMatchObject({ id: 'm1', body: 'nuevo', editedAt: 1_700_000_200, fromMe: true, senderJid: ME });

    const inline = extractInlineReaction(
      raw({
        key: { id: 'rx', remoteJid: GROUP, fromMe: false, participant: '5491122222222@s.whatsapp.net' },
        message: { reactionMessage: { text: '🔥', key: { id: 'g1', remoteJid: GROUP, fromMe: false } } },
      }),
    );
    expect(inline).toEqual({
      targetKey: { id: 'g1', remoteJid: GROUP, fromMe: false },
      text: '🔥',
      reactorKey: expect.objectContaining({ id: 'rx' }),
    });
    expect(extractInlineReaction(raw({ key: { id: 'x', remoteJid: CHAT }, message: { conversation: 'hola' } }))).toBeNull();
  });

  it('detecta y conserva la marca de "ver una sola vez" en todas sus variantes', () => {
    // Envoltorio viewOnceMessageV2 (foto).
    const v2 = normalizeMessage(
      raw({
        key: { id: 'vo1', remoteJid: CHAT },
        message: { viewOnceMessageV2: { message: { imageMessage: { caption: 'secreta', mimetype: 'image/jpeg' } } } } as any,
      }),
    )!;
    expect(v2).toMatchObject({ type: 'image', body: 'secreta' });
    expect(v2.media).toMatchObject({ viewOnce: true, mimetype: 'image/jpeg' });

    // Envoltorio v1 (vídeo).
    const v1 = normalizeMessage(
      raw({ key: { id: 'vo2', remoteJid: CHAT }, message: { viewOnceMessage: { message: { videoMessage: { caption: 'clip', seconds: 4 } } } } as any }),
    )!;
    expect(v1).toMatchObject({ type: 'video', body: 'clip' });
    expect(v1.media).toMatchObject({ viewOnce: true, seconds: 4 });

    // Extensión v2 (nota de voz).
    const ext = normalizeMessage(
      raw({ key: { id: 'vo3', remoteJid: CHAT }, message: { viewOnceMessageV2Extension: { message: { audioMessage: { ptt: true, seconds: 3 } } } } as any }),
    )!;
    expect(ext.type).toBe('voice');
    expect(ext.media?.viewOnce).toBe(true);

    // Flag interno sin envoltorio.
    const flagged = normalizeMessage(raw({ key: { id: 'vo4', remoteJid: CHAT }, message: { imageMessage: { caption: 'x', viewOnce: true } } }))!;
    expect(flagged.media?.viewOnce).toBe(true);

    // key.isViewOnce como respaldo.
    const keyFlag = normalizeMessage(raw({ key: { id: 'vo5', remoteJid: CHAT, isViewOnce: true } as any, message: { imageMessage: { caption: 'x' } } }))!;
    expect(keyFlag.media?.viewOnce).toBe(true);

    // Efímero que contiene un view-once.
    const eph = normalizeMessage(
      raw({
        key: { id: 'vo6', remoteJid: CHAT },
        message: { ephemeralMessage: { message: { viewOnceMessageV2: { message: { imageMessage: { caption: 'eph' } } } } } } as any,
      }),
    )!;
    expect(eph.media?.viewOnce).toBe(true);
    expect(eph.body).toBe('eph');

    // Una imagen normal no se marca.
    const normal = normalizeMessage(raw({ key: { id: 'n1', remoteJid: CHAT }, message: { imageMessage: { caption: 'normal' } } }))!;
    expect(normal.media?.viewOnce).toBeUndefined();

    // Función directa.
    expect(isViewOnceContent({ viewOnceMessageV2: { message: { conversation: 'x' } } } as any)).toBe(true);
    expect(isViewOnceContent({ imageMessage: { viewOnce: true } } as any)).toBe(true);
    expect(isViewOnceContent({ conversation: 'hola' } as any)).toBe(false);
    expect(isViewOnceContent(null, { isViewOnce: true })).toBe(true);
    expect(isViewOnceContent(null)).toBe(false);
  });

  it('describe contenido para citas', () => {
    expect(describeContent({ conversation: 'hola' })).toBe('hola');
    expect(describeContent({ imageMessage: { caption: 'foto' } })).toBe('foto');
    expect(describeContent({ documentMessage: { fileName: 'a.pdf' } })).toBe('a.pdf');
    expect(describeContent(null)).toBe('');
  });
});
