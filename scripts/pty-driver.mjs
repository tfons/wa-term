/**
 * Conduce la TUI dentro de un pseudo-terminal real (ConPTY en Windows) y
 * reconstruye la pantalla con un emulador de terminal headless.
 *   node scripts/pty-driver.mjs demo   → recorre la interfaz con datos simulados
 *   node scripts/pty-driver.mjs qr     → arranca la app real hasta la pantalla de QR
 */
import pty from 'node-pty';
import xtermHeadless from '@xterm/headless';
const { Terminal } = xtermHeadless;
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';

const COLS = 108;
const ROWS = 34;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07|\x1b[()][A-Z0-9]|\x1b[=>]/g;
const strip = (s) => s.replace(ANSI, '').replace(/\r/g, '');

/**
 * Mata el proceso del pseudo-terminal y su descendencia.
 *
 * En Windows, `taskkill /T` recorre el árbol, que es necesario porque ConPTY
 * interpone procesos intermedios. En POSIX se manda la señal al **grupo** de
 * procesos (`-pid`) y no al proceso suelto: `node-pty` deja a los hijos en el
 * mismo grupo, y matar solo al padre convertiría a la descendencia en huérfanos
 * que mantienen ocupado el PTY y hacen que el script parezca colgado.
 *
 * Se manda SIGTERM primero y SIGKILL después por si algún hijo ignora la
 * primera: la diferencia es entre esperar y no esperar, pero no entre limpiar y
 * dejar basura.
 */
function killTree(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
      return;
    }
    try {
      process.kill(-pid, 'SIGTERM');
    } catch {
      // El grupo ya no existe o nunca se creó como tal: se intenta el proceso.
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        /* ya había terminado */
      }
    }
    setTimeout(() => {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        /* ya había terminado */
      }
    }, 500).unref?.();
  } catch {
    /* ignorar: la limpieza nunca debe tumbar el script */
  }
}

/**
 * Se asegura de que el `spawn-helper` de node-pty sea ejecutable.
 *
 * Solo macOS lo necesita. En `src/unix/pty.cc` de node-pty el camino de macOS
 * está dentro de `#if defined(__APPLE__)` y **ejecuta el helper directamente**:
 *
 *     argv[0] = strdup(helper_path.c_str());
 *     pty_posix_spawn(argv, ...);   // posix_spawn(pid, argv[0], ...)
 *
 * Linux usa `forkpty` y Windows usa ConPTY, así que ninguno toca ese archivo. El
 * tarball publicado lo trae en 0644 (`prebuilds/darwin-arm64/spawn-helper`) y el
 * `post-install.js` de node-pty solo corrige el de `build/Release`, no el de
 * `prebuilds/` — que es justo el que macOS carga. Sin el bit de ejecución,
 * `posix_spawn` falla y el smoke muere en el acto.
 *
 * En Linux y Windows no hay nada que hacer: la ruta no existe y no se usa.
 */
function ensureSpawnHelperExecutable() {
  if (process.platform !== 'darwin') return;
  const helper = join(
    process.cwd(),
    'node_modules',
    'node-pty',
    'prebuilds',
    `darwin-${process.arch}`,
    'spawn-helper',
  );
  if (!existsSync(helper)) return;
  // Sin `try/catch` a propósito: este `chmod` es la diferencia entre arrancar y
  // morir con `posix_spawnp failed`, y un fallo silencioso aquí ya nos costó una
  // ronda de CI entera. Un error de permisos debe verse, no tragarse; lo que
  // toleramos es que el helper no exista (otra plataforma, otro layout).
  chmodSync(helper, 0o755);
}

function createSession(args, env) {
  const startedAt = Date.now();
  ensureSpawnHelperExecutable();
  // El hijo corre dentro de un pseudo-terminal de verdad, así que ES
  // interactivo — pero heredaría el `CI=1` de GitHub Actions, y con esa
  // variable Ink decide que no lo es: no entra al buffer alternativo y, en modo
  // no interactivo, retiene la salida hasta que el árbol se desmonta. Como una
  // TUI nunca se desmonta sola, el smoke se quedaba con cero bytes y el proceso
  // vivo, que es exactamente el síntoma que veíamos en Windows y en macOS.
  const childEnv = { ...process.env, FORCE_COLOR: '1', TERM: 'xterm-256color', ...env };
  delete childEnv.CI;
  delete childEnv.CONTINUOUS_INTEGRATION;
  const term = pty.spawn(process.execPath, args, {
    name: 'xterm-256color',
    cols: COLS,
    rows: ROWS,
    cwd: process.cwd(),
    env: childEnv,
  });
  const screen = new Terminal({ cols: COLS, rows: ROWS, allowProposedApi: true, scrollback: 0 });
  let exited = false;
  let exitCode = null;
  term.onExit((e) => {
    exited = true;
    exitCode = e.exitCode;
  });
  let rawAll = '';
  // Guardamos cuándo llegó cada trozo: con el total acumulado no se distingue
  // "se colgó tras el preámbulo" de "está escribiendo a cuentagotas", y son
  // problemas distintos.
  const chunks = [];
  term.onData((d) => {
    rawAll += d;
    chunks.push({ at: Date.now(), len: d.length });
    screen.write(d);
  });
  const chunkLog = () => {
    if (!chunks.length) return '(no llegó ningún trozo)';
    return chunks.map((c) => `${c.len}B@+${c.at - startedAt}ms`).join(' ');
  };
  const screenText = () => {
    const active = screen.buffer.active;
    const lines = [];
    for (let i = 0; i < ROWS; i++) {
      const line = active.getLine(i);
      lines.push(line ? line.translateToString(true) : '');
    }
    return lines.join('\n').replace(/\s+$/, '');
  };
  const waitFor = async (re, timeoutMs = 15000) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (re.test(screenText())) return true;
      // Si el hijo muere no tiene sentido seguir esperando: el fallo real es
      // "no arrancó", no "tardó demasiado", y distinguirlos cambia el arreglo.
      if (exited) return false;
      await sleep(80);
    }
    return false;
  };
  return { term, screen, screenText, waitFor, chunkLog, isExited: () => exited, exitCode: () => exitCode, raw: () => rawAll, kill: () => killTree(term.pid) };
}

