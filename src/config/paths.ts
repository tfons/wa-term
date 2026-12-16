import { homedir } from 'node:os';
import { join } from 'node:path';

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
