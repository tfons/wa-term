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
  /**
   * Nombre del perfil en uso, o `null` para el perfil por defecto.
   *
   * Se guarda aquí para poder decirle al usuario **cuál** de sus cuentas está
   * viendo: con dos perfiles abiertos en dos terminales, la única forma de
   * distinguirlos es que la interfaz lo diga.
   */
  profile: string | null;
}

/** Valida un nombre de perfil: sin barras, sin puntos y sin vacíos. */
export function isValidProfileName(name: string): boolean {
  // El patrón es deliberadamente estrecho. Un perfil acaba siendo un segmento de
  // ruta, así que se rechaza todo lo que pueda escapar de la carpeta de datos:
  // separadores, `..`, rutas absolutas y nombres reservados de Windows (CON,
  // PRN, AUX, NUL, COM1-9, LPT1-9) que allí no se pueden crear.
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(name)) return false;
  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
  return !reserved.test(name);
}

/**
 * Resuelve las rutas de datos.
 *
 * Prioridad: `WA_TERM_HOME` (ruta completa, para pruebas y aislamiento) y, si
 * no está, el perfil. `WA_TERM_HOME` gana sobre el perfil a propósito: quien
 * aísla una sesión con una ruta absoluta espera exactamente esa carpeta, no una
 * subcarpeta suya.
 */
export function resolvePaths(env: NodeJS.ProcessEnv = process.env, profile: string | null = null): AppPaths {
  const custom = env.WA_TERM_HOME?.trim();
  const validProfile = profile && isValidProfileName(profile) ? profile : null;
  const home =
    custom && custom.length > 0
      ? custom
      : validProfile
        ? join(homedir(), '.wa-term', 'profiles', validProfile)
        : join(homedir(), '.wa-term');
  return {
    home,
    authDir: join(home, 'auth'),
    dbFile: join(home, 'cache.db'),
    logFile: join(home, 'logs', 'wa-term.log'),
    configFile: join(home, 'config.json'),
    profile: validProfile,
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

