import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { proto, type WAMessage } from '@whiskeysockets/baileys';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AppController, type NotificationInfo } from '../src/app/controller.js';
import { cloneDefaultConfig, defaultConfig, type AppConfig } from '../src/config/config.js';
import { resolvePaths } from '../src/config/paths.js';
import { MediaService, type MediaBytesDownloader } from '../src/media/service.js';
import { MediaStore } from '../src/media/store.js';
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
  /** Carpeta de datos temporal (contiene media/). */
  home: string;
  mediaStore: MediaStore;
  mediaService: MediaService;
  /** IDs de mensajes cuyo medio pidió descargar el controlador. */
  downloads: string[];
  /** Rutas absolutas abiertas con el visor del sistema. */
  opened: string[];
}

interface SetupOptions {
  /** Descargador de medios alternativo; por defecto devuelve 5 bytes. */
  download?: MediaBytesDownloader;
  /** Ajustes sobre la configuración por defecto. */
  config?: (config: AppConfig) => void;
}

function setup(opts: SetupOptions = {}): Ctx {
  const db = openDatabase(':memory:');
  const sock = new FakeSocket();
  const connection = new WaConnection({ authDir: join(tmpdir(), 'wa-term-no-usar'), logger: silentLogger });
  const home = mkdtempSync(join(tmpdir(), 'wa-term-test-'));
  const paths = resolvePaths({ WA_TERM_HOME: home });
  const config = cloneDefaultConfig();
  opts.config?.(config);
  const mediaStore = new MediaStore(home);
  const downloads: string[] = [];
  const downloader: MediaBytesDownloader =
    opts.download ??
    (async (message) => {
      downloads.push(message.key.id ?? '');
      return Buffer.from([1, 2, 3, 4, 5]);
    });
  const mediaService = new MediaService(mediaStore, { logger: silentLogger, maxDownloadMb: config.media.maxDownloadMb, downloader });
  const opened: string[] = [];
  const controller = new AppController({
    paths,
    config,
    logger: silentLogger,
    db,
    connection,
    mediaService,
    openExternal: async (absPath) => {
      opened.push(absPath);
    },
  });
  // Simula la secuencia real de eventos de conexión.
  connection.emit('socket', sock as any);
  connection.emit('phase', 'open');
  connection.emit('open', sock.user as any);
  return { db, sock, controller, connection, home, mediaStore, mediaService, downloads, opened };
}

/** Espera a que se completen tareas asíncronas cortas (descargas, refrescos). */
const settle = (ms = 25) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Mensaje entrante con imagen (normal o "ver una sola vez"). */
function incomingImage(
  chatJid: string,
  id: string,
  opts: { viewOnce?: boolean; ts?: number; participant?: string; pushName?: string; caption?: string } = {},
): WAMessage {
  const imageMessage = {
    caption: opts.caption ?? 'secreta',
    mimetype: 'image/jpeg',
    width: 640,
    height: 480,
    fileLength: 5,
    mediaKey: Buffer.from([1, 2, 3, 4]).toString('base64'),
    directPath: '/v/t62/abc',
  };
  const message = opts.viewOnce ? { viewOnceMessageV2: { message: { imageMessage } } } : { imageMessage };
  return {
    key: { id, remoteJid: chatJid, fromMe: false, ...(opts.participant ? { participant: opts.participant } : {}) },
    message,
    messageTimestamp: opts.ts ?? Math.floor(Date.now() / 1000),
    pushName: opts.pushName,
  } as unknown as WAMessage;
}

/** Mensaje entrante con nota de voz. */
function incomingVoice(chatJid: string, id: string, ts = Math.floor(Date.now() / 1000)): WAMessage {
  return {
    key: { id, remoteJid: chatJid, fromMe: false },
    message: { audioMessage: { ptt: true, seconds: 7, mimetype: 'audio/ogg; codecs=opus', fileLength: 5 } },
    messageTimestamp: ts,
  } as unknown as WAMessage;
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
  rmSync(ctx.home, { recursive: true, force: true });
});

