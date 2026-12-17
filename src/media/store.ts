import { copyFileSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import type { Dirent } from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import mime from 'mime-types';
import { ensurePrivateDir, ensurePrivateFile, FILE_MODE } from '../util/perms.js';
import type { MediaInfo, MessageType } from '../whatsapp/content.js';

/** Extensiones preferidas para los tipos más habituales de WhatsApp. */
const MIME_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/3gpp': '3gp',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/opus': 'opus',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/wav': 'wav',
  'application/pdf': 'pdf',
  'application/zip': 'zip',
  'text/plain': 'txt',
};

const TYPE_FALLBACK_EXTENSIONS: Partial<Record<MessageType, string>> = {
  image: 'jpg',
  video: 'mp4',
  audio: 'mp3',
  voice: 'ogg',
  document: 'bin',
  sticker: 'webp',
};

/** Limpia un segmento para usarlo como nombre de archivo/carpeta seguro. */
export function sanitizeSegment(input: string): string {
  const cleaned = String(input ?? '')
    .replace(/[^a-zA-Z0-9._@-]/g, '_')
    .replace(/^\.+/, '_')
    .slice(0, 120);
  return cleaned || '_';
}

/** Quita acentos y caracteres raros del nombre original de un documento. */
export function sanitizeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = base
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._ ()-]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return cleaned || 'archivo';
}

/** Extensión (sin punto) para un medio según mimetype, nombre original o tipo. */
export function extensionForMedia(media: MediaInfo | null | undefined, type: MessageType): string {
  const mimetype = (media?.mimetype ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  const isGenericMime = !mimetype || mimetype === 'application/octet-stream';
  // Para documentos con mimetype genérico manda la extensión del nombre original.
  if (type === 'document' && isGenericMime && media?.fileName) {
    const ext = extname(media.fileName).replace(/^\./, '').toLowerCase();
    if (/^[a-z0-9]{1,8}$/.test(ext)) return ext;
  }
  if (mimetype && MIME_EXTENSIONS[mimetype]) return MIME_EXTENSIONS[mimetype]!;
  if (mimetype) {
    const guessed = mime.extension(mimetype);
    if (guessed && /^[a-z0-9]{1,8}$/i.test(guessed)) return normalizeExt(guessed);
  }
  if (type === 'document' && media?.fileName) {
    const ext = extname(media.fileName).replace(/^\./, '').toLowerCase();
    if (/^[a-z0-9]{1,8}$/.test(ext)) return ext;
  }
  return TYPE_FALLBACK_EXTENSIONS[type] ?? 'bin';
}

function normalizeExt(ext: string): string {
  const lowered = ext.toLowerCase();
  return lowered === 'jpeg' ? 'jpg' : lowered === 'mpeg' ? 'mp3' : lowered;
}

/** Mimetype aproximado para un archivo saliente a partir de su nombre. */
export function mimeForFile(filePath: string, fallback = 'application/octet-stream'): string {
  const looked = mime.lookup(filePath);
  return typeof looked === 'string' && looked.length > 0 ? looked : fallback;
}

/**
 * Caché local de medios en `<home>/media`. Las rutas se guardan relativas a
 * `<home>` para que la carpeta de datos se pueda mover o copiar.
 */
export class MediaStore {
  readonly mediaDir: string;
  private readonly root: string;

  /** Carpeta de medios de un `<home>`, sin crear nada ni leer el disco. */
  static dirFor(homeDir: string): string {
    return join(resolve(homeDir), 'media');
  }

  constructor(private readonly homeDir: string) {
    this.root = resolve(homeDir);
    this.mediaDir = join(this.root, 'media');
    ensurePrivateDir(this.mediaDir);
  }

  /** Ruta relativa (con '/') para un medio de un mensaje. */
  relativePath(chatJid: string, messageId: string, ext: string): string {
    const safeExt = ext.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'bin';
    return ['media', sanitizeSegment(chatJid), `${sanitizeSegment(messageId)}.${safeExt}`].join('/');
  }

  /** Convierte una ruta relativa en absoluta, impidiendo salir de `<home>`. */
  absPath(relativePath: string): string {
    const full = resolve(this.root, relativePath);
    if (full !== this.root && !full.startsWith(this.root + sep)) {
      throw new Error('Ruta de medio fuera de la carpeta de datos');
    }
    return full;
  }

  /** Guarda un buffer de forma atómica y devuelve la ruta relativa y el tamaño. */
  save(relativePath: string, buffer: Buffer): { path: string; bytes: number } {
    const full = this.absPath(relativePath);
    ensurePrivateDir(dirname(full));
    const tmp = `${full}.${process.pid}.tmp`;
    writeFileSync(tmp, buffer, { mode: FILE_MODE });
    try {
      renameSync(tmp, full);
    } catch {
      // En Windows renombrar sobre un archivo existente puede fallar puntualmente.
      copyFileSync(tmp, full);
      try {
        unlinkSync(tmp);
      } catch {
        /* el temporal se limpia en la próxima descarga */
      }
    }
    ensurePrivateFile(full);
    return { path: relativePath, bytes: buffer.length };
  }

  exists(relativePath: string | null | undefined): boolean {
    if (!relativePath) return false;
    try {
      return existsSync(this.absPath(relativePath));
    } catch {
      return false;
    }
  }

  read(relativePath: string): Buffer {
    return readFileSync(this.absPath(relativePath));
  }

  stat(relativePath: string): { bytes: number } | null {
    try {
      const st = statSync(this.absPath(relativePath));
      return st.isFile() ? { bytes: st.size } : null;
    } catch {
      return null;
    }
  }

  remove(relativePath: string): void {
    try {
      unlinkSync(this.absPath(relativePath));
    } catch {
      /* no existía o no se pudo borrar */
    }
  }

  /**
   * Suma el tamaño de todos los archivos de la caché de medios.
   *
   * Recorre el árbol a mano en vez de usar `du` para no depender de utilidades
   * del sistema. Es tolerante a fallos: un archivo que desaparece a mitad del
   * recorrido no debe tumbar el cálculo, porque esto se usa para un aviso.
   */
  totalBytes(): number {
    let total = 0;
    const walk = (dir: string): void => {
      let entries: Dirent[];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile()) {
          try {
            total += statSync(full).size;
          } catch {
            /* el archivo desapareció entre el readdir y el stat */
          }
        }
      }
    };
    walk(this.mediaDir);
    return total;
  }

  /** Elimina toda la caché de medios descargados. */
  clearAll(): void {
    rmSync(this.mediaDir, { recursive: true, force: true });
  }
}

