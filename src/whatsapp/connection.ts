import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
  type AuthenticationCreds,
  type Contact,
  type WAVersion,
  type WASocket,
} from '@whiskeysockets/baileys';
import { EventEmitter } from 'node:events';
import { rmSync } from 'node:fs';
import type { Logger } from 'pino';
import { normalizePhoneInput } from './jid.js';

/** Forma mínima de un error Boom de Baileys (evita depender de @hapi/boom). */
interface BoomLike {
  output?: { statusCode?: number };
  message?: string;
}

export type ConnectionPhase = 'connecting' | 'waiting_qr' | 'pairing' | 'open' | 'reconnecting' | 'logged_out';

export interface ConnectionOptions {
  authDir: string;
  logger: Logger;
  /** Se invoca cuando la sesión guardada deja de ser válida (401/403). */
  onAuthCleared?: () => void;
}

export interface ConnectionEvents {
  phase: [phase: ConnectionPhase, message?: string];
  qr: [qr: string];
  pairingCode: [code: string];
  open: [user: Contact | undefined];
  socket: [socket: WASocket];
  creds: [creds: Partial<AuthenticationCreds>];
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Gestiona el socket de Baileys: carga/guarda credenciales, expone QR o
 * código de emparejamiento y reconecta con backoff. No conoce la UI.
 */
export class WaConnection extends EventEmitter<ConnectionEvents> {
  private sock: WASocket | null = null;
  private saveCreds: (() => Promise<void>) | null = null;
  private phase: ConnectionPhase = 'connecting';
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private closedByUser = false;
  private connecting = false;
  private pairingRequested = false;
  private pendingPairPhone: string | null = null;
  private lastQr: string | null = null;

  constructor(private readonly opts: ConnectionOptions) {
    super();
  }

  getPhase(): ConnectionPhase {
    return this.phase;
  }

  getQr(): string | null {
    return this.lastQr;
  }

  getSocket(): WASocket | null {
    return this.sock;
  }

  private setPhase(phase: ConnectionPhase, message?: string): void {
    this.phase = phase;
    this.emit('phase', phase, message);
  }

  /** Inicia el cliente (o lo reinicia tras un cierre manual). */
  async start(): Promise<void> {
    this.closedByUser = false;
    await this.connect();
  }

  private async connect(): Promise<void> {
    if (this.closedByUser || this.connecting) return;
    this.connecting = true;
    try {
      const { state, saveCreds } = await useMultiFileAuthState(this.opts.authDir);
      this.saveCreds = saveCreds;

      let version: WAVersion | undefined;
      try {
        ({ version } = await fetchLatestBaileysVersion());
      } catch (err) {
        this.opts.logger.warn({ err }, 'No se pudo obtener la última versión de WhatsApp Web; usando la de Baileys');
      }

      if (this.closedByUser) return;

      const sock = makeWASocket({
        ...(version ? { version } : {}),
        auth: state,
        logger: this.opts.logger.child({ mod: 'baileys' }) as unknown as Parameters<typeof makeWASocket>[0]['logger'],
        browser: Browsers.appropriate('Chrome'),
        printQRInTerminal: false,
        syncFullHistory: false,
        markOnlineOnConnect: false,
        emitOwnEvents: true,
        getMessage: async () => undefined,
      });

      this.sock = sock;
      this.lastQr = null;
      this.attach(sock, saveCreds);
      this.emit('socket', sock);

      // Con credenciales ya registradas no se muestra QR; solo conectamos.
      this.setPhase(this.pairingRequested || this.pendingPairPhone ? 'pairing' : 'connecting');

      if (this.pendingPairPhone) {
        const phone = this.pendingPairPhone;
        this.pendingPairPhone = null;
        void this.requestPairingCode(phone).catch((err) => {
          this.opts.logger.error({ err }, 'Fallo solicitando el código de emparejamiento');
        });
      }
    } catch (err) {
      this.opts.logger.error({ err }, 'Error creando el socket de WhatsApp');
      this.scheduleReconnect(5000);
    } finally {
      this.connecting = false;
    }
  }

