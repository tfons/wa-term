/**
 * Demo de la TUI con datos simulados (sin WhatsApp): útil para probar la
 * interfaz en un pseudo-terminal. Lo usa scripts/pty-driver.mjs.
 */
import { proto, type WAMessage } from '@whiskeysockets/baileys';
import { render } from 'ink';
import React from 'react';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AppController } from '../src/app/controller.js';
import { defaultConfig } from '../src/config/config.js';
import { resolvePaths } from '../src/config/paths.js';
import { openDatabase } from '../src/store/db.js';
import { App } from '../src/tui/App.js';
import { WaConnection } from '../src/whatsapp/connection.js';
import { FakeSocket, silentLogger } from '../tests/fake.js';

const ANA = '5491133333333@s.whatsapp.net';
const BETO = '5491144444444@s.whatsapp.net';
const CARLOS = '5491155555555@s.whatsapp.net';
const GROUP = '120363000000000000@g.us';
const ME = '5491100000000@s.whatsapp.net';

const now = Math.floor(Date.now() / 1000);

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
const connection = new WaConnection({ authDir: join(tmpdir(), 'wa-term-demo-auth'), logger: silentLogger });
const controller = new AppController({
  paths: resolvePaths({ WA_TERM_HOME: join(tmpdir(), 'wa-term-demo-home') }),
  config: { ...defaultConfig, bell: false },
  logger: silentLogger,
  db,
  connection,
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
      { imageMessage: { caption: 'La reserva', mimetype: 'image/jpeg', width: 1280, height: 720, fileLength: 245760 } },
      { participant: ANA, pushName: 'Ana' },
    ),
    msg('g4', GROUP, now - 150, { conversation: 'Nos vemos a las 21' }, { participant: BETO, pushName: 'Beto' }),
    msg('b1', BETO, now - 86400, { audioMessage: { ptt: true, seconds: 12, mimetype: 'audio/ogg; codecs=opus' } }, { pushName: 'Beto' }),
    msg('c1', CARLOS, now - 200000, { conversation: 'Gracias por todo' }, { pushName: 'Carlos' }),
  ],
  progress: 100,
});

sock.emit('messages.reaction', [
  { key: { remoteJid: GROUP, id: 'g3', fromMe: false, participant: ANA }, reaction: { text: '❤️', key: { remoteJid: GROUP, id: 'rx1', fromMe: false, participant: ANA } } },
  { key: { remoteJid: GROUP, id: 'g3', fromMe: false, participant: ANA }, reaction: { text: '👍', key: { remoteJid: GROUP, id: 'rx2', fromMe: false, participant: BETO } } },
]);

// Mensajes de ejemplo para enviar desde la demo.
sock.sendImpl = (jid, content) => {
  const key = { id: `DEMO${Math.random().toString(36).slice(2, 8).toUpperCase()}`, remoteJid: jid, fromMe: true };
  let message: Record<string, any> = {};
  if (typeof content.text === 'string') {
    message = { extendedTextMessage: { text: content.text } };
    if (content.edit) message = { conversation: content.text };
  } else if (content.react) {
    message = { reactionMessage: { text: content.react.text, key: content.react.key } };
  }
  return {
    key,
    message,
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
