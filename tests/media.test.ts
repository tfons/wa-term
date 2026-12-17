import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { proto } from '@whiskeysockets/baileys';
import { MediaDownloadError, MediaService, type MediaBytesDownloader } from '../src/media/service.js';
import { cleanUserPath, extensionForMedia, MediaStore, mimeForFile, sanitizeFileName, sanitizeSegment } from '../src/media/store.js';
import { silentLogger } from './fake.js';

const CHAT = '5491133333333@s.whatsapp.net';

function rawImageJson(id = 'm1'): string {
  const wa = proto.WebMessageInfo.fromObject({
    key: { id, remoteJid: CHAT, fromMe: false },
    message: {
      imageMessage: {
        caption: 'hola',
        mimetype: 'image/jpeg',
        mediaKey: Buffer.from([1, 2, 3, 4]),
        directPath: '/v/t62/abc',
      },
    },
    messageTimestamp: 1_700_000_000,
  });
  return JSON.stringify(wa);
}

describe('utilidades de medios', () => {
  it('elige la extensión según mimetype, nombre o tipo', () => {
    expect(extensionForMedia({ mimetype: 'image/jpeg' }, 'image')).toBe('jpg');
    expect(extensionForMedia({ mimetype: 'image/jpeg' }, 'document')).toBe('jpg');
    expect(extensionForMedia({ mimetype: 'audio/ogg; codecs=opus' }, 'voice')).toBe('ogg');
    expect(extensionForMedia({ mimetype: 'application/pdf' }, 'document')).toBe('pdf');
    expect(extensionForMedia({ mimetype: 'application/octet-stream', fileName: 'Informe.PDF' }, 'document')).toBe('pdf');
    expect(extensionForMedia({ mimetype: 'application/x-raro' }, 'document')).toBe('bin');
    expect(extensionForMedia({ mimetype: 'image/webp' }, 'sticker')).toBe('webp');
    expect(extensionForMedia(null, 'voice')).toBe('ogg');
    expect(extensionForMedia(null, 'image')).toBe('jpg');
  });

  it('sanea segmentos y nombres de archivo', () => {
    expect(sanitizeSegment('5491133333333@s.whatsapp.net')).toBe('5491133333333@s.whatsapp.net');
    expect(sanitizeSegment('a/b\\c:d*e?f')).toBe('a_b_c_d_e_f');
    expect(sanitizeSegment('../../etc/passwd')).toBe('__.._etc_passwd');
    expect(sanitizeSegment('')).toBe('_');
    expect(sanitizeFileName('C:\\Users\\ana\\Mi informe (2026).pdf')).toBe('Mi informe (2026).pdf');
    expect(sanitizeFileName('facturación año.pdf')).toBe('facturacion ano.pdf');
    expect(sanitizeFileName('')).toBe('archivo');
  });

  it('resuelve mimetypes de archivos salientes', () => {
    expect(mimeForFile('foto.JPG')).toBe('image/jpeg');
    expect(mimeForFile('doc.pdf')).toBe('application/pdf');
    expect(mimeForFile('nota.ogg')).toBe('audio/ogg');
    expect(mimeForFile('nota.opus')).toBe('audio/ogg');
    expect(mimeForFile('desconocido.zzz')).toBe('application/octet-stream');
  });

  it('limpia rutas escritas por el usuario', () => {
    expect(cleanUserPath('  "/tmp/a b.png"  ', '/home/ana')).toBe('/tmp/a b.png');
    expect(cleanUserPath("'/tmp/c d.png'", '/home/ana')).toBe('/tmp/c d.png');
    expect(cleanUserPath('~/fotos/x.jpg', '/home/ana')).toBe(join('/home/ana', 'fotos/x.jpg'));
    expect(cleanUserPath('~', '/home/ana')).toBe('/home/ana');
    expect(cleanUserPath('/tmp/a\\ b.png', '/home/ana')).toBe('/tmp/a b.png');
    expect(cleanUserPath('   ', '/home/ana')).toBe('');
  });

  it('expande variables de entorno en las rutas', () => {
    const env = { HOME: '/home/ana', USERPROFILE: 'C:\\Users\\ana', MI_FOTO: '/tmp/foto.jpg' };
    expect(cleanUserPath('$HOME/fotos/x.jpg', '/home/ana', env)).toBe('/home/ana/fotos/x.jpg');
    expect(cleanUserPath('${HOME}/fotos/x.jpg', '/home/ana', env)).toBe('/home/ana/fotos/x.jpg');
    expect(cleanUserPath('%USERPROFILE%\\fotos\\x.jpg', 'C:\\Users\\ana', env)).toBe('C:\\Users\\ana\\fotos\\x.jpg');
    expect(cleanUserPath('$MI_FOTO', '/home/ana', env)).toBe('/tmp/foto.jpg');
  });

  it('expande ~ que viene de una variable de entorno', () => {
    // El orden importa: primero se expande la variable y luego la virgulilla,
    // porque `$VAR` puede contener una `~` que aún no se ha resuelto.
    expect(cleanUserPath('$PADRE/hijo', '/home/ana', { PADRE: '~' })).toBe(join('/home/ana', 'hijo'));
  });

  it('deja la ruta intacta si la variable no existe, sin lanzar', () => {
    const env = { HOME: '/home/ana' };
    expect(cleanUserPath('$NO_EXISTE/x.jpg', '/home/ana', env)).toBe('$NO_EXISTE/x.jpg');
    expect(cleanUserPath('${TAMPOCO}/x.jpg', '/home/ana', env)).toBe('${TAMPOCO}/x.jpg');
    expect(cleanUserPath('%NADA%\\x.jpg', '/home/ana', env)).toBe('%NADA%\\x.jpg');
  });

  it('no confunde un dólar suelto con una variable', () => {
    const env = { HOME: '/home/ana' };
    expect(cleanUserPath('/tmp/precio$', '/home/ana', env)).toBe('/tmp/precio$');
    expect(cleanUserPath('a$ b', '/home/ana', env)).toBe('a$ b');
  });
});

