import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { proto } from '@whiskeysockets/baileys';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AppController, type NotificationInfo } from '../src/app/controller.js';
import { defaultConfig } from '../src/config/config.js';
import { resolvePaths } from '../src/config/paths.js';
import { openDatabase, type Db } from '../src/store/db.js';
import { WaConnection } from '../src/whatsapp/connection.js';
import { bareJid } from '../src/whatsapp/jid.js';
import { FakeSocket, incomingText, makeOutgoing, silentLogger } from './fake.js';

const ME = '5491100000000@s.whatsapp.net';
const ANA = '5491133333333@s.whatsapp.net';
const BETO = '5491144444444@s.whatsapp.net';
const GROUP = '120363000000000000@g.us';

interface Ctx {
  db: Db;
  sock: FakeSocket;
  controller: AppController;
  connection: WaConnection;
}

function setup(): Ctx {
  const db = openDatabase(':memory:');
  const sock = new FakeSocket();
  const connection = new WaConnection({ authDir: join(tmpdir(), 'wa-term-no-usar'), logger: silentLogger });
  const paths = resolvePaths({ WA_TERM_HOME: join(tmpdir(), 'wa-term-test-home') });
  const controller = new AppController({ paths, config: defaultConfig, logger: silentLogger, db, connection });
  // Simula la secuencia real de eventos de conexión.
  connection.emit('socket', sock as any);
  connection.emit('phase', 'open');
  connection.emit('open', sock.user as any);
  return { db, sock, controller, connection };
}

let ctx: Ctx;

beforeEach(() => {
  ctx = setup();
});

afterEach(async () => {
  await ctx.controller.shutdown();
  try {
    ctx.db.close();
  } catch {
    /* ya cerrada por shutdown */
  }
});

