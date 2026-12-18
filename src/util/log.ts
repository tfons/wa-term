import { closeSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import pino, { type Logger } from 'pino';
import { ensurePrivateDir, ensurePrivateFile, FILE_MODE } from './perms.js';

/**
 * Logger técnico que escribe a archivo. La TUI es dueña de stdout/stderr,
 * así que nada de esto debe aparecer en pantalla.
 *
 * El archivo de log puede contener JIDs, nombres y rutas, así que se crea con
 * permisos privados (0600) en una carpeta 0700.
 *
 * Tres detalles de pino obligan al baile de aquí abajo:
 *  1. Con `sync: false` abre el archivo de forma diferida, así que el `mode` de
 *     `destination` no garantiza nada en el momento de crear el logger.
 *  2. `openSync(path, 'a', mode)` solo aplica `mode` al **crear**: si el archivo
 *     ya existía con 0644 (instalación previa), lo deja como estaba.
 *  3. `mkdir: true` reintenta crear la carpeta de forma asíncrona y sin
 *     coordinarse con `flush()`, lo que produce ENOENT si la carpeta desaparece
 *     (p. ej. al limpiar un directorio temporal en pruebas). Como aquí la carpeta
 *     ya se crea de forma síncrona y privada, no hace falta delegarla a pino.
 */
export function createLogger(logFile: string, debug = false): Logger {
  ensurePrivateDir(dirname(logFile));
  try {
    closeSync(openSync(logFile, 'a', FILE_MODE));
    ensurePrivateFile(logFile);
  } catch {
    // Si no se puede crear aquí, pino lo intentará igualmente al escribir.
  }
  // `sync: true` a propósito: con `sync: false` pino abre el archivo de forma
  // diferida y mantiene una operación asíncrona pendiente. Si el test borra el
  // directorio temporal en `afterEach` antes de que pino termine, el siguiente
  // intento de abrir el archivo falla con ENOENT y vitest lo informa como
  // "Unhandled Exception", fallando toda la suite. Con `sync: true` no hay
  // operaciones pendientes tras `flush()`, así que limpiar el directorio es
  // seguro.
  return pino(
    { level: debug ? 'debug' : 'info', base: undefined },
    pino.destination({ dest: logFile, sync: true, mode: FILE_MODE }),
  );
}