describe('MediaStore', () => {
  let dir: string;
  let store: MediaStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'wa-term-media-'));
    store = new MediaStore(dir);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('guarda, lee, consulta y borra archivos dentro de <home>/media', () => {
    const rel = store.relativePath(CHAT, 'MSG1', 'JPG');
    expect(rel).toBe('media/5491133333333@s.whatsapp.net/MSG1.jpg');
    const saved = store.save(rel, Buffer.from([1, 2, 3, 4, 5]));
    expect(saved).toEqual({ path: rel, bytes: 5 });
    expect(store.exists(rel)).toBe(true);
    expect(store.stat(rel)).toEqual({ bytes: 5 });
    expect(store.read(rel)).toEqual(Buffer.from([1, 2, 3, 4, 5]));
    expect(store.absPath(rel)).toBe(join(dir, 'media', '5491133333333@s.whatsapp.net', 'MSG1.jpg'));
    expect(readFileSync(store.absPath(rel)).length).toBe(5);

    // Sobrescribir el mismo archivo funciona.
    store.save(rel, Buffer.from([9, 9]));
    expect(store.read(rel)).toEqual(Buffer.from([9, 9]));

    store.remove(rel);
    expect(store.exists(rel)).toBe(false);
    expect(store.stat(rel)).toBeNull();
    store.remove(rel); // borrar dos veces no lanza

    store.save(store.relativePath(CHAT, 'OTRO', 'png'), Buffer.from([1]));
    store.clearAll();
    expect(existsSync(store.mediaDir)).toBe(false);
    expect(store.exists(rel)).toBe(false);
  });

  it('impide rutas que escapan de la carpeta de datos', () => {
    expect(() => store.absPath('../secreto.txt')).toThrow(/fuera/);
    expect(() => store.absPath('media/../../secreto.txt')).toThrow(/fuera/);
    expect(store.exists('../secreto.txt')).toBe(false);
    expect(store.exists(null)).toBe(false);
    // La ruta relativa generada siempre queda dentro.
    const rel = store.relativePath('../../etc', '../x', 'png');
    expect(relative(dir, store.absPath(rel)).startsWith('..')).toBe(false);
  });
});

