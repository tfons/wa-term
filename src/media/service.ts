import { downloadMediaMessage, proto, type WASocket, type WAMessage } from '@whiskeysockets/baileys';
import type { Logger } from 'pino';
import type { MediaInfo, MessageType } from '../whatsapp/content.js';
import { extensionForMedia, type MediaStore } from './store.js';

export type MediaErrorCode = 'missing' | 'too_large' | 'error';

/** Error clasificado de la caché de medios. */
export class MediaDownloadError extends Error {
  constructor(
    readonly code: MediaErrorCode,
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'MediaDownloadError';
  }
}

export interface DownloadedMedia {
  /** Ruta relativa a `<home>` (media/...). */
  path: string;
  bytes: number;
  buffer: Buffer;
}

/** Descarga los bytes de un WAMessage con medios. Inyectable para pruebas. */
export type MediaBytesDownloader = (message: WAMessage, sock: WASocket | null) => Promise<Buffer>;

export interface MediaServiceOptions {
  logger: Logger;
  maxDownloadMb: number;
  /** Límite de descargas simultáneas. */
  maxConcurrent?: number;
  /** Descargador alternativo (tests). */
  downloader?: MediaBytesDownloader;
}

function statusOf(err: unknown): number | undefined {
  if (typeof err !== 'object' || err === null) return undefined;
  const e = err as { output?: { statusCode?: number }; status?: number; statusCode?: number };
  return e.output?.statusCode ?? e.status ?? e.statusCode;
}

function messageOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

/**
 * Descarga medios de WhatsApp, los guarda en la caché local y deduplica
 * descargas concurrentes del mismo mensaje.
 */
export class MediaService {
  private readonly inflight = new Map<string, Promise<DownloadedMedia>>();
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  private readonly maxConcurrent: number;
  private readonly downloader: MediaBytesDownloader;

  constructor(
    readonly store: MediaStore,
    private readonly opts: MediaServiceOptions,
  ) {
    this.maxConcurrent = Math.max(1, opts.maxConcurrent ?? 2);
    this.downloader = opts.downloader ?? ((message, sock) => this.defaultDownload(message, sock));
  }

  private async defaultDownload(message: WAMessage, sock: WASocket | null): Promise<Buffer> {
    const ctx = sock
      ? { logger: this.opts.logger, reuploadRequest: sock.updateMediaMessage.bind(sock) }
      : { logger: this.opts.logger };
    const result = await downloadMediaMessage(message, 'buffer', {}, ctx as Parameters<typeof downloadMediaMessage>[3]);
    return Buffer.isBuffer(result) ? result : Buffer.from(result as Uint8Array);
  }

  /** Reconstruye el WAMessage original a partir del JSON guardado en SQLite. */
  static reviveRawMessage(rawJson: string): WAMessage {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    return proto.WebMessageInfo.fromObject(parsed) as unknown as WAMessage;
  }

  /**
   * Descarga y guarda el medio de un mensaje. Si ya hay una descarga en curso
   * para ese mensaje, devuelve la misma promesa.
   */
  download(params: {
    chatJid: string;
    messageId: string;
    rawJson: string;
    media: MediaInfo | null;
    type: MessageType;
    sock: WASocket | null;
  }): Promise<DownloadedMedia> {
    const key = `${params.chatJid}|${params.messageId}`;
    const running = this.inflight.get(key);
    if (running) return running;
    const task = this.runLimited(() => this.doDownload(params)).finally(() => {
      this.inflight.delete(key);
    });
    this.inflight.set(key, task);
    return task;
  }

  /** Guarda un buffer ya obtenido (por ejemplo, un archivo propio enviado). */
  saveBuffer(params: {
    chatJid: string;
    messageId: string;
    buffer: Buffer;
    media: MediaInfo | null;
    type: MessageType;
  }): DownloadedMedia {
    const ext = extensionForMedia(params.media, params.type);
    const relative = this.store.relativePath(params.chatJid, params.messageId, ext);
    const saved = this.store.save(relative, params.buffer);
    return { path: saved.path, bytes: saved.bytes, buffer: params.buffer };
  }

  private async doDownload(params: {
    chatJid: string;
    messageId: string;
    rawJson: string;
    media: MediaInfo | null;
    type: MessageType;
    sock: WASocket | null;
  }): Promise<DownloadedMedia> {
    let waMessage: WAMessage;
    try {
      waMessage = MediaService.reviveRawMessage(params.rawJson);
    } catch (err) {
      throw new MediaDownloadError('missing', 'No se pudo reconstruir el mensaje original para descargar el medio.', err);
    }

    // Si el mensaje se guardó sin el flag de view-once pero el medio lo trae,
    // la descarga no cambia nada: el llamador decide según su propio registro.
    let buffer: Buffer;
    try {
      buffer = await this.downloader(waMessage, params.sock);
    } catch (err) {
      const status = statusOf(err);
      this.opts.logger.warn({ err, status, messageId: params.messageId, chatJid: params.chatJid }, 'Fallo descargando medio');
      if (status === 404 || status === 410) {
        throw new MediaDownloadError('missing', 'El medio ya no está disponible en WhatsApp.', err);
      }
      throw new MediaDownloadError('error', `No se pudo descargar el medio: ${messageOf(err)}`, err);
    }
    if (!buffer || buffer.length === 0) {
      throw new MediaDownloadError('missing', 'WhatsApp devolvió un archivo vacío o no disponible.');
    }
    const maxBytes = this.opts.maxDownloadMb * 1024 * 1024;
    if (buffer.length > maxBytes) {
      throw new MediaDownloadError('too_large', `El archivo supera el límite de descarga (${this.opts.maxDownloadMb} MB).`);
    }

    const ext = extensionForMedia(params.media, params.type);
    const relative = this.store.relativePath(params.chatJid, params.messageId, ext);
    const saved = this.store.save(relative, buffer);
    return { path: saved.path, bytes: saved.bytes, buffer };
  }

  private async runLimited<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) {
      await new Promise<void>((resolve) => {
        this.waiting.push(resolve);
      });
    }
    this.active++;
    try {
      return await task();
    } finally {
      this.active--;
      const next = this.waiting.shift();
      if (next) next();
    }
  }
}
