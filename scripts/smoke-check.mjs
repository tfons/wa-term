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
  stdio: ['inherit', 'pipe', 'pipe'],
  env: { ...process.env, FORCE_COLOR: '0' },
});

/**
 * Reenvía la salida del hijo a la nuestra y guarda las últimas líneas.
 *
 * Se captura en vez de heredar el descriptor para poder repetir el final de la
 * salida como anotación de GitHub Actions. El log de un job que falla solo se
 * puede descargar con permisos de administrador sobre el repositorio, así que
 * en un fork o sin ese permiso la causa del fallo queda invisible; las
 * anotaciones del check-run sí se leen con un token normal. Sin esto, depurar
 * un fallo de CI se convierte en adivinar.
 */
const tail = [];
const TAIL_LINES = 25;
function mirror(chunk, sink) {
  sink.write(chunk);
  for (const line of chunk.toString().split('\n')) {
    tail.push(line);
    if (tail.length > TAIL_LINES) tail.shift();
  }
}
child.stdout.on('data', (c) => mirror(c, process.stdout));
child.stderr.on('data', (c) => mirror(c, process.stderr));

/** Publica las últimas líneas como anotaciones (una por línea, escapadas). */
function annotate(message) {
  for (const line of tail) {
    if (!line.trim()) continue;
    const escaped = line.replace(/%/g, '%25').replace(/\r/g, '').replace(/\n/g, '%0A');
    console.error(`::error title=${message}::${escaped}`);
  }
}

child.on('error', (err) => {
  console.error('[smoke] no se pudo lanzar el smoke:', err.message);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) {
    console.error(`[smoke] el smoke terminó por señal ${signal}`);
    annotate(`Smoke de PTY (señal ${signal})`);
    process.exit(1);
  }
  if (code !== 0) {
    console.error(`[smoke] el smoke falló con código ${code}`);
    annotate('Smoke de PTY');
    process.exit(code ?? 1);
  }
  console.log('[smoke] la TUI arrancó y se cerró correctamente.');
});
