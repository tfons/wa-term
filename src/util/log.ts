import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import pino, { type Logger } from 'pino';

/**
 * Logger técnico que escribe a archivo. La TUI es dueña de stdout/stderr,
 * así que nada de esto debe aparecer en pantalla.
 */
export function createLogger(logFile: string, debug = false): Logger {
  mkdirSync(dirname(logFile), { recursive: true });
  return pino(
    { level: debug ? 'debug' : 'info', base: undefined },
    pino.destination({ dest: logFile, sync: false, mkdir: true }),
  );
}
