import { homedir } from 'node:os';
import { join } from 'node:path';
import { ensurePrivateDir, isDirWorldAccessible } from '../util/perms.js';

export interface AppPaths {
  /** Carpeta raíz de datos del usuario (credenciales, caché, logs). */
  home: string;
  /** Credenciales de la sesión multi-dispositivo (equivale al "token"). */
  authDir: string;
  /** Caché SQLite de chats, contactos y mensajes. */
  dbFile: string;
  logFile: string;
  configFile: string;
}

/**
 * Resuelve las rutas de datos. `WA_TERM_HOME` permite aislar la sesión
 * (útil para pruebas o para llevar varias cuentas).
 */
export function resolvePaths(env: NodeJS.ProcessEnv = process.env): AppPaths {
  const custom = env.WA_TERM_HOME?.trim();
  const home = custom && custom.length > 0 ? custom : join(homedir(), '.wa-term');
  return {
    home,
    authDir: join(home, 'auth'),
    dbFile: join(home, 'cache.db'),
    logFile: join(home, 'logs', 'wa-term.log'),
    configFile: join(home, 'config.json'),
  };
}

/**
 * Crea la carpeta de datos con permisos privados (0700 en POSIX).
 *
 * Se llama al arrancar la aplicación, no desde `resolvePaths()`, para que
 * resolver rutas siga siendo una función pura y testeable sin efectos.
 */
export function preparePaths(paths: AppPaths): void {
  ensurePrivateDir(paths.home);
  ensurePrivateDir(paths.authDir);
  ensurePrivateDir(join(paths.home, 'media'));
  ensurePrivateDir(join(paths.home, 'logs'));
}

/**
 * Aviso (no error) si la carpeta de datos es legible por grupo u otros.
 * Devolver un mensaje no impide arrancar: en Windows siempre es null.
 */
export function permissionsWarning(paths: AppPaths): string | null {
  if (!isDirWorldAccessible(paths.home)) return null;
  return `La carpeta de datos (${paths.home}) es accesible por otros usuarios del equipo. Ejecuta "chmod 700 ${paths.home}" para restringirla.`;
}

