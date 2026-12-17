# wa-term

Cliente de **WhatsApp para la terminal** (no oficial), escrito en TypeScript sobre
[Baileys](https://github.com/WhiskeySockets/Baileys) (protocolo multi-dispositivo, sin navegador)
y [Ink](https://github.com/vadimdemedes/ink) (interfaz TUI en React).

> ⚠️ **Aviso importante**: `wa-term` no es una API oficial de WhatsApp. Usa ingeniería inversa del
> protocolo de WhatsApp Web y **puede provocar el bloqueo del número**. Úsalo con un número
> secundario, nunca con tu cuenta principal, y no automatices envíos masivos.

---

## Estado actual (v0.2.0 — Fase 2: medios)

| Área | Incluido |
|---|---|
| Vinculación | QR en la terminal y **código de 8 dígitos** por número de teléfono (`--pair` o tecla `P`) |
| Sesión | Persistencia de credenciales multi-dispositivo, reconexión automática con backoff, `--logout`, `--reset` |
| Chats | Lista ordenada por actividad, fijados primero, no leídos, búsqueda incremental, activos/archivados |
| Conversación | Historial cacheado, mensajes en vivo, separadores de día, remitente en grupos, citas, editados, eliminados |
| Enviar | Texto (multilínea), responder citando, reacciones rápidas, editar y eliminar mensajes propios, ocultar ajenos |
| Acuses | `✓` enviado, `✓✓` entregado/leído, sin degradar estados; marcar leído al abrir el chat; “escribiendo…” |
| Grupos | Remitentes con nombre, asunto del grupo, recepción y envío de mensajes |
| **Medios** | Descarga bajo demanda (y automática de imágenes/stickers), **vista previa de imágenes en la terminal** (medios bloques a color), abrir en el visor del sistema, envío de fotos, vídeos, audios/notas de voz y documentos |
| **“Ver una sola vez”** | Detección de fotos, vídeos y audios view-once; se guardan en la caché local **antes** de enviar el acuse `viewed`, así puedes volver a verlos siempre (incluso tras reiniciar); ajuste para no enviar el acuse; toggle para enviar adjuntos como “una sola vez” |
| Datos | Caché SQLite local de chats, contactos y mensajes + carpeta `media/` con los archivos descargados; `--clean-media` para borrarla |
| UX | Pantalla alternativa, notificaciones toast + campana, barra de estado, ayuda (`?`), vista previa modal de imágenes |

### Pendiente (siguientes fases del plan)

- **Fase 3 — Grupos/contactos/estados**: participantes, admin, crear/salir de grupos, perfiles, estados, fijar/silenciar, historial a pedido.
- **Fase 4 — Pulido**: multi-cuenta, temas, atajos configurables, exportar conversación, notificaciones nativas, PIN.
- Extras de medios: grabar notas de voz con el micrófono (requiere `ffmpeg` en `PATH`), navegación entre imágenes con `←/→` en la vista previa, compresión/edición antes de enviar.

---

## Requisitos

- **Node.js 22 o superior** (probado con 22.17 en Windows 11 y 24.x en Linux).
- Terminal interactiva (TTY). Recomendado: Windows Terminal, iTerm2, Kitty, Alacritty o GNOME Terminal.
- Tamaño mínimo ~80×24; para ver el QR con títulos y ayuda, ~100×40 (el QR ocupa 32–35 líneas).
- Compilador nativo solo si no hay prebuild de `better-sqlite3` o `sharp` para tu plataforma.
  En **Linux** esto es lo habitual: instala las herramientas de compilación antes de `npm install`
  (ver [Instalación en Linux](#instalación-en-linux)).

## Instalación

```bash
git clone https://github.com/frcisco/wa-term.git
cd wa-term
npm install
npm run build
# Opcional: instalar el comando global "wa-term"
npm link
```

Sin `npm link`, ejecuta con `npm run dev` (tsx) o `node dist/index.js`.

### Instalación en Linux

`node-pty` no publica prebuilds para Linux, así que `npm install` necesita compilarlo. Instala las
herramientas antes:

```bash
# Debian / Ubuntu
sudo apt-get install -y build-essential python3

# Fedora / RHEL
sudo dnf groupinstall -y "Development Tools"
sudo dnf install -y python3

# Arch
sudo pacman -S --needed base-devel python
```

Después, la instalación habitual:

```bash
npm install
npm run build
node dist/index.js
```

Si `npm install` falla al compilar `node-pty`, revisa que `python3` y `make`/`g++` estén en el
`PATH`: el error típico menciona `node-gyp` y una carpeta `.cache/node-gyp/<versión>` que no existe.
`node-pty` solo es **devDependency** (se usa para las pruebas de pseudo-terminal), así que para
ejecutar la aplicación basta con `npm install --omit=dev` más `npm run build`.

### Instalación en Windows

```powershell
git clone https://github.com/frcisco/wa-term.git
cd wa-term
npm install
npm run build
npm link   # opcional
```

`better-sqlite3`, `sharp` y `node-pty` traen prebuilds para Windows x64, así que normalmente no hace
falta compilador. Si aparece un error de `node-gyp`, instala las
[herramientas de compilación de Node](https://github.com/nodejs/node-gyp#on-windows):

```powershell
npm install --global windows-build-tools   # o instala Visual Studio Build Tools con "Desktop development with C++"
```

## Uso

```powershell
wa-term                     # primer uso: muestra el QR para vincular
wa-term --pair 5491123456789  # vincular con código de 8 dígitos (número con código de país)
wa-term                     # usos siguientes: reconecta solo con la sesión guardada
```

Opciones:

| Opción | Descripción |
|---|---|
| `--pair <número>` | Vincula sin cámara: pide un código de 8 dígitos para introducir en el teléfono. |
| `--logout` | Cierra la sesión en WhatsApp y borra las credenciales locales. |
| `--reset` | Borra las credenciales locales (la caché de chats y medios se conserva). |
| `--clean-media` | Borra todos los medios descargados en la caché local (chats y sesión se conservan). |
| `--home <carpeta>` | Usa otra carpeta de datos (también `WA_TERM_HOME`). |
| `-h`, `--help` / `-v`, `--version` | Ayuda / versión. |

`--reset`, `--logout` y `--clean-media` son excluyentes entre sí.

Variables de entorno: `WA_TERM_HOME` (carpeta de datos), `WA_TERM_DEBUG=1` (log detallado).

### Vincular sin escanear

1. Ejecuta `wa-term --pair 5491123456789` (o pulsa `P` en la pantalla del QR).
2. En el teléfono: **WhatsApp → Dispositivos vinculados → Vincular con número de teléfono**.
3. Introduce el código que aparece en la terminal.

### Medios y fotos de “una sola vez”

- **Ver medios**: selecciona un mensaje con `↑`/`↓` y pulsa `Alt+V`.
  - Imágenes y stickers se descargan (si hace falta) y se muestran en un **modal con vista previa a color** usando medios bloques (`▀`); `O` los abre con el visor del sistema y `Esc` cierra.
  - Vídeos, audios/notas de voz y documentos se descargan y se abren directamente con el visor del sistema.
  - En terminales sin color la vista previa usa caracteres ASCII por luminancia.
- **Descarga automática**: las imágenes y stickers recibidos se descargan al momento (se puede desactivar). El historial sincronizado nunca se auto-descarga: se baja al abrir cada medio.
- **Adjuntar**: `Alt+A` abre el formulario; escribe o arrastra la ruta (admite `~` y comillas), `Tab` pasa al comentario opcional y `Enter` envía. El tipo se detecta por extensión/mimetype: imagen, vídeo, audio (`.ogg`/`.opus` → nota de voz) o documento. `Alt+S` alterna **“enviar como una sola vez”** (imagen, vídeo o audio). Se guarda una copia local para volver a ver lo enviado.
- **Fotos de una sola vez (view-once)**: al recibirlas se guardan en la caché local (por defecto al momento) **antes** de enviar ningún acuse. La primera vez que las abres se envía el acuse `viewed` al remitente (configurable) y se marca la vista; las siguientes aperturas leen el archivo local sin volver a descargar ni reenviar acuses. Funciona aunque cierres y vuelvas a abrir la app.
  - Límite honesto: si otro dispositivo (el teléfono) consumió la foto antes de que `wa-term` la descargara, WhatsApp ya no la sirve y se muestra como “ya no disponible”. Por eso la descarga al recibir está activada por defecto.
  - Privacidad: guardar en claro (`~/.wa-term/media`) contenido que el remitente quiso efímero es decisión tuya; respeta a quien te envía este tipo de mensajes. Puedes desactivar la descarga automática o el acuse en la configuración, y borrar todo con `wa-term --clean-media`.
- **Acuses de lectura**: los mensajes view-once no se marcan como leídos al abrir el chat; su acuse (`viewed`) se envía solo al abrir el medio.

### Configuración (`<home>/config.json`)

Se crea sola con los valores por defecto; los huecos se completan automáticamente si vienes de una versión anterior.

```jsonc
{
  "bell": true,
  "notifications": true,
  "historyLimit": 300,
  "media": {
    "autoDownloadImages": true,   // descargar imágenes y stickers al recibirlos
    "maxDownloadMb": 100,
    "maxUploadMb": 100,
    "terminalPreview": true,      // false: abrir imágenes directamente en el visor del sistema
    "viewOnce": {
      "downloadOnArrival": true,  // guardar los medios de una sola vez al recibirlos
      "markViewed": true          // enviar el acuse "viewed" al abrir por primera vez
    }
  }
}
```

### Sobre el “session token” de WhatsApp Web

WhatsApp Web no expone un token de sesión reutilizable desde el navegador: las credenciales del
protocolo (identidad, claves de prekeys, cuenta) se generan al vincular un dispositivo. `wa-term`
genera y guarda **su propia sesión multi-dispositivo** en:

```
<home>/auth/        ← credenciales de la sesión (equivale a tu "token"; NO las compartas)
<home>/cache.db     ← caché SQLite de chats, contactos y mensajes (y estado de medios)
<home>/media/       ← medios descargados (fotos, audios, documentos, view-once)
<home>/config.json  ← preferencias
<home>/logs/wa-term.log
```

Por defecto `<home>` es `~/.wa-term` (`C:\Users\<usuario>\.wa-term` en Windows). Para revocar el
acceso, elimina el dispositivo desde el teléfono o ejecuta `wa-term --logout`.

## Atajos de teclado

Dentro de la app pulsa `?` para ver la ayuda completa.

### Lista de chats

| Tecla | Acción |
|---|---|
| `↑` / `↓` o `k` / `j` | Mover la selección (`PgUp`/`PgDn` de 8 en 8) |
| `Enter` | Abrir el chat seleccionado |
| `/` | Buscar por nombre o último mensaje (`Esc` limpia la búsqueda) |
| `c` | Abrir un chat nuevo escribiendo el número |
| `a` | Archivar / desarchivar el chat seleccionado |
| `A` | Ver chats archivados (o volver a los activos) |
| `Tab` | Pasar a la conversación abierta |
| `Esc` | Limpiar búsqueda / cerrar el chat abierto |
| `?` | Ayuda |
| `q` o `Ctrl+C` | Salir |

### Conversación

| Tecla | Acción |
|---|---|
| `Enter` | Enviar |
| `Alt+Enter` o `Ctrl+J` | Salto de línea |
| `Alt+V` | Ver el medio seleccionado (descarga si hace falta) |
| `Alt+A` | Adjuntar un archivo |
| `Alt+R` | Responder citando el mensaje seleccionado |
| `Alt+E` | Reaccionar (`←`/`→` elige, `Enter` aplica, `0` quita tu reacción, `Esc` cancela) |
| `Alt+X` | Editar el mensaje propio de texto seleccionado |
| `Alt+D` | Eliminar (para todos si es propio; ocultar solo aquí si es ajeno) |
| `↑` / `↓` (`PgUp`/`PgDn`) | Seleccionar mensaje más antiguo / más reciente |
| `Esc` | Cancelar cita → limpiar texto → volver a la lista |
| `Tab` | Volver a la lista de chats |
| `Ctrl+U` | Borrar todo el texto escrito |

### Vista previa de imagen y formulario de adjuntar

| Contexto | Tecla | Acción |
|---|---|---|
| Vista previa | `O` | Abrir la imagen con el visor del sistema |
| Vista previa | `Esc` o `Enter` | Cerrar y volver al chat |
| Adjuntar | `Tab` | Alternar entre ruta y comentario |
| Adjuntar | `Alt+S` | Marcar/desmarcar “enviar como una sola vez” |
| Adjuntar | `Enter` | Enviar (si el archivo es válido) |
| Adjuntar | `Esc` | Cancelar |

> En terminales sin tecla `Alt` (p. ej. macOS con algunas configuraciones) o multiplexores que la
> interceptan, `Alt+V/A/R/E/X/D/S` pueden no llegar. Prueba Windows Terminal, iTerm2 con “Option as
> Meta” o Kitty. `Esc` + letra también funciona en muchos emuladores.

## Cómo funciona

```
┌──────────────────────── TUI (Ink / React) ─────────────────────────┐
│  Barra de estado · Lista de chats · Conversación · Composer       │
│  Pantallas: conexión (QR / pairing), ayuda, vista previa, adjuntar │
└───────────────▲─────────────────────────────┬─────────────────────┘
                │ snapshot inmutable           │ acciones
┌───────────────┴─────────────────────────────▼─────────────────────┐
│                       AppController (src/app)                     │
│  eventos Baileys → normalización → SQLite → snapshot reactivo     │
│  medios: auto-descarga, openMedia, acuse viewed, sendAttachment   │
└───────▲──────────────────────┬──────────────────────────▲─────────┘
        │ eventos              │ envío                    │ caché
┌───────┴──────────┐  ┌────────▼─────────┐  ┌─────────────┴─────────────┐
│ WaConnection     │  │ WaConnection     │  │ ChatRepo / MessageRepo    │
│ (Baileys socket) │  │ (auth en disco)  │  │ ContactRepo (SQLite)      │
└──────────────────┘  └──────────────────┘  └─────────────▲─────────────┘
                                                          │
                         ┌────────────────────────────────┴──────┐
                         │ MediaService + MediaStore + sharp     │
                         │ <home>/media · vista previa en TUI    │
                         └───────────────────────────────────────┘
```

- **`src/whatsapp/connection.ts`**: carga/guarda credenciales (`useMultiFileAuthState`), expone QR y
  código de emparejamiento, y reconecta según el código de desconexión (401/403 → sesión inválida;
  515 → reinicio inmediato; resto → backoff exponencial hasta 30 s).
- **`src/whatsapp/content.ts`**: funciones puras que convierten un `WAMessage` en un mensaje
  normalizado (texto, cita, medios, view-once, encuesta, edición, revocación, etc.).
- **`src/media/store.ts`**: `MediaStore` (caché en `<home>/media`, rutas relativas saneadas, sin
  escapes de directorio), extensiones por mimetype, limpieza de rutas del usuario.
- **`src/media/service.ts`**: `MediaService`: reconstruye el `WAMessage` desde el JSON guardado,
  llama a `downloadMediaMessage` (con `reuploadRequest`), aplica límite de tamaño y concurrencia
  (2), deduplica descargas en curso y clasifica errores (`missing`, `too_large`, `error`).
- **`src/store/*`**: SQLite con `chats`, `messages`, `contacts` y `meta`; migración v1 con
  `view_once`, `media_state`, `media_path`, `media_bytes`, `downloaded_at`, `view_once_viewed`.
  Los acuses nunca retroceden y los upserts no pisan la caché de medios ni el acuse viewed.
- **`src/app/controller.ts`**: pegamento entre Baileys, la caché, los medios y la UI. Expone
  `openMedia`, `openMediaExternally`, `sendAttachment`, `readMedia`, además de las acciones de
  mensajes. Los mensajes view-once no entran en los acuses masivos de `openChat`; el acuse `viewed`
  se envía una sola vez y **después** de guardar la copia local.
- **`src/tui/image.ts` + `ImagePreview.tsx`**: ajuste de tamaño con `sharp` (respeta orientación
  EXIF, primer fotograma en animados), conversión a medios bloques con tramos de color y respaldo
  ASCII por luminancia.
- **`src/tui/*`**: `App.tsx` (layout, foco, teclado y overlays), `ConnectScreen.tsx`,
  `render.ts` (mensajes → líneas con etiquetas de estado de medios), utilidades de formato y JIDs.

### Estructura

```
wa-term/
├─ src/
│  ├─ index.tsx            # CLI + arranque de Ink (pantalla alternativa)
│  ├─ cli.ts               # parseo de argumentos y ayuda
│  ├─ app/controller.ts    # AppController
│  ├─ config/              # rutas (~/.wa-term) y preferencias (zod)
│  ├─ media/               # store (disco) y service (descarga/clasificación)
│  ├─ store/               # SQLite: db+migraciones, repos, tipos, derive
│  ├─ tui/                 # App, ConnectScreen, render, ImagePreview, image, emojis, theme
│  ├─ util/                # formato (ancho visible, fechas), logger, QR
│  └─ whatsapp/            # connection, content, jid
├─ tests/                  # Vitest: 96 pruebas (unitarias + integración con socket falso)
└─ scripts/                # demo TUI y conductor de pseudo-terminal (smoke tests)
```

## Datos y privacidad

- Todo se guarda localmente en `<home>`. No hay servidores propios ni telemetría.
- `auth/` contiene material sensible equivalente a tu sesión: no lo subas a repositorios ni lo
  compartas. El proyecto ignora `.wa-term/` y `*.log` en `.gitignore`.
- `cache.db` y `media/` guardan mensajes y archivos **sin cifrar** (incluidas las fotos de una sola
  vez). Si te preocupa el acceso físico a tu usuario, protege la carpeta o usa `--home` en una
  unidad cifrada; `wa-term --clean-media` borra los medios descargados.
- Al usar `--reset` o `--logout` se borra `auth/`; las cachés permanecen hasta que las borres
  manualmente o con `--clean-media`.

### Permisos de la carpeta de datos

En Linux y macOS `wa-term` crea `<home>`, `auth/`, `media/` y `logs/` con permisos **0700** (solo tu
usuario) y los archivos de datos —incluido `logs/wa-term.log`— con **0600**. Se aplica al arrancar,
así que también corrige una instalación previa que hubiera quedado con permisos laxos.

Si la carpeta ya existía y es accesible por otros usuarios del equipo, la aplicación **no falla**:
muestra un aviso al iniciar y lo registra en el log. Puedes arreglarlo a mano:

```bash
chmod 700 ~/.wa-term
chmod 600 ~/.wa-term/cache.db ~/.wa-term/logs/wa-term.log
```

En Windows estos bits POSIX no aplican: la protección real la dan los permisos NTFS de tu perfil de
usuario, y `wa-term` no intenta modificarlos.

## Solución de problemas

| Síntoma | Qué hacer |
|---|---|
| El QR se corta | Agranda la terminal (mínimo ~34 filas; ideal 40) o vincula con `--pair`. |
| “La sesión se cerró en el teléfono” | Pulsa `R` en la app o ejecuta `wa-term --reset` y vuelve a vincular. |
| “Otra instancia reemplazó esta sesión” | No uses la misma carpeta `auth/` en dos procesos a la vez. |
| No aparecen chats antiguos | El protocolo multi-dispositivo solo sincroniza parte del historial; lo recibido con la app abierta sí se guarda. |
| Un medio dice “ya no está disponible” | WhatsApp lo purgó (típico en view-once abiertos antes en el teléfono). No hay forma de recuperarlo si no se descargó a tiempo. |
| La vista previa se ve en blanco y negro | La terminal no anuncia color; se usa el respaldo ASCII. Pulsa `O` para abrirla en el visor del sistema. |
| “No se encontró el archivo indicado” al adjuntar | Revisa la ruta (admite `~` y comillas); en Windows puedes arrastrar el archivo a la terminal. |
| `Alt+V/A/R/E/X/D` no responde | Configura la tecla Option/Alt como Meta en tu terminal o usa Windows Terminal / Kitty. |
| La app no arranca | Revisa `<home>/logs/wa-term.log` y ejecuta con `WA_TERM_DEBUG=1`. |
| Aviso de que la carpeta de datos es accesible por otros | Ejecuta `chmod 700 <home>`; la aplicación lo reintenta sola en el siguiente arranque. |
| Errores al instalar `better-sqlite3` o `sharp` | Usa Node 22 LTS con prebuilds; si falla, instala las build tools de Node. |
| `npm install` falla compilando `node-pty` en Linux | Falta el toolchain: `sudo apt-get install -y build-essential python3`. `node-pty` solo hace falta para las pruebas, no para ejecutar la app. |

## Desarrollo y pruebas

```powershell
npm run dev          # TUI con tsx y log en ~/.wa-term/logs/wa-term.log
npm run check        # typecheck + 106 tests de Vitest
npm run build        # compila a dist/
npm run smoke:pty    # recorre la TUI en un pseudo-terminal real con datos simulados (sin WhatsApp)
npm run smoke:qr     # arranca la app real hasta la pantalla de QR (requiere build)
```

- Los tests de `tests/controller.test.ts` usan un `FakeSocket` (`tests/fake.ts`), una base SQLite en
  memoria y un descargador de medios simulado: cubren recepción, no leídos, acuses, ediciones,
  revocaciones, reacciones, presencia, envío, citas, archivado, auto-descarga, `openMedia`,
  view-once (una sola vista, acuse `viewed`, persistencia tras “reinicio”, fallos 404/410, grupos,
  notas de voz) y `sendAttachment` (foto, documento, nota de voz, una sola vez, límites y errores).
- `tests/media.test.ts` cubre `MediaStore`, extensiones, saneado de rutas, reconstrucción del
  `WAMessage` y `MediaService` (deduplicación, concurrencia, límites y errores).
- `tests/image.test.ts` cubre el ajuste de tamaño, los medios bloques, ASCII y `prepareImagePreview`
  con imágenes reales generadas con `sharp`.
- `tests/perms.test.ts` cubre los permisos de la carpeta de datos: creación en 0700/0600, corrección
  de instalaciones con permisos laxos, el aviso al usuario y que `resolvePaths()` siga siendo puro.
- `scripts/pty-driver.mjs` usa `node-pty` + `@xterm/headless` (devDependencies) para reconstruir la
  pantalla y comprobar el flujo completo: vista previa de una foto de una sola vez y reapertura
  desde la caché, adjuntar una foto con comentario y toggle de “una sola vez”, mensajes
  multilínea, respuestas, reacciones, edición, borrado, ayuda y archivados.
- Antes de publicar cambios, ejecuta `npm run check` y `npm run build`.

## Limitaciones conocidas

- Los mensajes de sistema de grupo (altas/bajas/cambios de asunto) no se muestran.
- El historial se limita a lo que WhatsApp sincroniza y a los últimos `historyLimit` mensajes por
  chat en memoria (300 por defecto).
- No se graban notas de voz con el micrófono (sí se envían archivos de audio/ogg existentes como
  notas de voz) ni se editan imágenes antes de enviarlas.
- La vista previa muestra el primer fotograma de GIFs y stickers animados; para ver la animación
  pulsa `O` y ábrelos con el visor del sistema.
- No hay soporte para llamadas, canales (`@newsletter`), estados, pagos ni catálogo Business.
- La interfaz está en español. Probada en Windows 11 + Windows Terminal y en Linux x64 (GNOME Terminal).
- `wa-term` depende de Baileys 7.2.3 fijado; si WhatsApp cambia el protocolo, actualiza la librería.

## Licencia

MIT. El texto completo está en [LICENSE](LICENSE) y la lista de contribuyentes en
[CONTRIBUTORS.md](CONTRIBUTORS.md).

Baileys y WhatsApp son marcas/software de sus respectivos titulares; este proyecto no está afiliado
a Meta/WhatsApp y no está autorizado ni respaldado por ellos.
