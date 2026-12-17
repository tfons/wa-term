export const APP_VERSION = '0.2.0';

export interface CliOptions {
  help: boolean;
  version: boolean;
  /** Número (con código de país) para vincular sin QR. */
  pair: string | null;
  /** Borra las credenciales locales y sale. */
  reset: boolean;
  /** Cierra la sesión en WhatsApp y borra las credenciales locales. */
  logout: boolean;
  /** Borra los medios descargados en la caché local y sale. */
  cleanMedia: boolean;
  /** Poda el historial según la retención configurada y compacta la caché. */
  prune: boolean;
  /** Carpeta de datos alternativa (equivale a WA_TERM_HOME). */
  home: string | null;
  /** Perfil de cuenta a usar (carpeta dentro de ~/.wa-term/profiles). */
  profile: string | null;
  error: string | null;
}

export function parseCliArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    help: false,
    version: false,
    pair: null,
    reset: false,
    logout: false,
    cleanMedia: false,
    prune: false,
    home: null,
    profile: null,
    error: null,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const eq = arg.indexOf('=');
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    const inlineValue = eq >= 0 ? arg.slice(eq + 1) : null;

    switch (flag) {
      case '-h':
      case '--help':
        opts.help = true;
        break;
      case '-v':
      case '--version':
        opts.version = true;
        break;
      case '--reset':
        opts.reset = true;
        break;
      case '--logout':
        opts.logout = true;
        break;
      case '--clean-media':
        opts.cleanMedia = true;
        break;
      case '--prune':
        opts.prune = true;
        break;
      case '--pair': {
        const next = argv[i + 1];
        const value = inlineValue ?? (next !== undefined && !next.startsWith('-') ? (++i, next) : '');
        if (!value) {
          opts.error = 'Falta el número después de --pair.';
          break;
        }
        opts.pair = value;
        break;
      }
      case '--home': {
        const next = argv[i + 1];
        const value = inlineValue ?? (next !== undefined && !next.startsWith('-') ? (++i, next) : '');
        if (!value) {
          opts.error = 'Falta la ruta después de --home.';
          break;
        }
        opts.home = value;
        break;
      }
      case '--profile': {
        const next = argv[i + 1];
        const value = inlineValue ?? (next !== undefined && !next.startsWith('-') ? (++i, next) : '');
        if (!value) {
          opts.error = 'Falta el nombre después de --profile.';
          break;
        }
        opts.profile = value;
        break;
      }
      default:
        opts.error = `Opción no reconocida: ${arg}`;
        break;
    }
    if (opts.error) break;
  }

  return opts;
}

export function helpText(): string {
  return `wa-term ${APP_VERSION} — cliente de WhatsApp para la terminal (no oficial)

Uso:
  wa-term [opciones]

Opciones:
  --pair <número>     Vincula la sesión con un código de 8 dígitos en lugar de QR.
                      El número va con código de país y solo dígitos: --pair 5491123456789
  --logout            Cierra la sesión en WhatsApp y borra las credenciales locales.
  --reset             Borra las credenciales locales (para empezar de cero).
  --clean-media       Borra las fotos, audios y documentos descargados en la caché local.
  --prune             Poda el historial según la retención configurada y compacta la caché.
                      Sin límites configurados no borra nada; ver "Retención" abajo.
  --home <carpeta>    Usa otra carpeta de datos (por defecto ~/.wa-term).
                      Tiene prioridad sobre --profile si se usan los dos.
  --profile <nombre>  Usa un perfil de cuenta en ~/.wa-term/profiles/<nombre>.
                      Sirve para llevar varias cuentas sin mezclar credenciales
                      ni historial. El nombre admite letras, dígitos, "_" y "-".
  -h, --help          Muestra esta ayuda.
  -v, --version       Muestra la versión.

Datos:
  Credenciales de sesión:  <home>/auth        (equivale a tu "session token"; no las compartas)
  Caché de chats/mensajes: <home>/cache.db
  Medios descargados:      <home>/media       (incluye fotos de "una sola vez": protégelo)
  Logs técnicos:           <home>/logs/wa-term.log

Retención:
  El bloque "retention" de <home>/config.json controla la poda. Por defecto
  no se borra nada (los tres valores a 0/false) para no destruir historial
  sin que lo pidas. Si quieres que la caché no crezca sin control:

    "retention": { "maxMessagesPerChat": 5000, "maxAgeDays": 365, "pruneMedia": true }

  maxMessagesPerChat  mensajes conservados por chat (0 = sin límite)
  maxAgeDays          días conservados (0 = sin límite)
  pruneMedia          borrar también los archivos de medios podados

Envío:
  El bloque "sending" limita los mensajes que salen para no disparar ráfagas:

    "sending": { "maxPerMinute": 20 }

  maxPerMinute   envíos por minuto (0 = sin límite; por defecto 20)

  Cuenta mensajes, adjuntos, reacciones, ediciones y borrados, y solo
  descuenta cupo cuando WhatsApp confirma el envío. No es una protección
  real frente a la detección de uso automatizado: su detección mira muchas
  más cosas. Solo evita la ráfaga evidente de un script mal escrito.

Variables de entorno:
  WA_TERM_HOME=<carpeta>   Igual que --home.
  WA_TERM_DEBUG=1          Logs más detallados en el archivo de log.

Primer uso:
  1. Ejecuta "wa-term" y escanea el QR (o usa --pair).
  2. La sesión queda guardada: los siguientes arranques reconectan solos.
  3. Dentro de la app, pulsa "?" para ver todos los atajos.
  4. Alt+V ve el medio seleccionado; Alt+A adjunta archivos.

Aviso: proyecto no oficial basado en Baileys. WhatsApp puede bloquear números
usados con clientes no oficiales; prueba con un número secundario.
`;
}