describe('AppController · recepción y chats', () => {
  it('recibe mensajes, crea el chat con no leídos y marca leído al abrir', async () => {
    const { controller, sock } = ctx;
    const snap0 = controller.getSnapshot();
    expect(snap0.me).toEqual({ id: ME, name: 'Yo', phone: '5491100000000' });
    expect(snap0.chats).toHaveLength(0);

    const notifications: NotificationInfo[] = [];
    controller.on('notify', (n) => notifications.push(n));

    sock.emit('messages.upsert', {
      messages: [incomingText(ANA, 'hola', { id: 'm1', ts: 1_700_000_100, pushName: 'Ana' })],
      type: 'notify',
    });

    let snap = controller.getSnapshot();
    expect(snap.chats).toHaveLength(1);
    expect(snap.chats[0]).toMatchObject({ jid: ANA, unread: 1, displayName: 'Ana', lastPreviewText: 'hola', lastMessageAt: 1_700_000_100 });
    expect(snap.unreadTotal).toBe(1);
    expect(snap.messages).toHaveLength(0);
    expect(notifications).toEqual([{ chatJid: ANA, title: 'Ana', preview: 'hola' }]);

    // Abrir el chat: se cargan los mensajes, se limpia el no leído y se envía el acuse.
    controller.openChat(ANA);
    snap = controller.getSnapshot();
    expect(snap.activeChatJid).toBe(ANA);
    expect(snap.activeChat?.displayName).toBe('Ana');
    expect(snap.messages.map((m) => m.id)).toEqual(['m1']);
    expect(snap.chats[0]!.unread).toBe(0);
    expect(snap.unreadTotal).toBe(0);
    expect(sock.subscribed).toContain(ANA);
    expect(sock.read).toEqual([[{ remoteJid: ANA, fromMe: false, id: 'm1' }]]);

    // Un mensaje nuevo en el chat activo no incrementa no leídos y se marca leído.
    sock.emit('messages.upsert', { messages: [incomingText(ANA, '¿estás?', { id: 'm2', ts: 1_700_000_200 })], type: 'notify' });
    snap = controller.getSnapshot();
    expect(snap.messages.map((m) => m.id)).toEqual(['m1', 'm2']);
    expect(snap.chats[0]!.unread).toBe(0);
    expect(snap.activeChat?.lastPreviewText).toBe('¿estás?');
    expect(sock.read.at(-1)).toEqual([{ remoteJid: ANA, fromMe: false, id: 'm2' }]);
    expect(notifications).toHaveLength(1);

    // Un mensaje en otro chat sí genera no leído y notificación.
    sock.emit('messages.upsert', { messages: [incomingText(BETO, 'hola Beto', { id: 'm3', ts: 1_700_000_300, pushName: 'Beto' })], type: 'notify' });
    snap = controller.getSnapshot();
    expect(snap.chats.find((c) => c.jid === BETO)).toMatchObject({ unread: 1, displayName: 'Beto' });
    expect(snap.unreadTotal).toBe(1);
    expect(notifications).toHaveLength(2);
    expect(notifications[1]).toMatchObject({ chatJid: BETO, title: 'Beto', preview: 'hola Beto' });

    // Cerrar chat.
    controller.closeChat();
    expect(controller.getSnapshot().activeChatJid).toBeNull();
    expect(controller.getSnapshot().messages).toHaveLength(0);
  });

  it('no cuenta los mensajes propios como no leídos', () => {
    const { controller, sock } = ctx;
    sock.emit('messages.upsert', { messages: [incomingText(ANA, 'mío', { id: 'own', ts: 1_700_000_100, fromMe: true })], type: 'notify' });
    const snap = controller.getSnapshot();
    expect(snap.chats[0]).toMatchObject({ jid: ANA, unread: 0 });
    expect(snap.chats[0]!.lastPreviewText).toBe('Tú: mío');
    expect(snap.unreadTotal).toBe(0);
  });

  it('procesa la sincronización de historial con contactos, grupos y nombres', () => {
    const { controller, sock } = ctx;
    sock.emit('messaging-history.set', {
      chats: [
        { id: GROUP, name: 'Familia', unreadCount: 1, archived: false },
        { id: ANA, name: 'Ana', unreadCount: 2, archived: false },
        { id: 'status@broadcast', name: 'Estados', unreadCount: 5 },
        { id: '123@newsletter', name: 'Canal', unreadCount: 9 },
      ],
      contacts: [
        { id: 'bete-lid@lid', phoneNumber: BETO, notify: 'Beto', name: 'Beto Guardado' },
        { id: BETO, notify: 'Beto', name: 'Beto Guardado' },
      ],
      messages: [
        incomingText(GROUP, 'cena el viernes', { id: 'h1', ts: 1_700_000_200, participant: BETO }),
        incomingText(ANA, 'hola por historial', { id: 'h2', ts: 1_700_000_100 }),
        incomingText('status@broadcast', 'estado', { id: 'h3', ts: 1_700_000_300 }),
      ],
      progress: 100,
    });

    const snap = controller.getSnapshot();
    expect(snap.historyProgress).toBe(100);
    expect(snap.chats.map((c) => c.jid).sort()).toEqual([ANA, GROUP].sort());
    expect(snap.chats.find((c) => c.jid === GROUP)).toMatchObject({ displayName: 'Familia', unread: 1, isGroup: true, lastPreviewText: 'Beto Guardado: cena el viernes' });
    expect(snap.chats.find((c) => c.jid === ANA)).toMatchObject({ displayName: 'Ana', unread: 2, lastPreviewText: 'hola por historial' });
    expect(snap.unreadTotal).toBe(3);
    expect(snap.chats.some((c) => c.jid === 'status@broadcast' || c.jid.endsWith('@newsletter'))).toBe(false);

    controller.openChat(GROUP);
    const groupSnap = controller.getSnapshot();
    expect(groupSnap.messages.map((m) => m.id)).toEqual(['h1']);
    expect(groupSnap.senderNames[BETO]).toBe('Beto Guardado');
  });

  it('muestra remitentes de grupo y actualiza el asunto del grupo', () => {
    const { controller, sock } = ctx;
    controller.openChat(GROUP);
    sock.emit('messages.upsert', {
      messages: [incomingText(GROUP, 'hola a todos', { id: 'g1', ts: 1_700_000_100, participant: BETO, pushName: 'Beto' })],
      type: 'notify',
    });
    let snap = controller.getSnapshot();
    expect(snap.activeChat?.isGroup).toBe(true);
    expect(snap.messages[0]).toMatchObject({ senderJid: BETO, body: 'hola a todos' });
    expect(snap.senderNames[BETO]).toBe('Beto');
    expect(snap.activeChat?.lastPreviewText).toBe('Beto: hola a todos');
    expect(sock.read.at(-1)).toEqual([{ remoteJid: GROUP, fromMe: false, id: 'g1', participant: BETO }]);

    sock.emit('groups.update', [{ id: GROUP, subject: 'Los de siempre' }]);
    snap = controller.getSnapshot();
    expect(snap.activeChat?.displayName).toBe('Los de siempre');
  });
});