describe('MediaService', () => {
  let dir: string;
  let store: MediaStore;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'wa-term-media-'));
    store = new MediaStore(dir);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function service(downloader: MediaBytesDownloader, maxDownloadMb = 10, maxConcurrent = 2): MediaService {
    return new MediaService(store, { logger: silentLogger, maxDownloadMb, maxConcurrent, downloader });
  }

  it('reconstruye el WAMessage original desde el JSON guardado', () => {
    const wa = MediaService.reviveRawMessage(rawImageJson('m1'));
    expect(wa.key.id).toBe('m1');
    expect(wa.key.remoteJid).toBe(CHAT);
    const img = wa.message?.imageMessage;
    expect(img?.caption).toBe('hola');
    expect(img?.mimetype).toBe('image/jpeg');
    expect(Buffer.from(img?.mediaKey ?? []).toString('hex')).toBe('01020304');
  });

  it('descarga, guarda en la caché y deduplica descargas concurrentes', async () => {
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const svc = service(async () => {
      calls++;
      await gate;
      return Buffer.from([10, 20, 30, 40]);
    });
    const params = {
      chatJid: CHAT,
      messageId: 'm1',
      rawJson: rawImageJson('m1'),
      media: { mimetype: 'image/jpeg', caption: 'hola' },
      type: 'image' as const,
      sock: null,
    };
    const p1 = svc.download(params);
    const p2 = svc.download(params);
    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(calls).toBe(1);
    expect(r1).toEqual(r2);
    expect(r1.path).toBe('media/5491133333333@s.whatsapp.net/m1.jpg');
    expect(r1.bytes).toBe(4);
    expect(store.read(r1.path)).toEqual(Buffer.from([10, 20, 30, 40]));
    expect(existsSync(join(dir, r1.path))).toBe(true);
  });

  it('clasifica errores: 404/410 como missing, otros como error y límite de tamaño', async () => {
    const notFound = Object.assign(new Error('not found'), { output: { statusCode: 404 } });
    await expect(
      service(async () => {
        throw notFound;
      }).download({ chatJid: CHAT, messageId: 'm1', rawJson: rawImageJson('m1'), media: { mimetype: 'image/jpeg' }, type: 'image', sock: null }),
    ).rejects.toMatchObject({ code: 'missing' });

    const network = Object.assign(new Error('timeout'), { output: { statusCode: 500 } });
    const err = await service(async () => {
      throw network;
    })
      .download({ chatJid: CHAT, messageId: 'm1', rawJson: rawImageJson('m1'), media: { mimetype: 'image/jpeg' }, type: 'image', sock: null })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MediaDownloadError);
    expect((err as MediaDownloadError).code).toBe('error');
    expect((err as Error).message).toContain('timeout');

    const empty = await service(async () => Buffer.alloc(0))
      .download({ chatJid: CHAT, messageId: 'm1', rawJson: rawImageJson('m1'), media: { mimetype: 'image/jpeg' }, type: 'image', sock: null })
      .catch((e: unknown) => e);
    expect((empty as MediaDownloadError).code).toBe('missing');

    // Límite de tamaño: 1 MB y un buffer de algo más de 1 MB.
    const big = Buffer.alloc(1024 * 1024 + 10, 1);
    const tooLarge = await service(async () => big, 1)
      .download({ chatJid: CHAT, messageId: 'big', rawJson: rawImageJson('big'), media: { mimetype: 'application/octet-stream' }, type: 'document', sock: null })
      .catch((e: unknown) => e);
    expect((tooLarge as MediaDownloadError).code).toBe('too_large');
    expect(store.exists('media/5491133333333@s.whatsapp.net/big.bin')).toBe(false);

    // JSON corrupto.
    const badJson = await service(async () => Buffer.from([1]))
      .download({ chatJid: CHAT, messageId: 'bad', rawJson: '{no-json', media: null, type: 'image', sock: null })
      .catch((e: unknown) => e);
    expect((badJson as MediaDownloadError).code).toBe('missing');
  });

  it('respeta el límite de descargas simultáneas', async () => {
    let running = 0;
    let maxRunning = 0;
    const svc = service(async () => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((r) => setTimeout(r, 25));
      running--;
      return Buffer.from([1, 2, 3]);
    }, 10, 1);
    const ids = ['a', 'b', 'c'];
    await Promise.all(
      ids.map((id) =>
        svc.download({ chatJid: CHAT, messageId: id, rawJson: rawImageJson(id), media: { mimetype: 'image/jpeg' }, type: 'image', sock: null }),
      ),
    );
    expect(maxRunning).toBe(1);
    for (const id of ids) expect(store.exists(`media/5491133333333@s.whatsapp.net/${id}.jpg`)).toBe(true);
  });

  it('saveBuffer guarda una copia local de un archivo propio enviado', () => {
    const svc = service(async () => Buffer.alloc(0));
    const saved = svc.saveBuffer({
      chatJid: CHAT,
      messageId: 'OWN1',
      buffer: Buffer.from([7, 7, 7]),
      media: { mimetype: 'image/jpeg', viewOnce: true },
      type: 'image',
    });
    expect(saved.path).toBe('media/5491133333333@s.whatsapp.net/OWN1.jpg');
    expect(store.read(saved.path)).toEqual(Buffer.from([7, 7, 7]));
  });
});
