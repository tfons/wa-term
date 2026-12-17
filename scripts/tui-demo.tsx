/**
 * Demo de la TUI con datos simulados (sin WhatsApp): útil para probar la
 * interfaz en un pseudo-terminal. Lo usa scripts/pty-driver.mjs.
 *
 * Incluye una foto "de una sola vez", una imagen normal y un archivo adjunto
 * generados con sharp para ejercitar la vista previa y el envío de medios.
 */
import { proto, type WAMessage } from '@whiskeysockets/baileys';
import { render } from 'ink';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import React from 'react';
import sharp from 'sharp';
import { AppController } from '../src/app/controller.js';
import { cloneDefaultConfig } from '../src/config/config.js';
import { resolvePaths } from '../src/config/paths.js';
import { MediaService } from '../src/media/service.js';
import { MediaStore } from '../src/media/store.js';
import { openDatabase } from '../src/store/db.js';
import { App } from '../src/tui/App.js';
import { WaConnection } from '../src/whatsapp/connection.js';
import { FakeSocket, silentLogger } from '../tests/fake.js';

const ANA = '5491133333333@s.whatsapp.net';
const BETO = '5491144444444@s.whatsapp.net';
const CARLOS = '5491155555555@s.whatsapp.net';
const GROUP = '120363000000000000@g.us';

const now = Math.floor(Date.now() / 1000);
const home = mkdtempSync(join(tmpdir(), 'wa-term-demo-home-'));

// --- Imágenes de ejemplo generadas con sharp (degradado + franjas de color) ---
async function makeGradient(width: number, height: number): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const band = Math.floor((x / width) * 6);
      raw[i] = Math.round((x / width) * 255);
      raw[i + 1] = Math.round((y / height) * 255);
      raw[i + 2] = band % 2 === 0 ? 200 : 80;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

const viewOncePng = await makeGradient(320, 180);
const attachJpegPath = join(tmpdir(), 'wa-term-demo-attach.jpg');
writeFileSync(attachJpegPath, await sharp(viewOncePng).jpeg({ quality: 85 }).toBuffer());

function msg(
  id: string,
  chatJid: string,
  ts: number,
  message: Record<string, any>,
  opts: { fromMe?: boolean; participant?: string; pushName?: string; status?: number } = {},
): WAMessage {
  return {
    key: {
      id,
      remoteJid: chatJid,
      fromMe: opts.fromMe ?? false,
      ...(opts.participant ? { participant: opts.participant } : {}),
    },
    message,
    messageTimestamp: ts,
    pushName: opts.pushName,
    status: opts.status ?? (opts.fromMe ? proto.WebMessageInfo.Status.READ : proto.WebMessageInfo.Status.SERVER_ACK),
  } as unknown as WAMessage;
}

const db = openDatabase(':memory:');
const sock = new FakeSocket();
const connection = new WaConnection({ authDir: join(home, 'auth'), logger: silentLogger });
const paths = resolvePaths({ WA_TERM_HOME: home });
const config = cloneDefaultConfig();
config.bell = false;
config.historyLimit = 300;

// Descargador simulado: devuelve la imagen generada para cualquier medio.
const mediaStore = new MediaStore(home);
const mediaService = new MediaService(mediaStore, {
  logger: silentLogger,
  maxDownloadMb: 100,
  downloader: async () => viewOncePng,
});

const controller = new AppController({
  paths,
  config,
  logger: silentLogger,
  db,
  connection,
  mediaService,
  openExternal: async () => undefined,
});

connection.emit('socket', sock as any);
connection.emit('phase', 'open');
connection.emit('open', sock.user as any);

sock.emit('contacts.upsert', [
  { id: ANA, name: 'Ana Pérez', notify: 'Ana', phoneNumber: ANA },
  { id: BETO, notify: 'Beto', phoneNumber: BETO },
  { id: CARLOS, name: 'Carlos Ruiz', phoneNumber: CARLOS },
]);