/**
 * Vuelca lo que se sabe del hijo cuando no dibujó lo esperado.
 *
 * "La pantalla está vacía" es ambiguo y ya nos costó dos ciclos de CI. Este
 * volcado existe para no volver a adivinar, así que se limita a los hechos
 * medidos —bytes, trozos, secuencias reconocidas— y NO emite un diagnóstico
 * de causa: las dos veces que este código se atrevió a culpar a alguien
 * ("el pty no drena", "ya está dibujando") el log de Windows lo desmintió.
 */
function dumpFailure(s, label) {
  const seen = s.raw();
  const csi = seen.search(/\u001b\[/);
  console.log(`No apareció ${label}.`);
  console.log(`  hijo vivo tras la espera: ${!s.isExited()}`);
  console.log(`  código de salida: ${s.isExited() ? s.exitCode() : '(aún no ha salido)'}`);
  console.log(`  bytes recibidos del pseudo-terminal: ${seen.length}`);
  console.log(`  byte del primer ESC[: ${csi === -1 ? '(no llegó ninguno)' : csi}`);
  console.log(`  trozos recibidos (tamaño@instante): ${s.chunkLog()}`);
  console.log(`  entró al buffer alternativo (ESC[?1049h): ${seen.includes('\u001b[?1049h')}`);
  console.log(`  ocultó el cursor (ESC[?25l): ${seen.includes('\u001b[?25l')}`);
  console.log(`  sincronización de frame (ESC[?2026h): ${seen.includes('\u001b[?2026h')}`);
  console.log(`  hubo preámbulo de avisos de Node: ${/^\(node:\d+\) Warning/.test(seen)}`);
  console.log('--- primeros 300 bytes (para identificar la secuencia) ---');
  console.log(seen ? JSON.stringify(seen.slice(0, 300)) : '(vacío)');
  console.log('--- pantalla ---');
  console.log(s.screenText() || '(vacía)');
  console.log('--- raw ---');
  console.log(seen ? strip(seen).slice(-4000) : '(vacío)');
  // Lo único que se afirma es qué fase del arranque se alcanzó, leyendo las
  // secuencias que Ink emite en orden. Sin atribuir la causa.
  if (!s.isExited()) {
    if (seen.length === 0) {
      console.log('Fase alcanzada: ninguna, el hijo no escribió nada en toda la espera.');
    } else if (csi === -1) {
      console.log('Fase alcanzada: el hijo escribió, pero antes de cualquier secuencia de terminal.');
    } else if (!seen.includes('\u001b[?1049h')) {
      console.log('Fase alcanzada: empezó a emitir secuencias, pero no llegó a entrar al buffer alternativo.');
    } else if (!seen.includes('\u001b[?2026h')) {
      console.log(
        'Fase alcanzada: entró al buffer alternativo (ESC[?1049h) y ocultó el cursor, ' +
          'pero no llegó la sincronización de frame (ESC[?2026h) que Ink emite con el primer render.',
      );
    } else {
      console.log('Fase alcanzada: llegó la sincronización de frame; hubo al menos un render.');
    }
  }
}

async function runDemo() {
  const s = createSession(['node_modules/tsx/dist/cli.mjs', 'scripts/tui-demo.tsx'], {});
  const snap = async (label, waitMs = 500) => {
    await sleep(waitMs);
    console.log(`\n===== ${label} =====`);
    console.log(s.screenText());
  };
  const key = async (data, waitMs = 180) => {
    s.term.write(data);
    await sleep(waitMs);
  };
  const type = async (text) => {
    for (const ch of text) {
      s.term.write(ch);
      await sleep(25);
    }
  };
  const finish = async (label) => {
    await sleep(400);
    console.log(`\n[fin] ${label}: exited=${s.isExited()} code=${s.exitCode()}`);
    if (!s.isExited()) {
      s.kill();
      process.exitCode = 1;
    }
    process.exit(s.isExited() ? 0 : 1);
  };

  if (!(await s.waitFor(/Chats \(3\)/, 25000))) {
    dumpFailure(s, 'la lista de chats');
    s.kill();
    process.exit(1);
  }
  await snap('inicio (lista de chats)');

  await key('\r');
  await snap('abrir grupo Familia');

  // Alt+V sobre la foto de una sola vez (es el último mensaje, seleccionado por defecto).
  await key('\x1bv', 900);
  await snap('Alt+V: vista previa de la foto de una sola vez', 1300);
  await key('\x1b');
  await snap('Esc: cerrar la vista previa');
  await key('\x1bv', 900);
  await snap('Alt+V otra vez: se reabre desde la caché', 900);
  await key('\x1b');
  await sleep(250);

  await type('Hola a todos');
  await snap('escribiendo en el composer');

  await key('\r');
  await snap('mensaje enviado');

  // Mensaje de varias líneas con Alt+Enter.
  await type('Primera linea');
  await key('\x1b\r');
  await type('Segunda linea');
  await snap('Alt+Enter: mensaje multilínea en el composer');
  await key('\r');
  await snap('mensaje multilínea enviado');

  // Alt+A: adjuntar una foto con comentario (y probar el toggle "una sola vez").
  await key('\x1ba');
  await snap('Alt+A: overlay para adjuntar archivo');
  await type(join(tmpdir(), 'wa-term-demo-attach.jpg'));
  await key('\t');
  await type('Receta de la abuela');
  await key('\x1bs'); // Alt+S: marcar "una sola vez"
  await snap('formulario de adjuntar completo (una sola vez marcado)');
  await key('\x1bs'); // Alt+S otra vez: desmarcar para enviar normal
  await key('\r', 1500);
  await snap('foto adjuntada y enviada', 900);

  // Alt+R: responder citando el mensaje seleccionado (el último).
  await key('\x1br');
  await snap('Alt+R: respondiendo al mensaje seleccionado');

  await type('Confirmado');
  await key('\r');
  await snap('respuesta enviada');

  // Alt+E: selector de reacción; mover a la derecha y confirmar.
  await key('\x1be');
  await snap('Alt+E: selector de reacción');
  await key('\x1b[C');
  await key('\x1b[C');
  await key('\r');
  await snap('reacción aplicada');

  // Alt+X: editar (solo funciona en mensajes propios de texto).
  await key('\x1bx');
  await snap('Alt+X sobre el mensaje propio recién enviado');
  await key('\x1b');

  // Alt+D: eliminar el mensaje seleccionado (propio → revocar para todos).
  await key('\x1bd');
  await snap('Alt+D: confirmación de borrado');
  await key('y');
  await snap('mensaje eliminado');

  // Tab a la lista y ayuda.
  await key('\t');
  await key('?');
  await snap('ayuda');
  await key('x');
  await snap('cerrar ayuda');

  // Navegar a chats archivados y abrir uno.
  await key('A');
  await snap('ver archivados');
  await key('\r');
  await snap('abrir chat archivado (Carlos)');

  // Volver a la lista y abrir un chat con nota de voz.
  await key('\x1b');
  await sleep(300);
  await key('\x1b');
  await snap('volver a la lista');

  // Ctrl+C para salir.
  await key('\x03', 1500);
  await finish('Ctrl+C');
}

async function runQr() {
  const home = mkdtempSync(join(tmpdir(), 'wa-term-pty-'));
  const s = createSession(['dist/index.js', '--home', home], { WA_TERM_HOME: home });
  const snap = async (label, waitMs = 500) => {
    await sleep(waitMs);
    console.log(`\n===== ${label} =====`);
    console.log(s.screenText());
  };

  const ok = await s.waitFor(/No puedes escanear|Vincula tu WhatsApp/, 30000);
  if (!ok) {
    dumpFailure(s, 'la pantalla de QR');
    s.kill();
    rmSync(home, { recursive: true, force: true });
    process.exit(1);
  }
  await snap('pantalla de vinculación con QR real', 500);

  s.term.write('p');
  await sleep(350);
  for (const ch of '5491100000000') {
    s.term.write(ch);
    await sleep(20);
  }
  await snap('prompt de teléfono para vincular');

  // Esc cancela y después salimos con q.
  s.term.write('\x1b');
  await sleep(300);
  s.term.write('q');
  await sleep(2500);
  console.log(`\n[fin] salida con q: exited=${s.isExited()} code=${s.exitCode()}`);
  if (!s.isExited()) {
    s.kill();
    process.exitCode = 1;
  }
  rmSync(home, { recursive: true, force: true });
  process.exit(s.isExited() ? 0 : 1);
}

const scenario = process.argv[2] ?? 'demo';
if (scenario === 'demo') await runDemo();
else if (scenario === 'qr') await runQr();
else {
  console.error('Escenario desconocido:', scenario);
  process.exitCode = 1;
}
