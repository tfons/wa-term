#!/usr/bin/env node
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { render } from 'ink';
import { createControllerFromEnv, type AppController } from './app/controller.js';
import { APP_VERSION, helpText, parseCliArgs } from './cli.js';
import { App } from './tui/App.js';
import { resolvePaths } from './config/paths.js';
import { MediaStore } from './media/store.js';
import { openDatabase } from './store/db.js';

function waitForOpen(controller: AppController, timeoutMs: number): Promise<boolean> {
  if (controller.getSnapshot().phase === 'open') return Promise.resolve(true);
  return new Promise((resolve) => {
    let unsubscribe: (() => void) | undefined;
    const timer = setTimeout(() => {
      unsubscribe?.();
      resolve(false);
    }, timeoutMs);
    const check = () => {
      const snap = controller.getSnapshot();
      if (snap.phase === 'open' || snap.phase === 'logged_out') {
        clearTimeout(timer);
        unsubscribe?.();
        resolve(snap.phase === 'open');
      }
    };
    unsubscribe = controller.subscribe(check);
  });
}

async function runLogout(controller: AppController, authDir: string): Promise<void> {
  await controller.start();
  const opened = await waitForOpen(controller, 15_000);
  if (opened) {
    await controller.logout();
    console.log('Sesión cerrada en WhatsApp y credenciales locales eliminadas.');
    return;
  }
  // Si no se pudo abrir la sesión (por ejemplo, ya estaba invalidada), al menos
  // se borran las credenciales locales.
  await controller.shutdown();
  rmSync(authDir, { recursive: true, force: true });
  console.log('No se pudo abrir la sesión; se eliminaron las credenciales locales.');
}

async function main(): Promise<void> {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.home) process.env.WA_TERM_HOME = opts.home;

  if (opts.error) {
    console.error(`${opts.error}\n\n${helpText()}`);
    process.exitCode = 1;
    return;
  }
  if (opts.help) {
    console.log(helpText());
    return;
  }
  if (opts.version) {
    console.log(`wa-term ${APP_VERSION}`);
    return;
  }

  const paths = resolvePaths(process.env);

  const exclusiveFlags = [opts.reset, opts.logout, opts.cleanMedia].filter(Boolean).length;
  if (exclusiveFlags > 1) {
    console.error('Usa solo una de estas opciones a la vez: --reset, --logout, --clean-media.');
    process.exitCode = 1;
    return;
  }

  if (opts.reset) {
    rmSync(paths.authDir, { recursive: true, force: true });
    console.log(`Credenciales locales eliminadas: ${paths.authDir}`);
    console.log('La caché de chats y medios se conserva. El próximo arranque pedirá vincular de nuevo.');
    return;
  }

  if (opts.cleanMedia) {
    new MediaStore(paths.home).clearAll();
    if (paths.dbFile) {
      try {
        const db = openDatabase(paths.dbFile);
        db.prepare("UPDATE messages SET media_state = 'none', media_path = NULL, media_bytes = NULL, downloaded_at = NULL").run();
        db.close();
      } catch {
        // La caché de mensajes puede no existir todavía; los archivos ya se borraron.
      }
    }
    console.log(`Caché de medios eliminada: ${join(paths.home, 'media')}`);
    console.log('Los chats y la sesión se conservan; los medios se volverán a descargar al abrirlos.');
    return;
  }

  const { controller, logger } = createControllerFromEnv(process.env);

  if (opts.logout) {
    try {
      await runLogout(controller, paths.authDir);
    } finally {
      await controller.shutdown();
    }
    return;
  }

  if (!process.stdout.isTTY || !process.stdin.isTTY) {
    console.error('wa-term necesita una terminal interactiva (TTY) para dibujar la interfaz.');
    await controller.shutdown();
    process.exitCode = 1;
    return;
  }

  process.on('unhandledRejection', (reason) => {
    logger.error({ err: reason }, 'Promesa rechazada sin manejar');
  });
  process.on('uncaughtException', (err) => {
    logger.error({ err }, 'Excepción no capturada');
  });

  try {
    await controller.start(opts.pair ?? undefined);
    // Ink gestiona la pantalla alternativa, el cursor y la restauración de la terminal.
    const instance = render(<App controller={controller} />, {
      exitOnCtrlC: true,
      patchConsole: false,
      alternateScreen: true,
    });
    await instance.waitUntilExit();
  } catch (err) {
    logger.error({ err }, 'Error fatal en la interfaz');
    console.error('wa-term no pudo iniciar la interfaz. Revisa el log:', paths.logFile);
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  } finally {
    await controller.shutdown();
    // Por si la terminal quedó con el cursor oculto tras un error.
    try {
      process.stdout.write('\x1b[?25h');
    } catch {
      /* la terminal ya se cerró */
    }
  }
}

void main();