sock.emit('messaging-history.set', {
  chats: [
    { id: ANA, name: 'Ana', unreadCount: 2, archived: false },
    { id: GROUP, name: 'Familia', unreadCount: 1, archived: false },
    { id: BETO, name: null, unreadCount: 0, archived: false },
    { id: CARLOS, name: 'Carlos', unreadCount: 0, archived: true },
  ],
  contacts: [],
  messages: [
    msg('a1', ANA, now - 7200, { conversation: '¿Al final vienes a cenar?' }, { pushName: 'Ana' }),
    msg(
      'a2',
      ANA,
      now - 7100,
      { extendedTextMessage: { text: 'Sí, claro 🍝', contextInfo: { stanzaId: 'a1', participant: ANA, quotedMessage: { conversation: '¿Al final vienes a cenar?' } } } },
      { fromMe: true, status: proto.WebMessageInfo.Status.READ },
    ),
    msg('a3', ANA, now - 300, { conversation: 'Perfecto, te espero en casa' }, { pushName: 'Ana' }),
    msg('a4', ANA, now - 120, { conversation: 'Avísame cuando salgas' }, { pushName: 'Ana' }),
    msg('g1', GROUP, now - 3600, { conversation: '¿Quién lleva bebida?' }, { participant: BETO, pushName: 'Beto' }),
    msg('g2', GROUP, now - 3400, { conversation: 'Yo llevo 🍷' }, { fromMe: true, status: proto.WebMessageInfo.Status.READ }),
    msg(
      'g3',
      GROUP,
      now - 1800,
      { imageMessage: { caption: 'La reserva', mimetype: 'image/jpeg', width: 1280, height: 720, fileLength: 245760, directPath: '/v/t62/demo3' } },
      { participant: ANA, pushName: 'Ana' },
    ),
    msg('g4', GROUP, now - 150, { conversation: 'Nos vemos a las 21' }, { participant: BETO, pushName: 'Beto' }),
    msg('b1', BETO, now - 86400, { audioMessage: { ptt: true, seconds: 12, mimetype: 'audio/ogg; codecs=opus' } }, { pushName: 'Beto' }),
    msg('c1', CARLOS, now - 200000, { conversation: 'Gracias por todo' }, { pushName: 'Carlos' }),
  ],
  progress: 100,
});

// Foto "de una sola vez" en vivo en el grupo: se auto-descarga al recibir.
sock.emit('messages.upsert', {
  messages: [
    msg(
      'gvo',
      GROUP,
      now - 5,
      {
        viewOnceMessageV2: {
          message: {
            imageMessage: {
              caption: '¡Sorpresa! Solo se ve una vez',
              mimetype: 'image/png',
              width: 320,
              height: 180,
              fileLength: viewOncePng.length,
              mediaKey: Buffer.from([1, 2, 3, 4]).toString('base64'),
              directPath: '/v/t62/demo-vo',
            },
          },
        },
      },
      { participant: ANA, pushName: 'Ana' },
    ),
  ],
  type: 'notify',
});

sock.emit('messages.reaction', [
  { key: { remoteJid: GROUP, id: 'g3', fromMe: false, participant: ANA }, reaction: { text: '❤️', key: { remoteJid: GROUP, id: 'rx1', fromMe: false, participant: ANA } } },
  { key: { remoteJid: GROUP, id: 'g3', fromMe: false, participant: ANA }, reaction: { text: '👍', key: { remoteJid: GROUP, id: 'rx2', fromMe: false, participant: BETO } } },
]);

// Respuestas simuladas a los envíos (texto, reacción, edición, adjuntos).
sock.sendImpl = (jid, content) => {
  const key = { id: `DEMO${Math.random().toString(36).slice(2, 8).toUpperCase()}`, remoteJid: jid, fromMe: true };
  let message: Record<string, any> = {};
  if (typeof content.text === 'string') {
    message = content.edit ? { conversation: content.text } : { extendedTextMessage: { text: content.text } };
  } else if (content.react) {
    message = { reactionMessage: { text: content.react.text, key: content.react.key } };
  } else if (content.image) {
    message = { imageMessage: { caption: content.caption, mimetype: content.mimetype, width: 320, height: 180, fileLength: Buffer.byteLength(content.image) } };
  } else if (content.document) {
    message = { documentMessage: { fileName: content.fileName, mimetype: content.mimetype, caption: content.caption, fileLength: Buffer.byteLength(content.document) } };
  } else if (content.audio) {
    message = { audioMessage: { ptt: !!content.ptt, mimetype: content.mimetype, seconds: 3 } };
  }
  // Si es "una sola vez", el servidor lo devuelve envuelto.
  const outMessage = content.viewOnce && (content.image || content.video || content.audio) ? { viewOnceMessageV2: { message } } : message;
  return {
    key,
    message: outMessage,
    messageTimestamp: Math.floor(Date.now() / 1000),
    status: proto.WebMessageInfo.Status.SERVER_ACK,
  } as unknown as WAMessage;
};

const instance = render(<App controller={controller} />, {
  exitOnCtrlC: true,
  patchConsole: false,
  alternateScreen: true,
});

void instance.waitUntilExit().then(async () => {
  await controller.shutdown();
  try {
    db.close();
  } catch {
    /* ya cerrada */
  }
  process.exit(0);
});