  private attach(sock: WASocket, saveCreds: () => Promise<void>): void {
    sock.ev.on('creds.update', (creds) => {
      void saveCreds().catch((err) => this.opts.logger.error({ err }, 'No se pudieron guardar las credenciales'));
      this.emit('creds', creds);
    });

    sock.ev.on('connection.update', (update) => {
      if (this.sock !== sock) return;
      const { connection, lastDisconnect, qr } = update;

      if (qr && !this.pairingRequested) {
        // Llegó un QR nuevo: el servidor es alcanzable, reiniciamos el backoff.
        this.reconnectAttempts = 0;
        this.lastQr = qr;
        this.emit('qr', qr);
        this.setPhase('waiting_qr');
      }

      if (connection === 'connecting') {
        if (!this.lastQr && !this.pairingRequested && this.phase !== 'pairing') {
          this.setPhase('connecting');
        }
      }

      if (connection === 'open') {
        this.reconnectAttempts = 0;
        this.lastQr = null;
        this.pairingRequested = false;
        this.setPhase('open');
        this.emit('open', sock.user as Contact | undefined);
        return;
      }

      if (connection === 'close') {
        if (this.closedByUser) return;
        const boom = lastDisconnect?.error as unknown as BoomLike | undefined;
        const statusCode = boom?.output?.statusCode;
        const reason = boom?.message ?? 'conexión cerrada';
        this.sock = null;
        this.lastQr = null;
        this.opts.logger.warn({ statusCode, reason }, 'Conexión de WhatsApp cerrada');

        if (statusCode === DisconnectReason.loggedOut || statusCode === DisconnectReason.forbidden) {
          this.clearAuth();
          this.pairingRequested = false;
          this.setPhase(
            'logged_out',
            statusCode === DisconnectReason.forbidden
              ? 'WhatsApp rechazó la sesión (403). Pulsa R para vincular de nuevo.'
              : 'La sesión se cerró en el teléfono. Pulsa R para vincular de nuevo.',
          );
          return;
        }
        if (statusCode === DisconnectReason.connectionReplaced) {
          this.pairingRequested = false;
          this.setPhase('logged_out', 'Otra instancia reemplazó esta sesión. Pulsa R para reconectar.');
          return;
        }
        if (statusCode === DisconnectReason.restartRequired) {
          this.scheduleReconnect(250);
          return;
        }
        this.scheduleReconnect();
      }
    });
  }

  private scheduleReconnect(ms?: number): void {
    if (this.closedByUser) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const wait = ms ?? Math.min(30_000, 1000 * 2 ** Math.min(this.reconnectAttempts, 5));
    this.reconnectAttempts++;
    this.setPhase('reconnecting', `Reintentando en ${Math.max(1, Math.round(wait / 1000))} s…`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, wait);
  }

  /** Fuerza un nuevo intento inmediato (tras logged_out o error). */
  async retry(): Promise<void> {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.closedByUser = false;
    this.pairingRequested = false;
    this.reconnectAttempts = 0;
    await this.connect();
  }

  /**
   * Solicita un código de 8 caracteres para vincular sin cámara.
   * Reintenta mientras el socket termina de abrir.
   */
  async requestPairingCode(rawPhone: string): Promise<string> {
    const phone = normalizePhoneInput(rawPhone);
    if (phone.length < 7) throw new Error('Número inválido: escribe el número con código de país, solo dígitos.');
    this.pairingRequested = true;
    this.lastQr = null;

    let lastError: unknown;
    for (let attempt = 0; attempt < 8; attempt++) {
      const sock = this.sock;
      if (!sock) break;
      try {
        this.setPhase('pairing');
        const code = await sock.requestPairingCode(phone);
        this.emit('pairingCode', code);
        return code;
      } catch (err) {
        lastError = err;
        this.opts.logger.debug({ err, attempt }, 'Reintentando solicitud de código de emparejamiento');
        await delay(1500);
      }
    }
    this.pairingRequested = false;
    throw lastError instanceof Error ? lastError : new Error('No se pudo obtener el código de emparejamiento.');
  }

  /** Solicita emparejar por teléfono en cuanto el socket esté listo (uso desde CLI). */
  async pairWithPhone(rawPhone: string): Promise<void> {
    const phone = normalizePhoneInput(rawPhone);
    if (phone.length < 7) throw new Error('Número inválido: escribe el número con código de país, solo dígitos.');
    this.pendingPairPhone = phone;
    if (!this.sock) await this.connect();
  }

  /** Cierre limpio al salir de la aplicación (no borra credenciales). */
  async close(): Promise<void> {
    this.closedByUser = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const sock = this.sock;
    this.sock = null;
    if (sock) {
      try {
        await sock.end(undefined);
      } catch (err) {
        this.opts.logger.debug({ err }, 'Error cerrando el socket');
      }
    }
  }

  /** Cierra la sesión en WhatsApp y borra las credenciales locales. */
  async logout(): Promise<void> {
    const sock = this.sock;
    if (sock) {
      try {
        await sock.logout('wa-term: cierre de sesión solicitado');
      } catch (err) {
        this.opts.logger.warn({ err }, 'logout() falló; se borran las credenciales locales igualmente');
      }
    }
    await this.close();
    this.clearAuth();
    this.pairingRequested = false;
    this.setPhase('logged_out', 'Sesión cerrada. Pulsa R para vincular de nuevo.');
  }

  /** Elimina las credenciales locales (equivale a "cerrar sesión" forzado). */
  clearAuth(): void {
    try {
      rmSync(this.opts.authDir, { recursive: true, force: true });
    } catch (err) {
      this.opts.logger.warn({ err }, 'No se pudo borrar la carpeta de credenciales');
    }
    this.opts.onAuthCleared?.();
  }
}