describe('AppController · acuses, ediciones y reacciones', () => {
  it('actualiza acuses sin degradarlos, aplica ediciones, revocaciones y reacciones', () => {
    const { controller, sock } = ctx;
    controller.openChat(ANA);
    sock.emit('messages.upsert', { messages: [incomingText(ANA, 'hola', { id: 'own1', ts: 1_700_000_100, fromMe: true })], type: 'notify' });
    expect(controller.getSnapshot().messages[0]!.status).toBe('sent');

    const targetKey = { remoteJid: ANA, id: 'own1', fromMe: true };

    // delivered → read → un "delivered" tardío no degrada.
    sock.emit('messages.update', [{ key: targetKey, update: { status: proto.WebMessageInfo.Status.DELIVERY_ACK } }]);
    expect(controller.getSnapshot().messages[0]!.status).toBe('delivered');
    sock.emit('messages.update', [{ key: targetKey, update: { status: proto.WebMessageInfo.Status.READ } }]);
    expect(controller.getSnapshot().messages[0]!.status).toBe('read');
    sock.emit('messages.update', [{ key: targetKey, update: { status: proto.WebMessageInfo.Status.DELIVERY_ACK } }]);
    expect(controller.getSnapshot().messages[0]!.status).toBe('read');

    // Edición.
    sock.emit('messages.update', [
      {
        key: targetKey,
        update: { message: { editedMessage: { message: { conversation: 'hola corregido' } } }, messageTimestamp: 1_700_000_500 },
      },
    ]);
    let msg = controller.getSnapshot().messages[0]!;
    expect(msg).toMatchObject({ body: 'hola corregido', editedAt: 1_700_000_500, status: 'read' });
    expect(controller.getSnapshot().activeChat?.lastPreviewText).toBe('Tú: hola corregido');

    // Reacción de Ana y luego de "mí" (fromMe).
    sock.emit('messages.reaction', [{ key: targetKey, reaction: { text: '👍', key: { remoteJid: ANA, id: 'r1', fromMe: false, participant: ANA } } }]);
    expect(controller.getSnapshot().messages[0]!.reactions).toEqual({ [ANA]: '👍' });
    sock.emit('messages.reaction', [{ key: targetKey, reaction: { text: '❤️', key: { remoteJid: ANA, id: 'r2', fromMe: true } } }]);
    expect(controller.getSnapshot().messages[0]!.reactions).toEqual({ [ANA]: '👍', [ME]: '❤️' });
    // Reacción de reemplazo del mismo autor y retirada.
    sock.emit('messages.reaction', [{ key: targetKey, reaction: { text: '🔥', key: { remoteJid: ANA, id: 'r3', fromMe: false, participant: ANA } } }]);
    expect(controller.getSnapshot().messages[0]!.reactions).toEqual({ [ANA]: '🔥', [ME]: '❤️' });
    sock.emit('messages.reaction', [{ key: targetKey, reaction: { text: '', key: { remoteJid: ANA, id: 'r4', fromMe: true } } }]);
    expect(controller.getSnapshot().messages[0]!.reactions).toEqual({ [ANA]: '🔥' });

    // Revocación.
    sock.emit('messages.update', [
      {
        key: targetKey,
        update: { message: null, messageStubType: proto.WebMessageInfo.StubType.REVOKE, key: targetKey },
      },
    ]);
    msg = controller.getSnapshot().messages[0]!;
    expect(msg).toMatchObject({ deleted: true, type: 'deleted', body: '', reactions: {}, raw: null });
    expect(controller.getSnapshot().activeChat?.lastPreviewText).toBe('Tú: 🚫 Mensaje eliminado');
  });

  it('aplica borrados locales y vaciado de chat', () => {
    const { controller, sock } = ctx;
    sock.emit('messages.upsert', {
      messages: [incomingText(ANA, 'uno', { id: 'a', ts: 1_700_000_100 }), incomingText(ANA, 'dos', { id: 'b', ts: 1_700_000_200 })],
      type: 'append',
    });
    controller.openChat(ANA);
    sock.emit('messages.delete', { keys: [{ remoteJid: ANA, id: 'b', fromMe: false }] });
    expect(controller.getSnapshot().messages.map((m) => m.id)).toEqual(['a']);
    expect(controller.getSnapshot().activeChat?.lastPreviewText).toBe('uno');
    sock.emit('messages.delete', { jid: ANA, all: true });
    expect(controller.getSnapshot().messages).toHaveLength(0);
    expect(controller.getSnapshot().activeChat?.lastPreviewText).toBe('');
  });
});

