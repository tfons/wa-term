import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { migrate, openDatabase, SCHEMA_VERSION, type Db } from '../src/store/db.js';
import { ChatRepo } from '../src/store/chats.repo.js';
import { ContactRepo } from '../src/store/contacts.repo.js';
import { MessageRepo } from '../src/store/messages.repo.js';
import { buildPreview, deriveChatViews, filterChatViews, resolveChatName, searchContacts, summarizeReactions, totalUnread } from '../src/store/derive.js';
import type { MessageRecord } from '../src/store/types.js';
import type { NormalizedMessage } from '../src/whatsapp/content.js';

const CHAT = '5491133333333@s.whatsapp.net';
const OTHER = '5491144444444@s.whatsapp.net';
const ME = '5491100000000@s.whatsapp.net';

function msg(partial: Partial<NormalizedMessage> = {}): NormalizedMessage {
  return {
    id: 'm1',
    chatJid: CHAT,
    senderJid: CHAT,
    fromMe: false,
    type: 'text',
    body: 'hola',
    timestamp: 1_700_000_000,
    status: 'read',
    quoted: null,
    media: null,
    deleted: false,
    editedAt: null,
    ...partial,
  };
}

function record(partial: Partial<MessageRecord> = {}): MessageRecord {
  return {
    ...msg(),
    reactions: {},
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

describe('repositorios SQLite', () => {
  let db: Db;
  let chats: ChatRepo;
  let messages: MessageRepo;
  let contacts: ContactRepo;

  beforeEach(() => {
    db = openDatabase(':memory:');
    chats = new ChatRepo(db);
    messages = new MessageRepo(db);
    contacts = new ContactRepo(db);
  });

  it('inserta chats y conserva campos no especificados en upserts parciales', () => {
    chats.upsert({ jid: CHAT, name: 'Ana', unread: 3, archived: false, pinned: true });
    chats.upsert({ jid: CHAT, unread: 5 });
    const chat = chats.get(CHAT)!;
    expect(chat).toMatchObject({ name: 'Ana', unread: 5, pinned: true, isGroup: false, archived: false });
    chats.addUnread(CHAT, 2);
    expect(chats.get(CHAT)!.unread).toBe(7);
    chats.setUnread(CHAT, -4);
    expect(chats.get(CHAT)!.unread).toBe(0);
    chats.setArchived(CHAT, true);
    expect(chats.get(CHAT)!.archived).toBe(true);
  });

  it('ordena chats por fijados y actividad', () => {
    chats.upsert({ jid: OTHER, name: 'Beto' });
    chats.upsert({ jid: CHAT, name: 'Ana' });
    chats.setLastMessage(OTHER, 100, 'hola', '');
    chats.setLastMessage(CHAT, 200, 'hola', '');
    expect(chats.list().map((c) => c.jid)).toEqual([CHAT, OTHER]);
    chats.upsert({ jid: OTHER, pinned: true });
    expect(chats.list().map((c) => c.jid)).toEqual([OTHER, CHAT]);
  });

  it('guarda mensajes, no degrada acuses y conserva reacciones', () => {
    messages.upsert(msg({ fromMe: true, status: 'sent' }), { raw: null });
    expect(messages.get(CHAT, 'm1')!.status).toBe('sent');
    expect(messages.setStatus(CHAT, 'm1', 'delivered')).toBe(true);
    expect(messages.setStatus(CHAT, 'm1', 'read')).toBe(true);
    expect(messages.setStatus(CHAT, 'm1', 'delivered')).toBe(false);
    expect(messages.get(CHAT, 'm1')!.status).toBe('read');

    messages.setReactions(CHAT, 'm1', { [ME]: '👍' });
    // Un upsert posterior (eco, historial) no debe degradar el estado ni borrar reacciones.
    messages.upsert(msg({ fromMe: true, status: 'sent', body: 'editado por eco' }));
    const stored = messages.get(CHAT, 'm1')!;
    expect(stored.status).toBe('read');
    expect(stored.reactions).toEqual({ [ME]: '👍' });
    expect(stored.body).toBe('editado por eco');
  });

  it('aplica ediciones, revocaciones y borrados', () => {
    messages.upsert(msg({ fromMe: true, status: 'delivered' }));
    messages.applyEdit(msg({ fromMe: true, body: 'corregido', editedAt: 1_700_000_100 }));
    let stored = messages.get(CHAT, 'm1')!;
    expect(stored).toMatchObject({ body: 'corregido', editedAt: 1_700_000_100, status: 'delivered' });

    messages.setReactions(CHAT, 'm1', { [ME]: '❤️' });
    messages.markDeleted(CHAT, 'm1');
    stored = messages.get(CHAT, 'm1')!;
    expect(stored).toMatchObject({ deleted: true, type: 'deleted', body: '', media: null, quoted: null, reactions: {}, raw: null });

    messages.upsert(msg({ id: 'm2' }));
    messages.delete(CHAT, 'm2');
    expect(messages.get(CHAT, 'm2')).toBeNull();
    messages.deleteByChat(CHAT);
    expect(messages.countByChat(CHAT)).toBe(0);
  });

  it('lista los últimos N mensajes en orden cronológico', () => {
    for (let i = 1; i <= 10; i++) {
      messages.upsert(msg({ id: `m${i}`, body: `texto ${i}`, timestamp: 1_700_000_000 + i }));
    }
    const list = messages.listByChat(CHAT, 3);
    expect(list.map((m) => m.id)).toEqual(['m8', 'm9', 'm10']);
    expect(messages.lastByChat(CHAT)!.id).toBe('m10');
    // Otro chat no interfiere.
    messages.upsert(msg({ id: 'x', chatJid: OTHER, timestamp: 1_700_000_500 }));
    expect(messages.lastByChat(CHAT)!.id).toBe('m10');
    expect(messages.lastByChat(OTHER)!.id).toBe('x');
  });

  it('guarda el estado de medios/view-once y no lo pisa con upserts posteriores', () => {
    messages.upsert(
      msg({ id: 'v1', type: 'image', media: { mimetype: 'image/jpeg', width: 10, height: 10, viewOnce: true } }),
      { raw: '{"key":{"id":"v1"}}' },
    );
    let stored = messages.get(CHAT, 'v1')!;
    expect(stored).toMatchObject({ viewOnce: true, mediaState: 'none', mediaPath: null, viewOnceViewed: false });
    expect(stored.raw).toBe('{"key":{"id":"v1"}}');

    messages.setMediaDownloaded(CHAT, 'v1', { path: 'media/x/v1.jpg', bytes: 1234, downloadedAt: 500 });
    messages.markViewOnceViewed(CHAT, 'v1');
    expect(messages.get(CHAT, 'v1')).toMatchObject({
      mediaState: 'downloaded',
      mediaPath: 'media/x/v1.jpg',
      mediaBytes: 1234,
      downloadedAt: 500,
      viewOnceViewed: true,
    });

    // Eco/duplicado del mismo mensaje: conserva la caché y el acuse viewed.
    messages.upsert(msg({ id: 'v1', type: 'image', media: { mimetype: 'image/jpeg', width: 10, height: 10, viewOnce: true } }));
    stored = messages.get(CHAT, 'v1')!;
    expect(stored).toMatchObject({ viewOnce: true, mediaState: 'downloaded', mediaPath: 'media/x/v1.jpg', viewOnceViewed: true });
    expect(stored.raw).toBe('{"key":{"id":"v1"}}');

    messages.setMediaState(CHAT, 'v1', 'missing', { clearPath: true });
    expect(messages.get(CHAT, 'v1')).toMatchObject({ mediaState: 'missing', mediaPath: null, mediaBytes: null });
    messages.setMediaState(CHAT, 'v1', 'error');
    expect(messages.get(CHAT, 'v1')!.mediaState).toBe('error');
  });

  it('migra una base de datos de la versión 0 añadiendo las columnas de medios', () => {
    const legacy = new Database(':memory:');
    legacy.exec(`
      CREATE TABLE messages (
        id TEXT NOT NULL, chat_jid TEXT NOT NULL, sender_jid TEXT NOT NULL DEFAULT '', from_me INTEGER NOT NULL DEFAULT 0,
        type TEXT NOT NULL DEFAULT 'text', body TEXT NOT NULL DEFAULT '', timestamp INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'sent',
        quoted_json TEXT, media_json TEXT, reactions_json TEXT NOT NULL DEFAULT '{}', deleted INTEGER NOT NULL DEFAULT 0,
        edited_at INTEGER, raw TEXT, PRIMARY KEY (chat_jid, id)
      );
    `);
    legacy.prepare("INSERT INTO messages (id, chat_jid, type, timestamp) VALUES ('old', ?, 'image', 100)").run(CHAT);
    migrate(legacy);
    migrate(legacy); // idempotente
    const repo = new MessageRepo(legacy);
    expect(repo.get(CHAT, 'old')).toMatchObject({
      id: 'old',
      viewOnce: false,
      mediaState: 'none',
      mediaPath: null,
      mediaBytes: null,
      downloadedAt: null,
      viewOnceViewed: false,
    });
    expect((legacy.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION);
    legacy.close();
  });

  it('guarda y actualiza contactos con COALESCE', () => {
    contacts.upsert({ jid: CHAT, name: 'Ana', notify: 'Anita', phone: '5491133333333', updatedAt: 1 });
    contacts.upsert({ jid: CHAT, name: null, notify: 'Ana Nueva', phone: null, updatedAt: 2 });
    const c = contacts.get(CHAT)!;
    expect(c).toMatchObject({ name: 'Ana', notify: 'Ana Nueva', phone: '5491133333333' });
    contacts.upsertMany([{ jid: OTHER, name: 'Beto', notify: null, phone: null, updatedAt: 3 }]);
    expect(contacts.list().map((x) => x.jid)).toEqual([CHAT, OTHER]);
    expect(contacts.count()).toBe(2);
  });

  afterEach(() => {
    db.close();
  });
});

describe('derive', () => {
  it('resuelve el nombre del chat con prioridad contacto > nombre > teléfono', () => {
    const base = { jid: CHAT, name: 'Nombre Chat', phone: '5491133333333', isGroup: false, unread: 0, archived: false, pinned: false, mutedUntil: null, lastMessageAt: null, lastPreview: '', lastSender: '', updatedAt: 0 };
    expect(resolveChatName(base, () => 'Contacto')).toBe('Contacto');
    expect(resolveChatName(base, () => null)).toBe('Nombre Chat');
    expect(resolveChatName({ ...base, name: null }, () => null)).toBe('+5491133333333');
    expect(resolveChatName({ ...base, name: null, phone: null }, () => null)).toBe('+5491133333333');
  });

  it('construye previews por tipo de mensaje y autor', () => {
    const nameOf = (jid: string) => (jid === ME ? 'Tú' : jid === CHAT ? 'Ana' : jid);
    expect(buildPreview(record({ body: 'hola' }), false, nameOf)).toBe('hola');
    expect(buildPreview(record({ body: 'hola', fromMe: true, senderJid: ME }), false, nameOf)).toBe('Tú: hola');
    expect(buildPreview(record({ body: 'hola', senderJid: OTHER }), true, nameOf)).toBe(`${OTHER}: hola`);
    expect(buildPreview(record({ type: 'image', body: 'mira' }), false, nameOf)).toBe('[Foto] mira');
    expect(buildPreview(record({ type: 'image', body: '' }), false, nameOf)).toBe('[Foto]');
    expect(buildPreview(record({ type: 'document', body: '', media: { fileName: 'a.pdf' } }), false, nameOf)).toBe('[Documento] a.pdf');
    expect(buildPreview(record({ type: 'voice', body: '', media: { seconds: 7 } }), false, nameOf)).toBe('[Nota de voz] (0:07)');
    expect(buildPreview(record({ type: 'poll', body: '¿Cena?\n• Sí\n• No' }), false, nameOf)).toBe('¿Cena?');
    expect(buildPreview(record({ type: 'deleted', deleted: true }), false, nameOf)).toBe('🚫 Mensaje eliminado');
    expect(buildPreview(record({ type: 'sticker', body: '' }), false, nameOf)).toBe('[Sticker]');
    expect(buildPreview(record({ body: 'linea1\nlinea2' }), false, nameOf)).toBe('linea1 linea2');
    // Medios de una sola vez: la etiqueta lo indica.
    expect(buildPreview(record({ type: 'image', body: 'mira', media: { viewOnce: true } }), false, nameOf)).toBe('[Foto] (una vez) mira');
    expect(buildPreview(record({ type: 'image', body: '', media: { viewOnce: true } }), false, nameOf)).toBe('[Foto] (una vez)');
    expect(buildPreview(record({ type: 'voice', body: '', media: { seconds: 5, viewOnce: true } }), false, nameOf)).toBe('[Nota de voz] (una vez) (0:05)');
  });

  it('deriva vistas, filtra por archivo/búsqueda y suma no leídos', () => {
    const mk = (jid: string, name: string | null, archived: boolean, unread: number, preview: string, lastSender = '', isGroup = false) => ({
      jid, name, phone: null, isGroup, unread, archived, pinned: false, mutedUntil: null, lastMessageAt: 100, lastPreview: preview, lastSender, updatedAt: 0,
    });
    const records = [
      mk('a@s.whatsapp.net', 'Ana', false, 2, 'hola'),
      mk('g@g.us', 'Familia', false, 1, '{sender}: cena', 'b@s.whatsapp.net', true),
      mk('c@s.whatsapp.net', 'Carlos', true, 0, 'archivado'),
    ];
    const views = deriveChatViews(records, () => null, (jid) => (jid === 'b@s.whatsapp.net' ? 'Beto' : jid));
    expect(views[1]!.lastPreviewText).toBe('Beto: cena');
    expect(totalUnread(records)).toBe(3);
    expect(filterChatViews(views, { search: '', showArchived: false }).map((v) => v.displayName)).toEqual(['Ana', 'Familia']);
    expect(filterChatViews(views, { search: '', showArchived: true }).map((v) => v.displayName)).toEqual(['Carlos']);
    expect(filterChatViews(views, { search: 'beto', showArchived: false }).map((v) => v.displayName)).toEqual(['Familia']);
    expect(filterChatViews(views, { search: 'ANA', showArchived: false }).map((v) => v.displayName)).toEqual(['Ana']);
  });

  it('busca contactos y resume reacciones', () => {
    const contacts = [
      { jid: 'a', name: 'Ana Pérez', notify: null, phone: '5491133333333', updatedAt: 0 },
      { jid: 'b', name: null, notify: 'Beto', phone: '5491144444444', updatedAt: 0 },
    ];
    expect(searchContacts(contacts, 'perez').map((c) => c.jid)).toEqual(['a']);
    expect(searchContacts(contacts, '4444').map((c) => c.jid)).toEqual(['b']);
    expect(searchContacts(contacts, '').length).toBe(2);
    expect(summarizeReactions({ a: '👍', b: '👍', c: '❤️', d: '' })).toEqual([
      { emoji: '👍', count: 2 },
      { emoji: '❤️', count: 1 },
    ]);
  });
});