/**
 * Expande `${VAR}`, `$VAR` y `%VAR%` contra el entorno.
 *
 * Se aplica **antes** de expandir `~`, porque lo que llega puede ser
 * `$HOME/foto.jpg` y el resultado tiene que tratarse como una ruta normal.
 *
 * Una variable que no existe deja la ruta **tal cual**, sin lanzar: el usuario
 * que escribe `$MIFOTO/x` probablemente se equivocó de nombre, y es mejor
 * fallar más tarde con un "no existe el archivo" que abortar el pegoteo del
 * texto. Los estilos no se mezclan a propósito: en Windows conviven `%VAR%` y
 * `$env:VAR`, y admitir `$` y `%` en la misma pasada permite pegar rutas de
 * cualquier origen sin pensarlo.
 */
function expandEnvVars(value: string, env: NodeJS.ProcessEnv = process.env): string {
  return value
    .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name: string) => env[name] ?? match)
    .replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (match, name: string) => env[name] ?? match)
    .replace(/%([A-Za-z_][A-Za-z0-9_]*)%/g, (match, name: string) => env[name] ?? match);
}

/**
 * Expande variables de entorno y `~`, y limpia comillas/espacios que deja el
 * "arrastrar y soltar" en terminales.
 */
export function cleanUserPath(input: string, homeDir: string, env: NodeJS.ProcessEnv = process.env): string {
  let p = String(input ?? '').trim();
  if ((p.startsWith('"') && p.endsWith('"')) || (p.startsWith("'") && p.endsWith("'"))) {
    p = p.slice(1, -1).trim();
  }
  // Algunas terminales escapan los espacios como "\ ".
  p = p.replace(/\\( )/g, '$1');
  p = expandEnvVars(p, env);
  if (p === '~') return homeDir;
  if (p.startsWith('~/') || p.startsWith('~\\')) return join(homeDir, p.slice(2));
  return p;
}
