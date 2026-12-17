import { rmSync } from 'node:fs';
import type { AppPaths } from '../config/paths.js';
import { MediaStore } from '../media/store.js';
import { openDatabase } from '../store/db.js';

/**
 * Borra la caché de medios descargados y deja la base de datos coherente con
 * ese borrado.
 *
 * Borrar solo `media/` dejaría cada mensaje apuntando a un `media_path` que ya
 * no existe: la interfaz mostraría "archivo no disponible" en vez de ofrecer
 * volver a descargarlo. Por eso se limpian también las columnas de medios y el
 * estado de "una sola vez", que es lo que permite reintentar la descarga.
 *
 * Es tolerante a fallos: si la base de datos todavía no existe (primer arranque),
 * los archivos ya se han borrado y no hay nada más que hacer.
 */
export function cleanMediaCache(paths: AppPaths): { mediaDir: string; dbCleared: boolean } {
  new MediaStore(paths.home).clearAll();

  let dbCleared = false;
  if (paths.dbFile) {
    try {
      const db = openDatabase(paths.dbFile);
      try {
        db.prepare(
          "UPDATE messages SET media_state = 'none', media_path = NULL, media_bytes = NULL, downloaded_at = NULL, view_once_viewed = 0",
        ).run();
        dbCleared = true;
      } finally {
        db.close();
      }
    } catch {
      // La caché de mensajes puede no existir todavía; los archivos ya se borraron.
    }
  }

  return { mediaDir: MediaStore.dirFor(paths.home), dbCleared };
}

/** Borra las credenciales locales, conservando chats y medios. */
export function resetCredentials(paths: AppPaths): string {
  rmSync(paths.authDir, { recursive: true, force: true });
  return paths.authDir;
}