describe('AppController · recepción y chats', () => {
  it('recibe mensajes, crea el chat con no leídos y marca leído al abrir', async () => {
    const { controller, sock } = ctx;
    const snap0 = controller.getSnapshot();
    expect(snap0.me).toEqual({ id: ME, name: 'Yo', phone: '5491100000000', lid: null });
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

describe('AppController · medios y "ver una sola vez"', () => {
  /** Reemplaza el contexto actual por uno nuevo con opciones concretas. */
  async function useSetup(opts: SetupOptions = {}): Promise<void> {
    await ctx.controller.shutdown();
    try {
      ctx.db.close();
    } catch {
      /* ya cerrada */
    }
    rmSync(ctx.home, { recursive: true, force: true });
    ctx = setup(opts);
  }

  it('auto-descarga las imágenes recibidas y openMedia devuelve la vista previa sin acuses', async () => {
    const { controller, sock, downloads, opened, home, mediaStore } = ctx;
    sock.emit('messages.upsert', { messages: [incomingImage(ANA, 'img1', { ts: 1_700_000_100 })], type: 'notify' });
    await settle();

    let snap = controller.getSnapshot();
    expect(snap.chats[0]).toMatchObject({ jid: ANA, lastPreviewText: '[Foto] secreta' });
    controller.openChat(ANA);
    snap = controller.getSnapshot();
    const msg = snap.messages[0]!;
    expect(msg).toMatchObject({ id: 'img1', type: 'image', viewOnce: false, mediaState: 'downloaded', body: 'secreta' });
    expect(msg.mediaPath).toBe(`media/${ANA}/img1.jpg`);
    expect(msg.media).toMatchObject({ mimetype: 'image/jpeg', width: 640, height: 480 });
    expect(downloads).toEqual(['img1']);
    expect(existsSync(join(home, msg.mediaPath!))).toBe(true);
    expect(mediaStore.read(msg.mediaPath!)).toEqual(Buffer.from([1, 2, 3, 4, 5]));
    // Imagen normal: el acuse de leído se envía al abrir el chat.
    expect(sock.read).toEqual([[{ remoteJid: ANA, fromMe: false, id: 'img1' }]]);

    // Vista previa: no vuelve a descargar ni envía acuses raros.
    expect(await controller.openMedia('img1')).toBe('preview');
    expect(downloads).toEqual(['img1']);
    expect(sock.receipts).toEqual([]);
    expect(opened).toEqual([]);

    // Abrir en el visor del sistema.
    expect(await controller.openMediaExternally('img1')).toBe(true);
    expect(opened).toEqual([join(home, msg.mediaPath!)]);
    expect(downloads).toEqual(['img1']);
  });

  it('con autoDownloadImages=false no descarga imágenes normales hasta que se abren', async () => {
    await useSetup({ config: (c) => (c.media.autoDownloadImages = false) });
    const { controller, sock, downloads } = ctx;
    sock.emit('messages.upsert', {
      messages: [incomingImage(ANA, 'img1', { ts: 1_700_000_100 })],
      type: 'notify',
    });
    await settle();
    expect(downloads).toEqual([]);
    controller.openChat(ANA);
    expect(controller.getSnapshot().messages[0]).toMatchObject({ mediaState: 'none', viewOnce: false });
    expect(controller.getSnapshot().activeChat?.lastPreviewText).toBe('[Foto] secreta');

    expect(await controller.openMedia('img1')).toBe('preview');
    expect(downloads).toEqual(['img1']);
    expect(controller.getSnapshot().messages[0]).toMatchObject({ mediaState: 'downloaded', mediaPath: `media/${ANA}/img1.jpg` });
  });

  it('foto de una sola vez: se guarda al recibir, se marca vista una vez y se puede ver siempre', async () => {
    const { controller, sock, downloads, opened, home } = ctx;
    sock.emit('messages.upsert', {
      messages: [
        incomingText(ANA, 'mira esto', { id: 'txt1', ts: 1_700_000_100 }),
        incomingImage(ANA, 'vo1', { viewOnce: true, ts: 1_700_000_200 }),
      ],
      type: 'notify',
    });
    await settle();

    // Auto-descarga al recibir (downloadOnArrival) y preview con la marca.
    expect(downloads).toEqual(['vo1']);
    let snap = controller.getSnapshot();
    expect(snap.chats[0]!.lastPreviewText).toBe('[Foto] (una vez) secreta');
    expect(snap.chats[0]!.unread).toBe(2);

    // Abrir el chat marca leído el texto, pero NO la foto de una sola vez.
    controller.openChat(ANA);
    snap = controller.getSnapshot();
    expect(sock.read).toEqual([[{ remoteJid: ANA, fromMe: false, id: 'txt1' }]]);
    const vo = snap.messages.find((m) => m.id === 'vo1')!;
    expect(vo).toMatchObject({
      type: 'image',
      viewOnce: true,
      body: 'secreta',
      mediaState: 'downloaded',
      mediaPath: `media/${ANA}/vo1.jpg`,
      viewOnceViewed: false,
    });
    expect(vo.media?.viewOnce).toBe(true);
    expect(sock.receipts).toEqual([]);

    // Primera apertura: preview + acuse "viewed" (una sola vez, tras guardar la copia).
    expect(await controller.openMedia('vo1')).toBe('preview');
    expect(sock.receipts).toEqual([{ jid: ANA, participant: undefined, ids: ['vo1'], type: 'viewed' }]);
    expect(controller.getSnapshot().messages.find((m) => m.id === 'vo1')).toMatchObject({ viewOnceViewed: true, mediaState: 'downloaded' });
    expect(downloads).toEqual(['vo1']);
    expect(existsSync(join(home, `media/${ANA}/vo1.jpg`))).toBe(true);

    // Segunda y tercera apertura: desde la caché, sin descargar ni reenviar acuse.
    expect(await controller.openMedia('vo1')).toBe('preview');
    expect(await controller.openMedia('vo1')).toBe('preview');
    expect(sock.receipts).toHaveLength(1);
    expect(downloads).toEqual(['vo1']);
    expect(opened).toEqual([]);

    // Abrir en el visor del sistema tampoco reenvía el acuse.
    expect(await controller.openMediaExternally('vo1')).toBe(true);
    expect(opened).toEqual([join(home, `media/${ANA}/vo1.jpg`)]);
    expect(sock.receipts).toHaveLength(1);
  });

  it('con downloadOnArrival=false la foto view-once se descarga al abrirla, justo antes del acuse', async () => {
    await useSetup({ config: (c) => (c.media.viewOnce.downloadOnArrival = false) });
    const { controller, sock, downloads } = ctx;
    sock.emit('messages.upsert', { messages: [incomingImage(ANA, 'vo1', { viewOnce: true, ts: 1_700_000_200 })], type: 'notify' });
    await settle();
    expect(downloads).toEqual([]);
    controller.openChat(ANA);
    expect(controller.getSnapshot().messages[0]).toMatchObject({ mediaState: 'none', viewOnce: true, viewOnceViewed: false });
    expect(sock.read).toEqual([]);

    expect(await controller.openMedia('vo1')).toBe('preview');
    expect(downloads).toEqual(['vo1']);
    expect(sock.receipts).toHaveLength(1);
    expect(controller.getSnapshot().messages[0]).toMatchObject({ mediaState: 'downloaded', viewOnceViewed: true });
  });

  it('con viewOnce.markViewed=false no se envía el acuse viewed pero la copia local se conserva', async () => {
    await useSetup({ config: (c) => (c.media.viewOnce.markViewed = false) });
    const { controller, sock, downloads } = ctx;
    sock.emit('messages.upsert', { messages: [incomingImage(ANA, 'vo1', { viewOnce: true })], type: 'notify' });
    await settle();
    controller.openChat(ANA);
    expect(await controller.openMedia('vo1')).toBe('preview');
    expect(sock.receipts).toEqual([]);
    expect(controller.getSnapshot().messages[0]).toMatchObject({ viewOnceViewed: true, mediaState: 'downloaded' });
    expect(await controller.openMedia('vo1')).toBe('preview');
    expect(sock.receipts).toEqual([]);
    expect(downloads).toEqual(['vo1']);
  });

  it('si el medio ya no está disponible no envía acuse viewed y lo indica', async () => {
    await useSetup({
      download: async () => {
        throw Object.assign(new Error('media gone'), { output: { statusCode: 410 } });
      },
    });
    const { controller, sock } = ctx;
    sock.emit('messages.upsert', { messages: [incomingImage(ANA, 'vo2', { viewOnce: true })], type: 'notify' });
    await settle();
    controller.openChat(ANA);
    expect(controller.getSnapshot().messages[0]).toMatchObject({ mediaState: 'missing', mediaPath: null, viewOnceViewed: false });
    expect(await controller.openMedia('vo2')).toBe('none');
    expect(sock.receipts).toEqual([]);
    expect(controller.getSnapshot().toast).toMatchObject({ kind: 'error' });
    expect(controller.getSnapshot().toast!.text).toContain('ya no está disponible');
    expect(controller.getSnapshot().messages[0]!.viewOnceViewed).toBe(false);
  });

  it('en grupos el acuse viewed incluye al participante remitente', async () => {
    const { controller, sock } = ctx;
    sock.emit('messages.upsert', {
      messages: [incomingImage(GROUP, 'gvo', { viewOnce: true, participant: BETO, pushName: 'Beto' })],
      type: 'notify',
    });
    await settle();
    controller.openChat(GROUP);
    expect(sock.read).toEqual([]);
    expect(await controller.openMedia('gvo')).toBe('preview');
    expect(sock.receipts).toEqual([{ jid: GROUP, participant: BETO, ids: ['gvo'], type: 'viewed' }]);
  });

  it('las notas de voz se descargan al abrirlas y se abren con el visor del sistema', async () => {
    const { controller, sock, downloads, opened, home } = ctx;
    sock.emit('messages.upsert', { messages: [incomingVoice(ANA, 'v1', 1_700_000_300)], type: 'notify' });
    await settle();
    expect(downloads).toEqual([]); // audio no se auto-descarga
    controller.openChat(ANA);
    expect(controller.getSnapshot().messages[0]).toMatchObject({ type: 'voice', mediaState: 'none' });
    expect(controller.getSnapshot().activeChat?.lastPreviewText).toBe('[Nota de voz] (0:07)');

    expect(await controller.openMedia('v1')).toBe('external');
    expect(downloads).toEqual(['v1']);
    expect(opened).toEqual([join(home, `media/${ANA}/v1.ogg`)]);
    expect(controller.getSnapshot().messages[0]).toMatchObject({ mediaState: 'downloaded', mediaPath: `media/${ANA}/v1.ogg` });
    expect(sock.receipts).toEqual([]);
  });

  it('la foto de una sola vez sigue disponible tras reiniciar la app', async () => {
    const { controller, sock, downloads, mediaService, home, db } = ctx;
    sock.emit('messages.upsert', { messages: [incomingImage(ANA, 'vo1', { viewOnce: true })], type: 'notify' });
    await settle();
    controller.openChat(ANA);
    expect(await controller.openMedia('vo1')).toBe('preview');
    expect(sock.receipts).toHaveLength(1);

    // "Reinicio": nuevo controlador con el mismo SQLite y la misma caché en disco.
    const sock2 = new FakeSocket();
    const connection2 = new WaConnection({ authDir: join(tmpdir(), 'wa-term-no-usar-2'), logger: silentLogger });
    const opened2: string[] = [];
    const controller2 = new AppController({
      paths: resolvePaths({ WA_TERM_HOME: home }),
      config: cloneDefaultConfig(),
      logger: silentLogger,
      db,
      connection: connection2,
      mediaService,
      openExternal: async (p) => {
        opened2.push(p);
      },
    });
    connection2.emit('socket', sock2 as any);
    connection2.emit('phase', 'open');
    connection2.emit('open', sock2.user as any);

    controller2.openChat(ANA);
    expect(controller2.getSnapshot().messages[0]).toMatchObject({
      id: 'vo1',
      viewOnce: true,
      viewOnceViewed: true,
      mediaState: 'downloaded',
      mediaPath: `media/${ANA}/vo1.jpg`,
    });
    expect(await controller2.openMedia('vo1')).toBe('preview');
    expect(downloads).toEqual(['vo1']); // no se vuelve a descargar
    expect(sock2.receipts).toEqual([]); // no se reenvía el acuse
    expect(sock2.read).toEqual([]); // y sigue sin marcarse leído en bloque

    expect(await controller2.openMediaExternally('vo1')).toBe(true);
    expect(opened2).toEqual([join(home, `media/${ANA}/vo1.jpg`)]);
    await controller2.shutdown();
  });

  it('envía fotos, documentos y notas de voz, guarda copia local y soporta "una sola vez"', async () => {
    const { controller, sock, home } = ctx;
    const inbox = join(home, 'inbox');
    const photo = join(inbox, 'photo.jpg');
    const doc = join(inbox, 'factura.pdf');
    const voice = join(inbox, 'nota.ogg');
    mkdirSync(inbox, { recursive: true });
    writeFileSync(photo, Buffer.from([0xff, 0xd8, 1, 2, 3]));
    writeFileSync(doc, Buffer.from('%PDF-1.4 fake'));
    writeFileSync(voice, Buffer.from('OggS fake'));

    controller.openChat(ANA);

    // Foto como "una sola vez".
    expect(await controller.sendAttachment({ path: photo, caption: 'mi foto', viewOnce: true })).toBe(true);
    const photoSent = sock.sent.at(-1)!;
    expect(photoSent.jid).toBe(ANA);
    expect(photoSent.content).toMatchObject({ mimetype: 'image/jpeg', caption: 'mi foto', viewOnce: true });
    expect(Buffer.isBuffer(photoSent.content.image)).toBe(true);
    let snap = controller.getSnapshot();
    const photoMsg = snap.messages.at(-1)!;
    expect(photoMsg).toMatchObject({ fromMe: true, type: 'image', body: 'mi foto', viewOnce: true, mediaState: 'downloaded' });
    expect(photoMsg.media).toMatchObject({ mimetype: 'image/jpeg', viewOnce: true, fileLength: 5 });
    expect(photoMsg.mediaPath).toBe(`media/${ANA}/${photoMsg.id}.jpg`);
    expect(existsSync(join(home, photoMsg.mediaPath!))).toBe(true);
    expect(snap.activeChat?.lastPreviewText).toBe('Tú: [Foto] (una vez) mi foto');
    expect(snap.toast).toMatchObject({ kind: 'success' });
    expect(snap.toast!.text).toContain('Foto enviada (una sola vez)');
    // La foto propia se puede volver a ver desde la caché sin acuse viewed.
    expect(await controller.openMedia(photoMsg.id)).toBe('preview');
    expect(controller.getSnapshot().messages.at(-1)).toMatchObject({ viewOnceViewed: true });
    expect(sock.receipts).toEqual([]);

    // Documento citando la foto (viewOnce no aplica a documentos).
    expect(await controller.sendAttachment({ path: doc, caption: 'factura', viewOnce: true }, photoMsg.id)).toBe(true);
    const docSent = sock.sent.at(-1)!;
    expect(docSent.content).toMatchObject({ mimetype: 'application/pdf', fileName: 'factura.pdf', caption: 'factura' });
    expect(docSent.content.viewOnce).toBeUndefined();
    expect(docSent.options?.quoted.key).toMatchObject({ id: photoMsg.id, remoteJid: ANA });
    snap = controller.getSnapshot();
    const docMsg = snap.messages.at(-1)!;
    expect(docMsg).toMatchObject({ fromMe: true, type: 'document', body: 'factura', viewOnce: false, mediaState: 'downloaded' });
    expect(docMsg.media).toMatchObject({ fileName: 'factura.pdf', mimetype: 'application/pdf' });
    expect(docMsg.mediaPath).toBe(`media/${ANA}/${docMsg.id}.pdf`);
    expect(docMsg.quoted).toMatchObject({ id: photoMsg.id, body: 'mi foto' });

    // Nota de voz (ogg → ptt).
    expect(await controller.sendAttachment({ path: voice })).toBe(true);
    expect(sock.sent.at(-1)!.content).toMatchObject({ mimetype: 'audio/ogg', ptt: true });
    snap = controller.getSnapshot();
    const voiceMsg = snap.messages.at(-1)!;
    expect(voiceMsg).toMatchObject({ fromMe: true, type: 'voice', body: '', viewOnce: false, mediaState: 'downloaded' });
    expect(voiceMsg.mediaPath).toBe(`media/${ANA}/${voiceMsg.id}.ogg`);

    // Errores de validación.
    expect(await controller.sendAttachment({ path: join(inbox, 'no-existe.jpg') })).toBe(false);
    expect(controller.getSnapshot().toast!.text).toContain('No se encontró');
    expect(await controller.sendAttachment({ path: '   ' })).toBe(false);
    expect(controller.getSnapshot().toast!.text).toContain('Escribe la ruta');

    // Error de subida.
    sock.sendImpl = () => {
      throw new Error('upload failed');
    };
    expect(await controller.sendAttachment({ path: photo })).toBe(false);
    expect(controller.getSnapshot().toast!.text).toContain('upload failed');
    sock.sendImpl = null;

    // Eliminar un mensaje propio con medios revoca en WhatsApp y borra la copia local.
    expect(await controller.deleteMessage(photoMsg.id)).toBe(true);
    expect(sock.sent.at(-1)!.content.delete).toMatchObject({ id: photoMsg.id, remoteJid: ANA, fromMe: true });
    expect(existsSync(join(home, photoMsg.mediaPath!))).toBe(false);
    expect(controller.getSnapshot().messages.find((m) => m.id === photoMsg.id)).toMatchObject({ deleted: true, mediaState: 'none', mediaPath: null });
  });

  it('rechaza archivos que superan el límite de envío', async () => {
    await useSetup({ config: (c) => (c.media.maxUploadMb = 1) });
    const { controller, home, sock } = ctx;
    const big = join(home, 'grande.bin');
    writeFileSync(big, Buffer.alloc(1024 * 1024 + 1, 1));
    controller.openChat(ANA);
    expect(await controller.sendAttachment({ path: big })).toBe(false);
    expect(controller.getSnapshot().toast).toMatchObject({ kind: 'error' });
    expect(controller.getSnapshot().toast!.text).toContain('límite de envío (1 MB)');
    expect(sock.sent).toEqual([]);
  });

  it('ocultar localmente un mensaje ajeno con medios borra también su archivo', async () => {
    const { controller, sock, home } = ctx;
    sock.emit('messages.upsert', { messages: [incomingImage(ANA, 'img1', { ts: 1_700_000_100 })], type: 'notify' });
    await settle();
    controller.openChat(ANA);
    const msg = controller.getSnapshot().messages[0]!;
    expect(existsSync(join(home, msg.mediaPath!))).toBe(true);
    expect(await controller.deleteMessage('img1')).toBe(true);
    expect(existsSync(join(home, msg.mediaPath!))).toBe(false);
    expect(controller.getSnapshot().messages).toHaveLength(0);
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

describe('identidad LID ↔ teléfono', () => {
  const LID = '99887766554433@lid';

  it('resuelve el nombre de un LID al del contacto de teléfono', () => {
    const { controller, sock } = ctx;
    // Solo se conoce el nombre por el JID de teléfono; el chat llega por LID.
    sock.emit('contacts.upsert', [{ id: BETO, notify: 'Beto', name: 'Beto Guardado' }]);
    sock.emit('lid-mapping.update', { lid: LID, pn: BETO });

    sock.emit('messages.upsert', {
      messages: [incomingText(LID, 'hola', { id: 'l1', ts: 1_700_000_100 })],
      type: 'notify',
    });

    const snap = controller.getSnapshot();
    expect(snap.chats.find((c) => c.jid === LID)).toMatchObject({ displayName: 'Beto Guardado' });
  });

  it('aprende el alias cuando el contacto trae lid y phoneNumber juntos', () => {
    const { controller, sock } = ctx;
    sock.emit('messaging-history.set', {
      chats: [],
      contacts: [{ id: LID, lid: LID, phoneNumber: BETO, notify: 'Beto', name: 'Beto Guardado' }],
      messages: [],
    });
    sock.emit('messages.upsert', {
      messages: [incomingText(LID, 'hola', { id: 'l2', ts: 1_700_000_100 })],
      type: 'notify',
    });
    const snap = controller.getSnapshot();
    expect(snap.chats.find((c) => c.jid === LID)).toMatchObject({ displayName: 'Beto Guardado' });
  });

  it('aprende el alias desde lidPnMappings del historial', () => {
    const { controller, sock } = ctx;
    sock.emit('contacts.upsert', [{ id: BETO, notify: 'Beto', name: 'Beto Guardado' }]);
    sock.emit('messaging-history.set', {
      chats: [],
      contacts: [],
      messages: [],
      lidPnMappings: [{ lid: LID, pn: BETO }],
    });
    sock.emit('messages.upsert', {
      messages: [incomingText(LID, 'hola', { id: 'l3', ts: 1_700_000_100 })],
      type: 'notify',
    });
    const snap = controller.getSnapshot();
    expect(snap.chats.find((c) => c.jid === LID)).toMatchObject({ displayName: 'Beto Guardado' });
  });

  it('NO fusiona dos identidades distintas aunque compartan nombre', () => {
    // Guardarraíl central: el alias solo nace de evidencia de WhatsApp. Dos
    // contactos que casualmente se llaman igual deben seguir siendo dos chats,
    // con dos nombres independientes.
    const { controller, sock } = ctx;
    const otroLid = '11223344556677@lid';
    sock.emit('contacts.upsert', [
      { id: BETO, notify: 'Beto', name: 'Juan Pérez' },
      { id: otroLid, notify: 'Beto', name: 'Juan Pérez' },
    ]);
    sock.emit('messages.upsert', {
      messages: [
        incomingText(BETO, 'soy beto', { id: 'n1', ts: 1_700_000_100 }),
        incomingText(otroLid, 'soy otro', { id: 'n2', ts: 1_700_000_200 }),
      ],
      type: 'notify',
    });
    const snap = controller.getSnapshot();
    expect(snap.chats.map((c) => c.jid).sort()).toEqual([BETO, otroLid].sort());
    expect(snap.chats).toHaveLength(2);
  });

  it('un alias de un LID hacia sí mismo no crea un ciclo', () => {
    const { controller, sock } = ctx;
    sock.emit('lid-mapping.update', { lid: LID, pn: LID });
    sock.emit('messages.upsert', {
      messages: [incomingText(LID, 'hola', { id: 'l4', ts: 1_700_000_100 })],
      type: 'notify',
    });
    const snap = controller.getSnapshot();
    expect(snap.chats.find((c) => c.jid === LID)).toBeDefined();
  });

  it('tolera un mapeo incompleto sin romper el manejador', () => {
    const { controller, sock } = ctx;
    sock.emit('lid-mapping.update', { lid: LID });
    sock.emit('lid-mapping.update', null);
    sock.emit('messages.upsert', {
      messages: [incomingText(ANA, 'sigo vivo', { id: 'l5', ts: 1_700_000_100 })],
      type: 'notify',
    });
    expect(controller.getSnapshot().chats.find((c) => c.jid === ANA)).toBeDefined();
  });
});

describe('AppController · límite de tasa de envío', () => {
  it('bloquea el envío al superar el límite por minuto', async () => {
    const { controller, sock } = setup({
      config: (c) => {
        c.sending.maxPerMinute = 2;
      },
    });
    controller.openChat(ANA);
    expect(await controller.sendText('uno')).toBe(true);
    expect(await controller.sendText('dos')).toBe(true);
    // El tercero no debe ni llegar al socket: es lo que evita la ráfaga.
    const antes = sock.sent.length;
    expect(await controller.sendText('tres')).toBe(false);
    expect(sock.sent.length).toBe(antes);
  });

  it('avisa con un toast cuando bloquea, en vez de fallar en silencio', async () => {
    const { controller } = setup({
      config: (c) => {
        c.sending.maxPerMinute = 1;
      },
    });
    controller.openChat(ANA);
    expect(await controller.sendText('uno')).toBe(true);
    expect(await controller.sendText('dos')).toBe(false);
    const toast = controller.getSnapshot().toast;
    expect(toast).toMatchObject({ kind: 'error' });
    // El aviso debe decir el límite y cuánto falta, no un "error" genérico.
    expect(toast!.text).toContain('Límite de 1 mensajes por minuto');
    expect(toast!.text).toContain('Reintenta en');
  });

  it('un envío que WhatsApp no confirma no gasta cupo', async () => {
    // Este es el motivo de que `record()` esté separado de `check()`: si el
    // cupo se consumiera al intentar, dos fallos dejarían al usuario sin
    // poder enviar aunque no hubiera enviado nada.
    const { controller, sock } = setup({
      config: (c) => {
        c.sending.maxPerMinute = 2;
      },
    });
    controller.openChat(ANA);
    sock.sendImpl = () => undefined;
    expect(await controller.sendText('falla')).toBe(false);
    expect(await controller.sendText('falla otra vez')).toBe(false);
    // Con el cupo intacto, el envío siguiente sí se confirma.
    sock.sendImpl = null;
    const antes = sock.sent.length;
    expect(await controller.sendText('ahora si')).toBe(true);
    expect(sock.sent.length).toBe(antes + 1);
  });

  it('un error de red durante el envío tampoco gasta cupo', async () => {
    const { controller, sock } = setup({
      config: (c) => {
        c.sending.maxPerMinute = 1;
      },
    });
    controller.openChat(ANA);
    sock.sendImpl = () => {
      throw new Error('sin red');
    };
    expect(await controller.sendText('falla')).toBe(false);
    // El único cupo sigue disponible tras el fallo.
    sock.sendImpl = null;
    expect(await controller.sendText('ahora si')).toBe(true);
  });

  it('con el límite a 0 se puede enviar sin restricción', async () => {
    const { controller, sock } = setup({
      config: (c) => {
        c.sending.maxPerMinute = 0;
      },
    });
    controller.openChat(ANA);
    for (let i = 0; i < 30; i++) {
      expect(await controller.sendText(`mensaje ${i}`)).toBe(true);
    }
    expect(sock.sent.length).toBe(30);
  });

  it('las reacciones y los borrados también cuentan para el límite', async () => {
    const { controller, sock } = setup({
      config: (c) => {
        c.sending.maxPerMinute = 1;
      },
    });
    controller.openChat(ANA);
    // Un mensaje entrante nos da algo a lo que reaccionar y que borrar.
    sock.emit('messages.upsert', {
      messages: [incomingText(ANA, 'hola', { id: 'r1', ts: 1_700_000_100 })],
      type: 'notify',
    });
    expect(await controller.sendText('respuesta')).toBe(true);
    // El único cupo ya se gastó: la reacción no debe salir.
    const antes = sock.sent.length;
    expect(await controller.react('r1', '👍')).toBe(false);
    expect(sock.sent.length).toBe(antes);
  });

  it('el límite es por controlador, no un estado global compartido', async () => {
    // Dos cuentas (dos perfiles) no deben robarse el cupo entre sí.
    const a = setup({
      config: (c) => {
        c.sending.maxPerMinute = 1;
      },
    });
    const b = setup({
      config: (c) => {
        c.sending.maxPerMinute = 1;
      },
    });
    a.controller.openChat(ANA);
    b.controller.openChat(ANA);
    expect(await a.controller.sendText('uno')).toBe(true);
    // `b` agotó su propio cupo, pero el de `a` está intacto en su controlador.
    expect(await b.controller.sendText('uno')).toBe(true);
    expect(await a.controller.sendText('dos')).toBe(false);
  });
});
