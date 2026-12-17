/**
 * Ejecuta el smoke de PTY y **omite con aviso** si node-pty no está disponible.
 *
 * El smoke abre la TUI real dentro de un pseudo-terminal, así que necesita el
 * módulo nativo. En un entorno donde no se pueda cargar (sin binario para esa
 * plataforma, instalación con `--ignore-scripts`), fallar aquí bloquearía a
 * quien solo quiere correr los tests. Se distingue "no está disponible" de "el
 * smoke falló de verdad": lo primero avisa y sale con 0; lo segundo propaga el
 * código de salida del script.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import process from 'node:process';

const require = createRequire(import.meta.url);

let nodePtyAvailable = false;
try {
  require.resolve('node-pty');
  nodePtyAvailable = true;
} catch {
  nodePtyAvailable = false;
}

if (!nodePtyAvailable) {
  console.log('[smoke] node-pty no está disponible en esta plataforma: se omite el smoke de PTY.');
  process.exit(0);
}

// Deja constancia de dónde corre: un fallo de PTY casi siempre depende de la
// plataforma y de los binarios precompilados, y sin esto el log no lo dice.
console.log(
  `[smoke] plataforma ${process.platform}-${process.arch}, node ${process.versions.node}`,
);

// `shell: false` a propósito: los argumentos son fijos y no queremos que una
// variable de entorno rara cambie el comando.
const child = spawn(process.execPath, ['scripts/pty-driver.mjs', 'demo'], {
  stdio: 'inherit',
  env: { ...process.env, FORCE_COLOR: '0' },
});

child.on('error', (err) => {
  console.error('[smoke] no se pudo lanzar el smoke:', err.message);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) {
    console.error(`[smoke] el smoke terminó por señal ${signal}`);
    process.exit(1);
  }
  if (code !== 0) {
    console.error(`[smoke] el smoke falló con código ${code}`);
    process.exit(code ?? 1);
  }
  console.log('[smoke] la TUI arrancó y se cerró correctamente.');
});