describe('AppController · envío y acciones', () => {
  it('envía texto, responde citando, reacciona, edita, elimina y archiva', async () => {
    const { controller, sock } = ctx;
    controller.openChat(ANA);
    expect(sock.subscribed).toContain(ANA);

    // Envío simple.
    expect(await controller.sendText('hola Ana')).toBe(true);
    expect(sock.sent).toHaveLength(1);
    expect(sock.sent[0]).toMatchObject({ jid: ANA, content: { text: 'hola Ana' } });
    expect(sock.sent[0]!.options).toBeUndefined();
    let snap = controller.getSnapshot();
    const sentId = snap.messages[0]!.id;
    expect(snap.messages[0]).toMatchObject({ id: sentId, fromMe: true, body: 'hola Ana', status: 'sent', senderJid: ME });
    expect(snap.activeChat?.lastPreviewText).toBe('Tú: hola Ana');

    // Respuesta citando.
    expect(await controller.sendText('respuesta', sentId)).toBe(true);
    const quoted = sock.sent[1]!.options?.quoted;
    expect(quoted).toBeTruthy();
    expect(quoted.key).toMatchObject({ id: sentId, remoteJid: ANA, fromMe: true });
    expect(quoted.message).toEqual({ conversation: 'hola Ana' });
    snap = controller.getSnapshot();
    const replyId = snap.messages[1]!.id;
    expect(snap.messages[1]!.quoted).toMatchObject({ id: sentId, body: 'hola Ana' });

    // Reacción propia (con reemplazo).
    expect(await controller.react(sentId, '👍')).toBe(true);
    expect(sock.sent[2]).toMatchObject({ jid: ANA, content: { react: { text: '👍', key: { remoteJid: ANA, id: sentId, fromMe: true } } } });
    expect(controller.getSnapshot().messages[0]!.reactions).toEqual({ [ME]: '👍' });
    expect(await controller.react(sentId, '❤️')).toBe(true);
    expect(controller.getSnapshot().messages[0]!.reactions).toEqual({ [ME]: '❤️' });
    expect(await controller.react(sentId, '')).toBe(true);
    expect(controller.getSnapshot().messages[0]!.reactions).toEqual({});

    // Edición.
    expect(await controller.editMessage(sentId, 'hola corregida')).toBe(true);
    expect(sock.sent.at(-1)).toMatchObject({ jid: ANA, content: { text: 'hola corregida', edit: { remoteJid: ANA, id: sentId, fromMe: true } } });
    snap = controller.getSnapshot();
    expect(snap.messages[0]).toMatchObject({ body: 'hola corregida', editedAt: expect.any(Number), status: 'sent' });
    expect(snap.messages[0]!.editedAt).toBeGreaterThan(1_700_000_000);
    // La preview del chat corresponde al último mensaje (la respuesta), no al editado.
    expect(snap.activeChat?.lastPreviewText).toBe('Tú: respuesta');

    // No se pueden editar mensajes ajenos.
    sock.emit('messages.upsert', { messages: [incomingText(ANA, 'ajeno', { id: 'ajeno1', ts: 1_700_001_000 })], type: 'notify' });
    expect(await controller.editMessage('ajeno1', 'x')).toBe(false);
    expect(controller.getSnapshot().toast?.kind).toBe('error');

    // Eliminar propio: revocar para todos.
    expect(await controller.deleteMessage(replyId)).toBe(true);
    expect(sock.sent.at(-1)).toMatchObject({ jid: ANA, content: { delete: { remoteJid: ANA, id: replyId, fromMe: true } } });
    snap = controller.getSnapshot();
    expect(snap.messages.find((m) => m.id === replyId)).toMatchObject({ deleted: true, type: 'deleted', body: '' });

    // Eliminar ajeno: solo local, sin llamada a WhatsApp.
    const before = sock.sent.length;
    expect(await controller.deleteMessage('ajeno1')).toBe(true);
    expect(sock.sent.length).toBe(before);
    expect(controller.getSnapshot().messages.some((m) => m.id === 'ajeno1')).toBe(false);

    // Archivar.
    await controller.setArchived(ANA, true);
    expect(sock.modifications).toHaveLength(1);
    expect(sock.modifications[0]!.jid).toBe(ANA);
    expect(sock.modifications[0]!.mod.archive).toBe(true);
    expect(sock.modifications[0]!.mod.lastMessages[0].key).toMatchObject({ id: replyId, remoteJid: ANA });
    expect(controller.getSnapshot().chats.find((c) => c.jid === ANA)!.archived).toBe(true);
  });

  it('informa de errores de envío y restaura el estado', async () => {
    const { controller, sock } = ctx;
    controller.openChat(ANA);
    sock.sendImpl = () => {
      throw new Error('sin red');
    };
    expect(await controller.sendText('falla')).toBe(false);
    expect(controller.getSnapshot().messages).toHaveLength(0);
    expect(controller.getSnapshot().toast).toMatchObject({ kind: 'error' });
    expect(controller.getSnapshot().toast!.text).toContain('sin red');

    sock.sendImpl = () => undefined;
    expect(await controller.sendText('sin confirmación')).toBe(false);
    expect(controller.getSnapshot().toast!.text).toContain('no confirmó');

    // Los mensajes vacíos no se envían.
    sock.sendImpl = null;
    const before = sock.sent.length;
    expect(await controller.sendText('   ')).toBe(false);
    expect(sock.sent.length).toBe(before);
  });

  it('abre chats por número usando onWhatsApp', async () => {
    const { controller, sock } = ctx;
    sock.whatsapp.set('5491155555555', [{ exists: true, jid: '5491155555555@s.whatsapp.net' }]);
    expect(await controller.openChatByPhone('+54 9 11 5555-5555')).toBe(true);
    expect(controller.getSnapshot().activeChatJid).toBe('5491155555555@s.whatsapp.net');
    expect(sock.subscribed).toContain('5491155555555@s.whatsapp.net');

    expect(await controller.openChatByPhone('5491166666666')).toBe(false);
    expect(controller.getSnapshot().toast?.kind).toBe('error');
    controller.closeChat();
    expect(await controller.openChatByPhone('123')).toBe(false);
    expect(controller.getSnapshot().toast!.text).toContain('código de país');
  });

  it('envía presencia de escritura con throttling y respeta presence.update', async () => {
    const { controller, sock } = ctx;
    controller.openChat(ANA);
    controller.notifyTyping();
    controller.notifyTyping();
    expect(sock.presence.filter((p) => p.type === 'composing')).toEqual([{ type: 'composing', jid: ANA }]);
    controller.stopTyping();
    expect(sock.presence.at(-1)).toEqual({ type: 'paused', jid: ANA });

    sock.emit('presence.update', { id: ANA, presences: { [BETO]: { lastKnownPresence: 'composing' } } });
    expect(controller.getSnapshot().presences[ANA]).toMatchObject({ composing: true, recording: false });
    sock.emit('presence.update', { id: ANA, presences: { [BETO]: { lastKnownPresence: 'paused' } } });
    expect(controller.getSnapshot().presences[ANA]).toBeUndefined();
  });

  it('en grupo incluye participant en las claves y resuelve nombres propios', async () => {
    const { controller, sock } = ctx;
    controller.openChat(GROUP);
    sock.emit('messages.upsert', {
      messages: [incomingText(GROUP, 'hola', { id: 'g-in', ts: 1_700_000_100, participant: BETO, pushName: 'Beto' })],
      type: 'notify',
    });
    const incomingId = controller.getSnapshot().messages[0]!.id;
    expect(await controller.react(incomingId, '👍')).toBe(true);
    expect(sock.sent.at(-1)!.content.react.key).toEqual({ remoteJid: GROUP, fromMe: false, id: incomingId, participant: BETO });

    expect(await controller.sendText('respuesta')).toBe(true);
    const ownId = controller.getSnapshot().messages.at(-1)!.id;
    await controller.sendText('cita', ownId);
    expect(sock.sent.at(-1)!.options?.quoted.key).toEqual({ remoteJid: GROUP, fromMe: true, id: ownId, participant: ME });
    expect(sock.sent.at(-1)!.options?.quoted.message).toEqual({ conversation: 'respuesta' });
  });

  it('notifica errores si no hay conexión', async () => {
    const { controller, connection } = ctx;
    controller.openChat(ANA);
    connection.emit('phase', 'reconnecting', 'Reintentando en 1 s…');
    expect(controller.getSnapshot().phase).toBe('reconnecting');
    expect(await controller.sendText('hola')).toBe(false);
    expect(controller.getSnapshot().toast?.kind).toBe('error');
    expect(controller.getSnapshot().toast!.text).toContain('Sin conexión');
  });

  it('normaliza JIDs con sufijo de dispositivo al recibir', () => {
    const { controller, sock } = ctx;
    sock.emit('messages.upsert', { messages: [incomingText(`${ANA.split('@')[0]}:9@s.whatsapp.net`, 'con dispositivo', { id: 'd1', ts: 1_700_000_100 })], type: 'notify' });
    expect(controller.getSnapshot().chats[0]!.jid).toBe(ANA);
    expect(bareJid(`${ANA.split('@')[0]}:9@s.whatsapp.net`)).toBe(ANA);
  });
});

describe('WaConnection · mapeo de códigos de desconexión', () => {
  it('expone el mismo usuario y fase tras el evento open', () => {
    const { controller } = ctx;
    expect(controller.getSnapshot().phase).toBe('open');
    // Un mensaje propio saliente generado por makeOutgoing se normaliza igual.
    expect(makeOutgoing(ANA, { text: 'eco' }).key.fromMe).toBe(true);
  });
});
