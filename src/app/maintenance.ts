import { rmSync, statSync } from 'node:fs';
import type { AppPaths } from '../config/paths.js';
import type { RetentionConfig } from '../config/config.js';
import { MediaStore } from '../media/store.js';
import { openDatabase } from '../store/db.js';
import { MessageRepo } from '../store/messages.repo.js';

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

/** Qué hizo la poda, para poder informarlo sin mentir por redondeo. */
export interface PruneReport {
  /** Mensajes borrados de la base de datos. */
  deleted: number;
  /** Archivos de medios borrados del disco (0 si `pruneMedia` está apagado). */
  mediaDeleted: number;
  /** Tamaño de `cache.db` antes y después, para poder enseñar el efecto. */
  beforeBytes: number;
  afterBytes: number;
  /** Si el flag de VACUUM llegó a ejecutarse. */
  vacuumed: boolean;
}

/**
 * Podar el historial es una operación destructiva, así que este comando la
 * hace de una sola vez, con la aplicación cerrada, y luego compacta.
 *
 * El orden importa. Primero se borran las filas, que es lo que libera páginas
 * dentro del archivo; después los archivos de medios que se quedaron sin dueño.
 * Si un `unlink` falla no se pierde nada: el registro ya no existe y el archivo
 * suelto solo ocupa disco (por eso `pruneMedia` es opcional y su fallo no
 * aborta la poda).
 *
 * `VACUUM` va al final y con la base cerrada de por medio: es la única forma de
 * que el archivo encoja de verdad. Sin él, SQLite reutiliza las páginas libres
 * pero `cache.db` conserva su tamaño máximo histórico.
 */
export function pruneHistory(paths: AppPaths, retention: RetentionConfig): PruneReport {
  const beforeBytes = fileSize(paths.dbFile);
  const report: PruneReport = { deleted: 0, mediaDeleted: 0, beforeBytes, afterBytes: beforeBytes, vacuumed: false };

  if (retention.maxMessagesPerChat <= 0 && retention.maxAgeDays <= 0) return report;
  if (!paths.dbFile) return report;

  let mediaPaths: string[] = [];
  try {
    const db = openDatabase(paths.dbFile);
    try {
      const repo = new MessageRepo(db);
      const result = repo.pruneAll({
        maxMessages: retention.maxMessagesPerChat,
        maxAgeDays: retention.maxAgeDays,
      });
      report.deleted = result.deleted;
      mediaPaths = result.mediaPaths;
    } finally {
      db.close();
    }
  } catch {
    // Primer arranque sin caché: no hay nada que podar y no es un error.
    return report;
  }

  if (retention.pruneMedia && mediaPaths.length > 0) {
    const store = new MediaStore(paths.home);
    for (const rel of mediaPaths) {
      if (!store.exists(rel)) continue;
      store.remove(rel);
      report.mediaDeleted += 1;
    }
  }

  if (report.deleted > 0) {
    report.vacuumed = vacuum(paths.dbFile);
  }
  report.afterBytes = fileSize(paths.dbFile);
  return report;
}

function fileSize(file: string | null): number {
  if (!file) return 0;
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

/** Ejecuta `VACUUM` en su propia conexión. Devuelve false si no se pudo. */
function vacuum(file: string): boolean {
  try {
    const db = openDatabase(file);
    try {
      db.exec('VACUUM');
    } finally {
      db.close();
    }
    return true;
  } catch {
    return false;
  }
}
