import { describe, expect, it, afterEach } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { preparePaths, permissionsWarning, resolvePaths } from '../src/config/paths.js';
import { createLogger } from '../src/util/log.js';
import { MediaStore } from '../src/media/store.js';
import { openDatabase } from '../src/store/db.js';
import { MessageRepo } from '../src/store/messages.repo.js';
import { DIR_MODE, FILE_MODE, ensurePrivateDir, isDirWorldAccessible, posixModesApply } from '../src/util/perms.js';

/**
 * La carpeta de datos guarda credenciales de sesión, historial y medios: en
 * POSIX debe ser privada del usuario. En Windows los bits POSIX no aplican, así
 * que los casos que dependen del modo se saltan explícitamente.
 */
const posix = posixModesApply();

const dirs: string[] = [];
const loggers: Logger[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'wa-term-perms-'));
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  // Los loggers de pino escriben de forma asíncrona: hay que drenarlos antes de
  // borrar su carpeta, o el flush posterior revienta con ENOENT.
  for (const logger of loggers.splice(0)) {
    await new Promise<void>((resolve) => logger.flush(() => resolve()));
  }
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Modo POSIX de un directorio (solo los bits de permiso). */
function modeOf(path: string): number {
  return statSync(path).mode & 0o777;
}

describe('permisos de la carpeta de datos', () => {
  it.skipIf(!posix)('preparePaths crea home, auth, media y logs en 0700', () => {
    const home = join(tempDir(), 'data');
    const paths = resolvePaths({ WA_TERM_HOME: home });

    preparePaths(paths);

    expect(modeOf(paths.home)).toBe(DIR_MODE);
    expect(modeOf(paths.authDir)).toBe(DIR_MODE);
    expect(modeOf(join(home, 'media'))).toBe(DIR_MODE);
    expect(modeOf(join(home, 'logs'))).toBe(DIR_MODE);
  });

  it.skipIf(!posix)('preparePaths corrige un home preexistente con permisos laxos', () => {
    const home = join(tempDir(), 'laxo');
    // Simula una instalación previa: el directorio ya existe y es legible por todos.
    mkdirSync(home, { recursive: true, mode: 0o755 });
    chmodSync(home, 0o755);
    expect(isDirWorldAccessible(home)).toBe(true);

    preparePaths(resolvePaths({ WA_TERM_HOME: home }));

    // mkdirSync ignora el mode si el directorio existe; el chmod es lo que arregla.
    expect(modeOf(home)).toBe(DIR_MODE);
    expect(isDirWorldAccessible(home)).toBe(false);
  });

  it.skipIf(!posix)('permissionsWarning avisa solo cuando el home es accesible por otros', () => {
    const home = join(tempDir(), 'aviso');
    const paths = resolvePaths({ WA_TERM_HOME: home });

    // Antes de crearlo no se puede determinar el modo: sin aviso.
    expect(permissionsWarning(paths)).toBeNull();

    mkdirSync(home, { recursive: true, mode: 0o755 });
    chmodSync(home, 0o755);
    const warning = permissionsWarning(paths);
    expect(warning).toContain(home);
    expect(warning).toContain('chmod 700');

    chmodSync(home, DIR_MODE);
    expect(permissionsWarning(paths)).toBeNull();
  });

  it('permissionsWarning devuelve null en vez de lanzar si la ruta no existe', () => {
    const paths = resolvePaths({ WA_TERM_HOME: join(tempDir(), 'inexistente', 'profundo') });
    expect(() => permissionsWarning(paths)).not.toThrow();
    expect(permissionsWarning(paths)).toBeNull();
  });

  it('ensurePrivateDir no lanza aunque no pueda ajustar el modo', () => {
    // Un fichero ocupando el nombre del directorio padre: el mkdir recursivo
    // falla con ENOTDIR y la función debe tragarse el error. Se usa un
    // bloqueador real en vez de una ruta del sistema porque en Node 22
    // `mkdirSync(..., { recursive: true })` bajo /proc no falla: se queda
    // dentro del C++ reintentando para siempre. El `try/catch` de la función
    // nunca llega a ejecutarse y el test cuelga con la CPU al 100%.
    const blocker = join(tempDir(), 'ocupado');
    writeFileSync(blocker, '');
    expect(() => ensurePrivateDir(join(blocker, 'sub'))).not.toThrow();
  });

  it.skipIf(!posix)('createLogger crea el log en 0600 y su carpeta en 0700', () => {
    const home = tempDir();
    const logFile = join(home, 'logs', 'wa-term.log');

    const logger = createLogger(logFile);
    loggers.push(logger);
    expect(modeOf(join(home, 'logs'))).toBe(DIR_MODE);
    // `createLogger` crea el archivo él mismo: con `sync: false` pino lo abre de
    // forma diferida, así que no se puede confiar en el `mode` de `destination`.
    expect(modeOf(logFile)).toBe(FILE_MODE);

    logger.info('prueba de permisos');
  });

  it.skipIf(!posix)('MediaStore crea media/ en 0700 y los archivos en 0600', () => {
    const home = tempDir();
    const store = new MediaStore(home);

    expect(modeOf(join(home, 'media'))).toBe(DIR_MODE);

    const relative = store.relativePath('5491100000000@s.whatsapp.net', 'MSG1', 'jpg');
    store.save(relative, Buffer.from([1, 2, 3, 4]));

    expect(modeOf(store.absPath(relative))).toBe(FILE_MODE);
    // Los subdirectorios por chat también deben ser privados.
    // `sanitizeSegment` conserva `@`, así que el nombre es el JID tal cual.
    expect(modeOf(join(home, 'media', '5491100000000@s.whatsapp.net'))).toBe(DIR_MODE);
  });

  it('preparePaths es idempotente (segunda llamada no falla ni cambia el modo)', () => {
    const home = join(tempDir(), 'idem');
    const paths = resolvePaths({ WA_TERM_HOME: home });

    preparePaths(paths);
    const first = posix ? modeOf(paths.home) : 0;
    expect(() => preparePaths(paths)).not.toThrow();
    if (posix) expect(modeOf(paths.home)).toBe(first);
  });

  it('resolvePaths sigue siendo puro: no crea directorios al resolver', () => {
    const home = join(tempDir(), 'puro');
    const paths = resolvePaths({ WA_TERM_HOME: home });

    // El resolutor no debe tener efectos: eso es trabajo de preparePaths.
    expect(() => statSync(paths.home)).toThrow();
    expect(paths.authDir).toBe(join(home, 'auth'));
  });

  it.skipIf(!posix)('openDatabase crea cache.db y sus sidecar de WAL en 0600', () => {
    const home = tempDir();
    const paths = resolvePaths({ WA_TERM_HOME: home });
    preparePaths(paths);

    // Escribe algo para que WAL materialice -wal/-shm.
    const db = openDatabase(paths.dbFile);
    new MessageRepo(db).upsert({
      id: 'm1',
      chatJid: '5491133333333@s.whatsapp.net',
      senderJid: '5491133333333@s.whatsapp.net',
      fromMe: false,
      type: 'text',
      body: 'hola',
      timestamp: 1_700_000_000,
      status: 'read',
      quoted: null,
      media: null,
      deleted: false,
      editedAt: null,
    });
    db.pragma('wal_checkpoint(FULL)');
    db.close();

    // better-sqlite3 crea el archivo por su cuenta, sin modo: hay que corregirlo.
    expect(modeOf(paths.dbFile)).toBe(FILE_MODE);
    // Las sidecar también pueden contener mensajes del historial.
    for (const sidecar of [`${paths.dbFile}-wal`, `${paths.dbFile}-shm`]) {
      if (existsSync(sidecar)) expect(modeOf(sidecar)).toBe(FILE_MODE);
    }
  });

  it.skipIf(!posix)('openDatabase corrige un cache.db preexistente con permisos laxos', () => {
    const home = tempDir();
    const paths = resolvePaths({ WA_TERM_HOME: home });
    preparePaths(paths);
    writeFileSync(paths.dbFile, '');
    chmodSync(paths.dbFile, 0o644);

    const db = openDatabase(paths.dbFile);
    db.close();

    expect(modeOf(paths.dbFile)).toBe(FILE_MODE);
  });

  it.skipIf(!posix)('preparePaths aplica 0700 a un archivo de log preexistente con permisos laxos', () => {
    const home = join(tempDir(), 'log-laxo');
    const paths = resolvePaths({ WA_TERM_HOME: home });
    preparePaths(paths);

    const logFile = paths.logFile;
    writeFileSync(logFile, 'contenido previo\n', { mode: 0o644 });
    chmodSync(logFile, 0o644);
    expect(modeOf(logFile)).toBe(0o644);

    loggers.push(createLogger(logFile));

    expect(modeOf(logFile)).toBe(FILE_MODE);
  });
});
