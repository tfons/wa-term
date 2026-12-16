import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';

export const configSchema = z.object({
  /** Emitir campana (\x07) al recibir mensajes en un chat inactivo. */
  bell: z.boolean(),
  /** Mostrar notificaciones tipo toast para mensajes nuevos. */
  notifications: z.boolean(),
  /** Número de mensajes a cargar por conversación. */
  historyLimit: z.number().int().min(20).max(2000),
});

export type AppConfig = z.infer<typeof configSchema>;

export const defaultConfig: AppConfig = {
  bell: true,
  notifications: true,
  historyLimit: 300,
};

export function loadConfig(file: string): AppConfig {
  try {
    if (!existsSync(file)) return { ...defaultConfig };
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    const parsed = configSchema.safeParse(raw);
    return parsed.success ? parsed.data : { ...defaultConfig };
  } catch {
    return { ...defaultConfig };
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
