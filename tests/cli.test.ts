import { describe, expect, it } from 'vitest';
import { APP_VERSION, helpText, parseCliArgs } from '../src/cli.js';
import { loadConfig, saveConfig, defaultConfig } from '../src/config/config.js';
import { resolvePaths } from '../src/config/paths.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('cli', () => {
  it('parsea opciones válidas', () => {
    expect(parseCliArgs([])).toMatchObject({ help: false, version: false, pair: null, reset: false, logout: false, home: null, error: null });
    expect(parseCliArgs(['--help'])).toMatchObject({ help: true });
    expect(parseCliArgs(['-v'])).toMatchObject({ version: true });
    expect(parseCliArgs(['--pair', '5491123456789'])).toMatchObject({ pair: '5491123456789', error: null });
    expect(parseCliArgs(['--pair=5491123456789'])).toMatchObject({ pair: '5491123456789' });
    expect(parseCliArgs(['--reset', '--home', 'C:\\tmp\\wa'])).toMatchObject({ reset: true, home: 'C:\\tmp\\wa' });
    expect(parseCliArgs(['--logout'])).toMatchObject({ logout: true });
    expect(parseCliArgs(['--clean-media'])).toMatchObject({ cleanMedia: true, reset: false, logout: false });
    expect(parseCliArgs([])).toMatchObject({ cleanMedia: false });
  });

  it('reporta errores de opciones', () => {
    expect(parseCliArgs(['--desconocida']).error).toContain('no reconocida');
    expect(parseCliArgs(['--pair']).error).toContain('Falta el número');
    expect(parseCliArgs(['--pair', '--reset']).error).toContain('Falta el número');
    expect(parseCliArgs(['--home']).error).toContain('Falta la ruta');
  });

  it('incluye la versión y los avisos en la ayuda', () => {
    const text = helpText();
    expect(text).toContain(APP_VERSION);
    expect(text).toContain('--pair');
    expect(text).toContain('--clean-media');
    expect(text).toContain('no oficial');
    expect(text).toContain('número secundario');
    expect(text).toContain('--profile');
    expect(APP_VERSION).toBe('0.2.0');
  });

  it('documenta el perfil y el límite de envío en la ayuda', () => {
    const text = helpText();
    expect(text).toContain('--profile <nombre>');
    expect(text).toContain('~/.wa-term/profiles');
    // El aviso importa tanto como la opción: presentar el límite como una
    // defensa frente a la detección de WhatsApp sería mentir.
    expect(text).toContain('maxPerMinute');
    expect(text).toContain('No es una protección');
    expect(text).toContain('WA_TERM_HOME');
  });
});

describe('config y paths', () => {
  it('resuelve rutas por defecto y con WA_TERM_HOME', () => {
    const def = resolvePaths({});
    expect(def.home).toMatch(/\.wa-term$/);
    expect(def.authDir).toBe(join(def.home, 'auth'));
    expect(def.dbFile).toBe(join(def.home, 'cache.db'));
    const custom = resolvePaths({ WA_TERM_HOME: '/tmp/wa-custom' });
    expect(custom.home).toBe('/tmp/wa-custom');
    expect(custom.logFile).toBe(join('/tmp/wa-custom', 'logs', 'wa-term.log'));
  });

  it('carga configuración por defecto si no existe o es inválida', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wa-term-config-'));
    try {
      const file = join(dir, 'config.json');
      expect(loadConfig(file)).toEqual(defaultConfig);
      saveConfig(file, { ...defaultConfig, bell: false, historyLimit: 500 });
      expect(loadConfig(file)).toMatchObject({ bell: false, historyLimit: 500 });
      saveConfig(file, { ...defaultConfig, historyLimit: 99999 });
      expect(loadConfig(file)).toEqual(defaultConfig);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('completa el bloque media en configuraciones antiguas sin romperlas', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wa-term-config-'));
    try {
      const file = join(dir, 'config.json');
      // Config de la v0.1.0: sin bloques `media`, `retention` ni `sending`.
      writeFileSync(file, JSON.stringify({ bell: false, notifications: true, historyLimit: 500 }), 'utf8');
      const loaded = loadConfig(file);
      expect(loaded).toEqual({
        bell: false,
        notifications: true,
        historyLimit: 500,
        media: defaultConfig.media,
        retention: defaultConfig.retention,
        sending: defaultConfig.sending,
      });
      // La retención llega desactivada: una config antigua no debe empezar a
      // borrar historial por el simple hecho de actualizar la aplicación.
      expect(loaded.retention).toEqual({ maxMessagesPerChat: 0, maxAgeDays: 0, pruneMedia: false });

      // Bloque parcial: se completan solo los huecos.
      writeFileSync(
        file,
        JSON.stringify({ bell: true, notifications: false, historyLimit: 100, media: { maxUploadMb: 25, viewOnce: { markViewed: false } } }),
        'utf8',
      );
      const partial = loadConfig(file);
      expect(partial.media).toEqual({
        autoDownloadImages: true,
        maxDownloadMb: 100,
        maxUploadMb: 25,
        terminalPreview: true,
        viewOnce: { downloadOnArrival: true, markViewed: false },
      });

      // Valor inválido: se vuelve a los valores por defecto.
      writeFileSync(file, JSON.stringify({ bell: false, media: { maxDownloadMb: -3 } }), 'utf8');
      expect(loadConfig(file)).toEqual(defaultConfig);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
