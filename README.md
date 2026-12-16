# wa-term

Cliente de **WhatsApp para la terminal** (no oficial), escrito en TypeScript sobre
[Baileys](https://github.com/WhiskeySockets/Baileys) (protocolo multi-dispositivo, sin navegador)
y [Ink](https://github.com/vadimdemedes/ink) (interfaz TUI en React).

> ⚠️ **Aviso importante**: `wa-term` no es una API oficial de WhatsApp. Usa ingeniería inversa del
> protocolo de WhatsApp Web y **puede provocar el bloqueo del número**. Úsalo con un número
> secundario, nunca con tu cuenta principal, y no automatices envíos masivos.

---

## Estado actual (v0.1.0 — MVP)

| Área | Incluido |
|---|---|
| Vinculación | QR en la terminal y **código de 8 dígitos** por número de teléfono (`--pair` o tecla `P`) |
| Sesión | Persistencia de credenciales multi-dispositivo, reconexión automática con backoff, `--logout`, `--reset` |
| Chats | Lista ordenada por actividad, fijados primero, no leídos, búsqueda incremental, activos/archivados |
| Conversación | Historial cacheado, mensajes en vivo, separadores de día, remitente en grupos, citas, editados, eliminados |
| Enviar | Texto (multilínea), responder citando, reacciones rápidas, editar y eliminar mensajes propios, ocultar ajenos |
| Acuses | `✓` enviado, `✓✓` entregado/leído, sin degradar estados; marcar leído al abrir el chat; “escribiendo…” |
| Grupos | Remitentes con nombre, asunto del grupo, recepción y envío de mensajes, menciones como texto normal |
| Medios | **Solo recepción visual** (foto, vídeo, documento, audio/nota de voz, sticker, ubicación, contacto, encuesta): se muestra su etiqueta y caption, sin descargar todavía |
| Datos | Caché SQLite local de chats, contactos y mensajes; apertura instantánea y funcionamiento offline de lectura |
| UX | Pantalla alternativa, notificaciones toast + campana, barra de estado, ayuda (`?`) |

### Pendiente (siguientes fases del plan)

- **Fase 2 — Medios**: descargar/abrir archivos, preview de imágenes en terminal, enviar adjuntos y notas de voz.
- **Fase 3 — Grupos/contactos/estados**: participantes, admin, crear/salir de grupos, perfiles, estados, fijar/silenciar, historial a pedido.
- **Fase 4 — Pulido**: multi-cuenta, temas, atajos configurables, exportar conversación, notificaciones nativas, PIN.

---

## Requisitos

- **Node.js 22 o superior** (probado con 22.17 en Windows 11).
- Terminal interactiva (TTY). Recomendado: Windows Terminal, iTerm2, Kitty, Alacritty o GNOME Terminal.
- Tamaño mínimo ~80×24; para ver el QR con títulos y ayuda, ~100×40 (el QR ocupa 32–35 líneas).
- Compilador nativo solo si no hay prebuild de `better-sqlite3` para tu plataforma.

## Instalación

```powershell
cd D:\Fuentes\NODE\wa-term
npm install
npm run build
# Opcional: instalar el comando global "wa-term"
npm link
```

Sin `npm link`, ejecuta con `npm run dev` (tsx) o `node dist/index.js`.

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
| `--reset` | Borra las credenciales locales (la caché de chats se conserva). |
| `--home <carpeta>` | Usa otra carpeta de datos (también `WA_TERM_HOME`). |
| `-h`, `--help` / `-v`, `--version` | Ayuda / versión. |

Variables de entorno: `WA_TERM_HOME` (carpeta de datos), `WA_TERM_DEBUG=1` (log detallado).

### Vincular sin escanear

1. Ejecuta `wa-term --pair 5491123456789` (o pulsa `P` en la pantalla del QR).
2. En el teléfono: **WhatsApp → Dispositivos vinculados → Vincular con número de teléfono**.
3. Introduce el código que aparece en la terminal.

### Sobre el “session token” de WhatsApp Web

WhatsApp Web no expone un token de sesión reutilizable desde el navegador: las credenciales del
protocolo (identidad, claves de prekeys, cuenta) se generan al vincular un dispositivo. `wa-term`
genera y guarda **su propia sesión multi-dispositivo** en:

```
<home>/auth/        ← credenciales de la sesión (equivale a tu "token"; NO las compartas)
<home>/cache.db     ← caché SQLite de chats, contactos y mensajes
<home>/config.json  ← preferencias (campana, notificaciones, límite de historial)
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
| `Alt+R` | Responder citando el mensaje seleccionado |
| `Alt+E` | Reaccionar (`←`/`→` elige, `Enter` aplica, `0` quita tu reacción, `Esc` cancela) |
| `Alt+X` | Editar el mensaje propio de texto seleccionado |
| `Alt+D` | Eliminar (para todos si es propio; ocultar solo aquí si es ajeno) |
| `↑` / `↓` (`PgUp`/`PgDn`) | Seleccionar mensaje más antiguo / más reciente |
| `Esc` | Cancelar cita → limpiar texto → volver a la lista |
| `Tab` | Volver a la lista de chats |
| `Ctrl+U` | Borrar todo el texto escrito |

> En terminales sin tecla `Alt` (p. ej. macOS con algunas configuraciones) o multiplexores que la
> interceptan, `Alt+R/E/X/D` pueden no llegar. Prueba Windows Terminal, iTerm2 con “Option as Meta”
> o Kitty. `Esc` + letra también funciona en muchos emuladores.

## Cómo funciona

```
┌──────────────────────── TUI (Ink / React) ─────────────────────────┐
│  Barra de estado · Lista de chats · Conversación · Composer       │
│  Pantallas: conexión (QR / pairing / errores), ayuda, prompts      │
└───────────────▲─────────────────────────────┬─────────────────────┘
                │ snapshot inmutable           │ acciones
┌───────────────┴─────────────────────────────▼─────────────────────┐
│                       AppController (src/app)                     │
│  eventos Baileys → normalización → SQLite → snapshot reactivo     │
└───────▲──────────────────────┬──────────────────────────▲─────────┘
        │ eventos              │ envío                    │ lectura
┌───────┴──────────┐  ┌────────▼─────────┐  ┌─────────────┴─────────┐
│ WaConnection     │  │ WaConnection     │  │ ChatRepo / MessageRepo│
│ (Baileys socket) │  │ (auth en disco)  │  │ ContactRepo (SQLite)  │
└──────────────────┘  └──────────────────┘  └───────────────────────┘
```

- **`src/whatsapp/connection.ts`**: carga/guarda credenciales (`useMultiFileAuthState`), expone QR y
  código de emparejamiento, y reconecta según el código de desconexión (401/403 → sesión inválida;
  515 → reinicio inmediato; resto → backoff exponencial hasta 30 s).
- **`src/whatsapp/content.ts`**: funciones puras que convierten un `WAMessage` en un mensaje
  normalizado (texto, cita, medios, encuesta, edición, revocación, etc.).
- **`src/store/*`**: SQLite con `chats`, `messages`, `contacts` y `meta`. Los acuses nunca
  retroceden, las reacciones se guardan por autor y los mensajes con medios conservan el JSON
  original para la futura descarga.
- **`src/app/controller.ts`**: pegamento entre Baileys, la caché y la UI. Traduce eventos
  (`messages.upsert`, `messages.update`, `messages.reaction`, `message-receipt.update`,
  `presence.update`, `messaging-history.set`, `chats.*`, `contacts.*`, `groups.update`) y expone
  acciones (`sendText`, `react`, `editMessage`, `deleteMessage`, `setArchived`, `openChatByPhone`…).
  La UI solo consume `getSnapshot()` mediante `useSyncExternalStore`.
- **`src/tui/*`**: `App.tsx` (layout, foco y teclado), `ConnectScreen.tsx` (QR/pairing/errores),
  `render.ts` (conversión pura de mensajes a líneas con ajuste de ancho visible), utilidades de
  formato y JIDs.

### Estructura

```
wa-term/
├─ src/
│  ├─ index.tsx            # CLI + arranque de Ink (pantalla alternativa)
│  ├─ cli.ts               # parseo de argumentos y ayuda
│  ├─ app/controller.ts    # AppController
│  ├─ config/              # rutas (~/.wa-term) y preferencias (zod)
│  ├─ store/               # SQLite: db, repos, tipos, derive (vistas/previews)
│  ├─ tui/                 # App, ConnectScreen, render, emojis, theme
│  ├─ util/                # formato (ancho visible, fechas), logger, QR
│  └─ whatsapp/            # connection, content, jid
├─ tests/                  # Vitest: 59 pruebas (unitarias + integración con socket falso)
└─ scripts/                # demo TUI y conductor de pseudo-terminal (smoke tests)
```

## Datos y privacidad

- Todo se guarda localmente en `<home>`. No hay servidores propios ni telemetría.
- `auth/` contiene material sensible equivalente a tu sesión: no lo subas a repositorios ni lo
  compartas. El proyecto ignora `.wa-term/` y `*.log` en `.gitignore`.
- Los mensajes se guardan **sin cifrar** en `cache.db` (igual que la caché de WhatsApp Web). Si te
  preocupa el acceso físico a tu usuario, protege la carpeta o usa `--home` en una unidad cifrada.
- Al usar `--reset` o `--logout` se borra `auth/`; la caché de chats permanece hasta que borres
  `cache.db` manualmente.

## Solución de problemas

| Síntoma | Qué hacer |
|---|---|
| El QR se corta | Agranda la terminal (mínimo ~34 filas; ideal 40) o vincula con `--pair`. |
| “La sesión se cerró en el teléfono” | Pulsa `R` en la app o ejecuta `wa-term --reset` y vuelve a vincular. |
| “Otra instancia reemplazó esta sesión” | No uses la misma carpeta `auth/` en dos procesos a la vez. |
| No aparecen chats antiguos | El protocolo multi-dispositivo solo sincroniza parte del historial; lo recibido con la app abierta sí se guarda. |
| `Alt+R/E/X/D` no responde | Configura la tecla Option/Alt como Meta en tu terminal o usa Windows Terminal / Kitty. |
| La app no arranca | Revisa `<home>/logs/wa-term.log` y ejecuta con `WA_TERM_DEBUG=1`. |
| Errores al instalar `better-sqlite3` | Instala las build tools de Node (`npm i -g windows-build-tools` en Windows antiguos) o usa Node 22 LTS con prebuilds. |

## Desarrollo y pruebas

```powershell
npm run dev          # TUI con tsx y log en ~/.wa-term/logs/wa-term.log
npm run check        # typecheck + 59 tests de Vitest
npm run build        # compila a dist/
npm run smoke:pty    # recorre la TUI en un pseudo-terminal real con datos simulados (sin WhatsApp)
npm run smoke:qr     # arranca la app real hasta la pantalla de QR (requiere build)
```

- Los tests de `tests/controller.test.ts` usan un `FakeSocket` (`tests/fake.ts`) con la misma
  superficie que `WASocket` y una base SQLite en memoria: cubren recepción, no leídos, acuses,
  ediciones, revocaciones, reacciones, presencia, envío, citas, archivado y errores.
- `scripts/pty-driver.mjs` usa `node-pty` + `@xterm/headless` (devDependencies) para reconstruir la
  pantalla y comprobar el flujo completo: abrir chat, escribir, enviar, responder, reaccionar,
  editar, eliminar, ayuda y archivados.
- Antes de publicar cambios, ejecuta `npm run check` y `npm run build`.

## Limitaciones conocidas

- Sin descarga ni envío de medios todavía (fase 2): las imágenes, audios y documentos se listan con
  su etiqueta y caption, pero no se abren.
- Los mensajes de sistema de grupo (altas/bajas/cambios de asunto) no se muestran.
- El historial se limita a lo que WhatsApp sincroniza y a los últimos `historyLimit` mensajes por
  chat en memoria (300 por defecto).
- No hay soporte para llamadas, canales (`@newsletter`), estados, pagos ni catálogo Business.
- La interfaz está en español y probada principalmente en Windows 11 + Windows Terminal.
- `wa-term` depende de Baileys 7.2.3 fijado; si WhatsApp cambia el protocolo, actualiza la librería.

## Licencia

MIT (código propio). Baileys y WhatsApp son marcas/software de sus respectivos titulares; este
proyecto no está afiliado a Meta/WhatsApp.
