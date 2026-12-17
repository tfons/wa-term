import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';

export const viewOnceConfigSchema = z.object({
  /** Descargar automáticamente las fotos de una sola vez al recibirlas. */
  downloadOnArrival: z.boolean(),
  /** Enviar el acuse "viewed" al remitente cuando el usuario la abre. */
  markViewed: z.boolean(),
});

export const mediaConfigSchema = z.object({
  /** Descargar automáticamente imágenes y stickers al recibirlos. */
  autoDownloadImages: z.boolean(),
  /** Tamaño máximo de descarga en MB. */
  maxDownloadMb: z.number().int().min(1).max(2048),
  /** Tamaño máximo de archivo a enviar en MB. */
  maxUploadMb: z.number().int().min(1).max(2048),
  /** Dibujar vista previa de imágenes en la terminal. */
  terminalPreview: z.boolean(),
  viewOnce: viewOnceConfigSchema,
});

export const configSchema = z.object({
  /** Emitir campana (\x07) al recibir mensajes en un chat inactivo. */
  bell: z.boolean(),
  /** Mostrar notificaciones tipo toast para mensajes nuevos. */
  notifications: z.boolean(),
  /** Número de mensajes a cargar por conversación. */
  historyLimit: z.number().int().min(20).max(2000),
  media: mediaConfigSchema,
});

export type ViewOnceConfig = z.infer<typeof viewOnceConfigSchema>;
export type MediaConfig = z.infer<typeof mediaConfigSchema>;
export type AppConfig = z.infer<typeof configSchema>;

export const defaultConfig: AppConfig = {
  bell: true,
  notifications: true,
  historyLimit: 300,
  media: {
    autoDownloadImages: true,
    maxDownloadMb: 100,
    maxUploadMb: 100,
    terminalPreview: true,
    viewOnce: {
      downloadOnArrival: true,
      markViewed: true,
    },
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Clon profundo de la configuración por defecto. */
export function cloneDefaultConfig(): AppConfig {
  return {
    ...defaultConfig,
    media: { ...defaultConfig.media, viewOnce: { ...defaultConfig.media.viewOnce } },
  };
}

/**
 * Completa los huecos de una configuración antigua (sin bloque `media`) con
 * los valores por defecto, validando el resultado con zod.
 */
export function mergeConfig(raw: unknown): AppConfig {
  if (!isRecord(raw)) return cloneDefaultConfig();
  const rawMedia = isRecord(raw.media) ? raw.media : {};
  const rawViewOnce = isRecord(rawMedia.viewOnce) ? rawMedia.viewOnce : {};
  const merged = {
    ...cloneDefaultConfig(),
    ...raw,
    media: {
      ...defaultConfig.media,
      ...rawMedia,
      viewOnce: { ...defaultConfig.media.viewOnce, ...rawViewOnce },
    },
  };
  const parsed = configSchema.safeParse(merged);
  return parsed.success ? parsed.data : cloneDefaultConfig();
}

export function loadConfig(file: string): AppConfig {
  try {
    if (!existsSync(file)) return cloneDefaultConfig();
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return mergeConfig(raw);
  } catch {
    return cloneDefaultConfig();
  }
}

export function saveConfig(file: string, config: AppConfig): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(config, null, 2), 'utf8');
  } catch {
    // La configuración es opcional: no debe impedir el uso del cliente.
  }
}
