# AGENTS.md — wa-term

Cliente de WhatsApp para la terminal (no oficial), en TypeScript sobre Baileys
con una TUI de Ink + React. Este fichero son las instrucciones de trabajo para
agentes; la documentación del producto está en `README.md` y las convenciones
para personas en `CONTRIBUTING.md`.

## Comandos

```bash
npm run check       # typecheck + tests + smoke de PTY. Es LA verificación; úsala antes de dar algo por hecho
npm run typecheck   # tsc -p tsconfig.json --noEmit
npm run test        # vitest run (14 ficheros, 175 tests, ~1.5 s)
npm run test:watch
npm run build       # tsc -> dist/
npm run smoke:pty   # abre la TUI real dentro de un pseudo-terminal
npm run smoke:qr    # arranca la app real hasta la pantalla de QR
npm run dev         # tsx src/index.tsx
```

`npm run check` es la puerta: si no pasa, el cambio no está listo. Los tests
corren en segundos, así que no hay excusa para no ejecutarlos.

## Trampas conocidas (esto es lo que más tiempo cuesta)

### `CI=1` desactiva el dibujado de Ink

Ink consulta la variable `CI` (vía `is-in-ci`) y, con ella puesta, decide que la
terminal **no es interactiva**: no entra al buffer alternativo y retiene la
salida. Como una TUI nunca se desmonta sola, el proceso queda **vivo y mudo** —
cero bytes, sin crash, esperando indefinidamente.

GitHub Actions define `CI=1`. Cualquier código que lance la TUI bajo un
pseudo-terminal **debe quitar `CI` del entorno del hijo**, porque un pty es
interactivo por definición. En `scripts/pty-driver.mjs` eso se hace así:

```js
const childEnv = { ...process.env, FORCE_COLOR: '1', TERM: 'xterm-256color' };
delete childEnv.CI;
delete childEnv.CONTINUOUS_INTEGRATION;
```

Síntoma si se olvida: el smoke se queda colgado y el log del paso `Verificar`
muestra cero bytes del pseudo-terminal. No es un fallo de render ni de ConPTY.

### El fallo del smoke depende de la plataforma, no del código

`npm run smoke:pty` es la única prueba que detecta el fallo más probable del
proyecto (que WhatsApp cambie algo y la pantalla de vinculación deje de
aparecer) sin necesitar una cuenta real. Cuando falla en una plataforma y no en
otra, el volcado de `scripts/pty-driver.mjs` informa **hasta qué fase del
arranque llegó el hijo** en vez de opinar sobre la causa. Lee esas líneas antes
de teorizar: incluyen el tamaño y el instante de cada trozo recibido.

### `tests/perms.test.ts` se salta en Windows

Los bits POSIX son cosméticos en Windows (`posixModesApply()` en
`src/util/perms.ts`). Los 8 tests afectados usan `it.skipIf`; que la cifra de
tests saltados suba en Windows es lo esperado, no una regresión.

### Dependencias nativas

`node-pty`, `sharp` y `better-sqlite3` traen binarios por plataforma. Si
`npm run smoke:pty` dice que node-pty no está disponible, el smoke **se omite
con aviso y sale 0** a propósito (no falla): así quien solo quiere correr tests
puede hacerlo en un entorno sin el módulo nativo.

## Convenciones de código

El proyecto es pequeño y deliberadamente uniforme. Respeta lo que ya hay.

- **ESM** (`"type": "module"`). Los imports relativos llevan extensión `.js`
  aunque el fichero fuente sea `.ts` — es lo que exige Node al ejecutar el
  `dist/` compilado: `import { x } from './foo.js'`.
- **Sin `any`.** El `tsconfig` es estricto (`strict`, `NodeNext`) y
  `npm run check` lo verifica.
- **Comentarios en español**, y solo donde explican algo que el código no dice
  por sí solo: una decisión, una restricción de una API externa, un caso raro
  descubierto a golpes. Nunca comentes lo evidente.
- **Los comentarios explicativos existentes no se borran** al refactorizar. Si
  el código cambia y el comentario deja de ser cierto, se actualiza; si era una
  nota del *por qué*, se conserva y se mueve con el código.
- Node **≥ 22** (está en `engines`).

### Commits

Mensajes **en español**, con prefijo en inglés seguido de dos puntos y un
espacio. Primera línea en imperativo y sin punto final. Prefijos aceptados:
`feat:`, `fix:`, `docs:`, `test:`, `chore:`, `refactor:`.

```
fix(smoke): el driver no debe heredar CI=1 al hijo
```

Cuando el commit necesita explicar **por qué** y no solo qué, lleva cuerpo
separado por una línea en blanco. Los commits del proyecto explican el motivo
siempre que la decisión no sea obvia; es la parte del historial que más se
agradece al leerlo dentro de un año.

### Ramas

```
dev/<usuario-de-github>   # trabajo continuado
dev/<descripcion>         # trabajo por cambio, dispara CI
fix/descripcion-corta
feat/descripcion-corta
```

CI (`smoke.yml`) corre en push a `main` y a `dev/**`, y en pull requests.

## Mapa del código

```
src/index.tsx          arranque de la app; decide el modo (--pair o TUI)
src/cli.ts             parseo de argumentos
src/app/controller.ts  orquesta conexión, repositorios y TUI
src/app/maintenance.ts limpieza periódica
src/app/rate-limit.ts  límite de envíos
src/whatsapp/          conexión con Baileys, JIDs, extracción de contenido
src/store/             SQLite (better-sqlite3): chats, mensajes, contactos, alias
src/tui/               App.tsx (pantalla principal), render.ts, tema, imágenes
src/media/             descarga y almacenamiento de medios
src/util/              formato, logs, permisos POSIX, QR
scripts/pty-driver.mjs conduce la TUI dentro de un pty y reconstruye la pantalla
scripts/tui-demo.tsx   datos simulados para el smoke (sin cuenta real)
```

Flujo de arranque: `src/index.tsx` valida que haya TTY, arranca el controlador
y **después** monta Ink (`render(<App/>, { alternateScreen: true })`). Ten en
cuenta ese orden si un cambio hace que la TUI parezca no dibujar.

## Datos sensibles — reglas duras

El directorio de datos (`~/.wa-term/`, o `WA_TERM_HOME`) contiene credenciales
de sesión, historial y multimedia. Nada de eso puede acabar en un commit, un
issue ni una captura:

- No leas, imprimas ni cites el contenido de `auth/`, `cache.db` ni `media/`.
- No pegues credenciales, códigos QR, teléfonos ni JIDs reales.
- Si tu cambio toca esos ficheros o sus permisos, verifica que siguen en `0700`
  (directorios) y `0600` (ficheros), y ajusta `tests/perms.test.ts`.

## Ficheros que no van al repo

`docs/` y `skills/` están en `.gitignore` a propósito: son notas internas de
análisis y habilidades locales de trabajo, no producto. No los añadas con
`git add -f`, y no los cites como si estuvieran publicados.
