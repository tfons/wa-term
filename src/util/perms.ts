import { chmodSync, existsSync, mkdirSync, statSync } from 'node:fs';

/**
 * Permisos del directorio de datos.
 *
 * `~/.wa-term` guarda tres cosas sensibles a la vez: las credenciales de la
 * sesión multi-dispositivo (`auth/`, equivalentes al control de la cuenta), el
 * historial completo (`cache.db`) y los archivos descargados (`media/`). En
 * POSIX el directorio debe ser privado del usuario (0700) y los archivos que
 * contienen datos, también (0600).
 *
 * En Windows los bits POSIX son en gran medida cosméticos: la protección real
 * la dan los permisos NTFS del perfil. Estas funciones no fallan por ello.
 */
export const DIR_MODE = 0o700;
export const FILE_MODE = 0o600;

/** true si la plataforma aplica de verdad los bits POSIX. */
export function posixModesApply(): boolean {
  return process.platform !== 'win32';
}

/**
 * Crea un directorio con permisos privados.
 *
 * `mkdirSync` **ignora el `mode` si el directorio ya existe**, así que hay que
 * reaplicarlo con `chmodSync` para arreglar instalaciones previas. Nunca lanza:
 * un fallo de permisos no debe impedir arrancar la aplicación.
 */
export function ensurePrivateDir(dir: string): void {
  try {
    mkdirSync(dir, { recursive: true, mode: DIR_MODE });
    if (posixModesApply()) chmodSync(dir, DIR_MODE);
  } catch {
    // Sin permisos para ajustar el modo: se sigue adelante en silencio.
  }
}

/** Aplica permisos privados a un archivo si existe (tampoco lanza). */
export function ensurePrivateFile(file: string): void {
  if (!posixModesApply()) return;
  try {
    if (existsSync(file)) chmodSync(file, FILE_MODE);
  } catch {
    /* mejor un archivo con permisos laxos que un fallo al arrancar */
  }
}

/**
 * Comprueba si un directorio es accesible por grupo u otros.
 * Devuelve false cuando no se puede determinar (Windows, stat fallido).
 */
export function isDirWorldAccessible(dir: string): boolean {
  if (!posixModesApply()) return false;
  try {
    const mode = statSync(dir).mode;
    return (mode & 0o077) !== 0;
  } catch {
    return false;
  }
}
