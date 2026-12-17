import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanMediaCache, resetCredentials } from '../src/app/maintenance.js';
import { preparePaths, resolvePaths } from '../src/config/paths.js';
import { MediaStore } from '../src/media/store.js';
import { openDatabase } from '../src/store/db.js';
import { MessageRepo } from '../src/store/messages.repo.js';
import type { NormalizedMessage } from '../src/whatsapp/content.js';

/**
 * `--clean-media` y `--reset` tocan la carpeta de datos por completo. Estos
 * tests comprueban la coherencia: borrar los archivos y dejar la base de datos
 * apuntando a ellos sería peor que no borrar nada.
 */
const dirs: string[] = [];

function tempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), 'wa-term-maint-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function mediaMessage(partial: Partial<NormalizedMessage> = {}): NormalizedMessage {
  return {
    id: 'm1',
    chatJid: '5491133333333@s.whatsapp.net',
    senderJid: '5491133333333@s.whatsapp.net',
    fromMe: false,
    type: 'image',
    body: '',
    timestamp: 1_700_000_000,
    status: 'read',
    quoted: null,
    media: { mimetype: 'image/jpeg', fileName: null, caption: null, seconds: null, pageCount: null, viewOnce: false },
    deleted: false,
    editedAt: null,
    ...partial,
  };
}

describe('mantenimiento de la carpeta de datos', () => {
  it('cleanMediaCache borra media/ y deja la base de datos coherente', () => {
    const home = tempHome();
    const paths = resolvePaths({ WA_TERM_HOME: home });
    const store = new MediaStore(home);

    // Un mensaje con medio descargado y marcado como "una sola vez" ya visto.
    const db = openDatabase(paths.dbFile);
    const repo = new MessageRepo(db);
    const media = mediaMessage({ viewOnce: true } as Partial<NormalizedMessage>);
    repo.upsert(media);
    const relative = store.relativePath(media.chatJid, media.id, 'jpg');
    store.save(relative, Buffer.from([1, 2, 3]));
    repo.setMediaDownloaded(media.chatJid, media.id, { path: relative, bytes: 3 });
    repo.markViewOnceViewed(media.chatJid, media.id);
    db.close();

    // Antes: el archivo existe y la fila apunta a él.
    expect(existsSync(store.absPath(relative))).toBe(true);

    const result = cleanMediaCache(paths);

    // Los archivos desaparecen y la carpeta de medios queda vacía o inexistente.
    expect(existsSync(store.absPath(relative))).toBe(false);
    expect(result.mediaDir).toBe(MediaStore.dirFor(home));
    expect(result.dbCleared).toBe(true);

    // Y la fila ya no apunta a un archivo fantasma.
    const db2 = openDatabase(paths.dbFile);
    const row = new MessageRepo(db2).get(media.chatJid, media.id);
    db2.close();
    expect(row).not.toBeNull();
    expect(row?.mediaPath).toBeNull();
    expect(row?.mediaBytes).toBeNull();
    expect(row?.mediaState).toBe('none');
    expect(row?.viewOnceViewed).toBe(false);
  });

  it('cleanMediaCache conserva los chats y los mensajes de texto', () => {
    const home = tempHome();
    const paths = resolvePaths({ WA_TERM_HOME: home });

    const db = openDatabase(paths.dbFile);
    const repo = new MessageRepo(db);
    repo.upsert(mediaMessage({ id: 'texto', type: 'text', body: 'hola', media: null }));
    db.close();

    cleanMediaCache(paths);

    const db2 = openDatabase(paths.dbFile);
    const row = new MessageRepo(db2).get('5491133333333@s.whatsapp.net', 'texto');
    db2.close();
    expect(row?.body).toBe('hola');
  });

  it('cleanMediaCache funciona aunque la base de datos no exista todavía', () => {
    const home = tempHome();
    const paths = resolvePaths({ WA_TERM_HOME: home });
    // Sin llamar a openDatabase: primer arranque, no hay cache.db.
    expect(existsSync(paths.dbFile)).toBe(false);

    const result = cleanMediaCache(paths);

    // `openDatabase` crea y migra el archivo si falta, así que el UPDATE se
    // aplica sobre una base recién creada; lo que importa es que no falle.
    expect(result.mediaDir).toContain('media');
    expect(existsSync(MediaStore.dirFor(home))).toBe(false);
  });

  it('cleanMediaCache es idempotente', () => {
    const home = tempHome();
    const paths = resolvePaths({ WA_TERM_HOME: home });

    const db = openDatabase(paths.dbFile);
    new MessageRepo(db).upsert(mediaMessage());
    db.close();

    cleanMediaCache(paths);
    expect(() => cleanMediaCache(paths)).not.toThrow();
  });

  it('cleanMediaCache borra los archivos pero no toca auth/', () => {
    const home = tempHome();
    const paths = resolvePaths({ WA_TERM_HOME: home });
    const store = new MediaStore(home);
    const relative = store.relativePath('chat@s.whatsapp.net', 'x', 'jpg');
    store.save(relative, Buffer.from([9]));

    // Simula credenciales presentes.
    preparePaths(paths);
    const authFile = join(paths.authDir, 'creds.json');
    writeFileSync(authFile, '{"fake":true}');
    const db = openDatabase(paths.dbFile);
    db.close();

    cleanMediaCache(paths);

    expect(existsSync(store.absPath(relative))).toBe(false);
    expect(existsSync(paths.authDir)).toBe(true);
    expect(existsSync(authFile)).toBe(true);
  });

  it('resetCredentials borra auth/ y conserva cache.db y media/', () => {
    const home = tempHome();
    const paths = resolvePaths({ WA_TERM_HOME: home });
    const store = new MediaStore(home);
    const relative = store.relativePath('chat@s.whatsapp.net', 'x', 'jpg');
    store.save(relative, Buffer.from([1]));
    const db = openDatabase(paths.dbFile);
    db.close();

    const removed = resetCredentials(paths);

    expect(removed).toBe(paths.authDir);
    expect(existsSync(paths.authDir)).toBe(false);
    // La caché se conserva a propósito: solo se pierde la sesión.
    expect(existsSync(paths.dbFile)).toBe(true);
    expect(existsSync(store.absPath(relative))).toBe(true);
  });

  it('resetCredentials no lanza si auth/ no existe', () => {
    const home = tempHome();
    const paths = resolvePaths({ WA_TERM_HOME: home });
    expect(existsSync(paths.authDir)).toBe(false);
    expect(() => resetCredentials(paths)).not.toThrow();
  });

  it('MediaStore.dirFor no crea nada en disco', () => {
    const home = join(tempHome(), 'todavia-no');
    const dir = MediaStore.dirFor(home);
    expect(dir.endsWith('media')).toBe(true);
    expect(existsSync(home)).toBe(false);
  });

  it('cleanMediaCache deja media/ sin subcarpetas por chat', () => {
    const home = tempHome();
    const paths = resolvePaths({ WA_TERM_HOME: home });
    const store = new MediaStore(home);
    for (const chat of ['a@s.whatsapp.net', 'b@s.whatsapp.net']) {
      store.save(store.relativePath(chat, 'm1', 'jpg'), Buffer.from([1]));
    }

    cleanMediaCache(paths);

    const mediaDir = MediaStore.dirFor(home);
    expect(existsSync(mediaDir)).toBe(false);
    if (existsSync(mediaDir)) expect(readdirSync(mediaDir)).toHaveLength(0);
  });
});
