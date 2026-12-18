import {
  WAMessageStubType,
  type Chat,
  type ChatUpdate,
  type Contact,
  type GroupMetadata,
  type WAMessage,
  type WAMessageKey,
  type WAMessageUpdate,
  type WASocket,
  type proto,
} from '@whiskeysockets/baileys';
import { EventEmitter } from 'node:events';
import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, resolve } from 'node:path';
import open from 'open';
import type { Logger } from 'pino';
import { loadConfig, type AppConfig } from '../config/config.js';
import { permissionsWarning, resolvePaths, type AppPaths } from '../config/paths.js';
import { MediaDownloadError, MediaService } from '../media/service.js';
import { cleanUserPath, MediaStore, mimeForFile } from '../media/store.js';
import { openDatabase, type Db } from '../store/db.js';
import { ChatRepo } from '../store/chats.repo.js';
import { ContactAliasRepo } from '../store/contact-aliases.repo.js';
import { RateLimiter, rateLimitMessage } from './rate-limit.js';
import { ContactRepo } from '../store/contacts.repo.js';
import { MessageRepo } from '../store/messages.repo.js';
import { buildPreview, deriveChatViews, ownReactionJids, resolveChatName, totalUnread, type ChatView } from '../store/derive.js';
import type { ChatUpsertInput, MessageRecord } from '../store/types.js';
import {
  extractInlineReaction,
  mediaLabel,
  normalizeEditedContent,
  normalizeMessage,
  statusFromCode,
  toNumber,
  type MediaInfo,
  type MessageType,
  type NormalizedMessage,
} from '../whatsapp/content.js';
import { WaConnection, type ConnectionPhase } from '../whatsapp/connection.js';
import {
  bareJid,
  fallbackNameForJid,
  isGroupJid,
  isIgnoredJid,
  jidToPhone,
  normalizePhoneInput,
  phoneToJid,
  reactionActorJid,
} from '../whatsapp/jid.js';
import { createLogger } from '../util/log.js';

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'success' | 'error';
}

export interface MeInfo {
  id: string;
  name: string;
  phone: string;
  /**
   * Identificador LID de la propia cuenta, o `null` si WhatsApp no lo envió.
   *
   * Hace falta en la UI: los mensajes propios pueden llegar indistintamente con
   * el JID de teléfono o con el LID, y sin ambos la reacción propia no se
   * reconoce como propia.
   */
  lid: string | null;
}

export interface ChatPresence {
  composing: boolean;
  recording: boolean;
  lastSeen?: number;
}

export interface AppSnapshot {
  version: number;
  phase: ConnectionPhase;
  phaseMessage: string;
  qr: string | null;
  pairingCode: string | null;
  me: MeInfo | null;
  chats: ChatView[];
  activeChatJid: string | null;
  activeChat: ChatView | null;
  messages: MessageRecord[];
  /** Nombre visible resuelto para los remitentes de la conversación activa. */
  senderNames: Record<string, string>;
  presences: Record<string, ChatPresence>;
  unreadTotal: number;
  toast: Toast | null;
  historyProgress: number | null;
  /** Bytes ocupados por `cache.db` + `media/`; se recalcula como mucho cada minuto. */
  cacheBytes: number;
}

export interface NotificationInfo {
  chatJid: string;
  title: string;
  preview: string;
}

export interface ControllerDeps {
  paths: AppPaths;
  config: AppConfig;
  logger: Logger;
  db?: Db;
  connection?: WaConnection;
  /** Servicio de medios alternativo (tests). */
  mediaService?: MediaService;
  /** Abre un archivo con el visor del sistema (tests). */
  openExternal?: (absPath: string) => Promise<void>;
}

/** Resultado de intentar abrir el medio de un mensaje. */
export type OpenMediaResult = 'preview' | 'external' | 'none';

export interface AttachmentInput {
  /** Ruta del archivo (admite ~, comillas y rutas arrastradas). */
  path: string;
  caption?: string;
  /** Enviar como "ver una sola vez" (solo imagen, vídeo o audio). */
  viewOnce?: boolean;
}

type AttachmentKind = 'image' | 'video' | 'audio' | 'document';

const ATTACHMENT_LABELS: Record<AttachmentKind, string> = {
  image: 'Foto',
  video: 'Vídeo',
  audio: 'Audio',
  document: 'Documento',
};

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function safeStringify(value: unknown): string | null {
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

/** Texto que se muestra como cita de un mensaje (texto, caption o etiqueta de medio). */
function quotedBodyFor(target: MessageRecord): string {
  if (target.deleted || target.type === 'deleted') return 'Mensaje eliminado';
  return target.body || mediaLabel(target.type) || '…';
}

/** Clasifica un archivo saliente según su mimetype (y nombre como respaldo). */
function attachmentKindFor(mime: string, fileName: string): AttachmentKind {
  const m = mime.toLowerCase();
  if (m.startsWith('image/') && m !== 'image/svg+xml') return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  const ext = fileName.toLowerCase().split('.').pop() ?? '';
  if (['jpg', 'jpeg', 'png', 'webp', 'gif'].includes(ext)) return 'image';
  if (['mp4', '3gp', 'mov', 'webm', 'mkv'].includes(ext)) return 'video';
  if (['mp3', 'ogg', 'opus', 'oga', 'm4a', 'aac', 'wav', 'flac'].includes(ext)) return 'audio';
  return 'document';
}

export class AppController extends EventEmitter<{ notify: [NotificationInfo]; change: [] }> {
  readonly paths: AppPaths;
  readonly config: AppConfig;
  readonly logger: Logger;
  private readonly db: Db;
  private readonly ownsDb: boolean;
  private readonly chats: ChatRepo;
  private readonly messages: MessageRepo;
  private readonly contacts: ContactRepo;
  private readonly aliases: ContactAliasRepo;
  /** Limitador de ráfagas de envío. No es una defensa real, solo evita lo obvio. */
  private readonly rateLimiter: RateLimiter;
  private readonly connection: WaConnection;
  private readonly ownsConnection: boolean;
  private readonly mediaStore: MediaStore;
  private readonly media: MediaService;
  private readonly openExternal: (absPath: string) => Promise<void>;

  private readonly presenceMap = new Map<string, ChatPresence>();
  private readonly groupNameRequests = new Set<string>();
  private activeChatJid: string | null = null;
  private me: MeInfo | null = null;
  private meJid = '';
  private meLid = '';
  private qr: string | null = null;
  private pairingCode: string | null = null;
  private phase: ConnectionPhase = 'connecting';
  private phaseMessage = '';
  private historyProgress: number | null = null;
  private toast: Toast | null = null;
  private toastSeq = 0;
  private toastTimer: NodeJS.Timeout | null = null;
  private lastTypingAt = 0;
  private stopped = false;
  private socket: WASocket | null = null;
  private snapshot: AppSnapshot;
  private version = 0;
  /** Último tamaño medido de la caché y cuándo se midió. */
  private cacheBytes = 0;
  private cacheBytesAt = 0;

  constructor(deps: ControllerDeps) {
    super();
    this.paths = deps.paths;
    this.config = deps.config;
    this.logger = deps.logger;
    this.db = deps.db ?? openDatabase(deps.paths.dbFile);
    this.ownsDb = !deps.db;
    this.chats = new ChatRepo(this.db);
    this.messages = new MessageRepo(this.db);
    this.contacts = new ContactRepo(this.db);
    this.aliases = new ContactAliasRepo(this.db);
    this.rateLimiter = new RateLimiter({ maxPerMinute: this.config.sending.maxPerMinute });

    this.connection =
      deps.connection ??
      new WaConnection({
        authDir: deps.paths.authDir,
        logger: deps.logger,
        onAuthCleared: () => this.onAuthCleared(),
      });
    this.ownsConnection = !deps.connection;

    this.mediaStore = deps.mediaService?.store ?? new MediaStore(deps.paths.home);
    this.media =
      deps.mediaService ??
      new MediaService(this.mediaStore, {
        logger: deps.logger,
        maxDownloadMb: this.config.media.maxDownloadMb,
      });
    this.openExternal = deps.openExternal ?? (async (absPath: string) => void (await open(absPath)));

    this.wireConnection();
    this.snapshot = this.buildSnapshot();
  }

  // ---------------------------------------------------------------- suscripción

  subscribe = (listener: () => void): (() => void) => {
    this.on('change', listener);
    return () => this.off('change', listener);
  };

  getSnapshot = (): AppSnapshot => this.snapshot;

  private refresh(): void {
    if (this.stopped) return;
    this.refreshCacheBytes();
    this.snapshot = this.buildSnapshot();
    this.emit('change');
  }

  /**
   * Mide `cache.db` + `media/` como mucho una vez por minuto.
   *
   * Recorrer `media/` puede ser caro con miles de archivos y `refresh()` se
   * llama en cada mensaje: medir siempre convertiría un refresco barato en una
   * operación de disco. Un minuto de desfase en un aviso de tamaño no importa.
   */
  private refreshCacheBytes(force = false): void {
    const now = Date.now();
    if (!force && now - this.cacheBytesAt < 60_000) return;
    this.cacheBytesAt = now;
    let total = 0;
    try {
      total += statSync(this.paths.dbFile).size;
    } catch {
      /* la caché puede no existir todavía */
    }
    try {
      total += this.mediaStore.totalBytes();
    } catch {
      /* un fallo al medir los medios no debe impedir el refresco */
    }
    this.cacheBytes = total;
  }

  private buildSnapshot(): AppSnapshot {
    const chatRecords = this.chats.list();
    const views = deriveChatViews(
      chatRecords,
      (jid) => this.contactName(jid),
      (jid) => this.nameOf(jid),
    );
    const activeChat = this.activeChatJid ? views.find((c) => c.jid === this.activeChatJid) ?? null : null;
    const activeMessages = this.activeChatJid ? this.messages.listByChat(this.activeChatJid, this.config.historyLimit) : [];
    const senderNames: Record<string, string> = {};
    for (const msg of activeMessages) {
      for (const jid of [msg.senderJid, msg.quoted?.senderJid]) {
        if (jid && !(jid in senderNames)) senderNames[jid] = this.nameOf(jid);
      }
    }
    return {
      version: ++this.version,
      phase: this.phase,
      phaseMessage: this.phaseMessage,
      qr: this.qr,
      pairingCode: this.pairingCode,
      me: this.me,
      chats: views,
      activeChatJid: this.activeChatJid,
      activeChat,
      messages: activeMessages,
      senderNames,
      presences: Object.fromEntries(this.presenceMap),
      unreadTotal: totalUnread(chatRecords),
      toast: this.toast,
      historyProgress: this.historyProgress,
      cacheBytes: this.cacheBytes,
    };
  }

  // ---------------------------------------------------------------- ciclo de vida

  /**
   * Inicia la conexión. Si se pasa `pairPhone`, solicita el código de
   * emparejamiento por teléfono en cuanto el socket está listo.
   */
  async start(pairPhone?: string): Promise<void> {
    // Primera medida del tamaño de la caché, antes de cualquier refresco.
    this.refreshCacheBytes(true);
    // Aviso (no bloqueante) si la carpeta de datos es legible por otros usuarios.
    const warning = permissionsWarning(this.paths);
    if (warning) {
      this.logger.warn({ home: this.paths.home }, warning);
      this.showToast(warning, 'error');
    }
    if (pairPhone) await this.connection.pairWithPhone(pairPhone);
    else await this.connection.start();
    this.refresh();
  }

  async shutdown(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    try {
      if (this.ownsConnection) await this.connection.close();
    } catch (err) {
      this.logger.debug({ err }, 'Error cerrando conexión');
    }
    try {
      if (this.ownsDb) this.db.close();
    } catch (err) {
      this.logger.debug({ err }, 'Error cerrando base de datos');
    }
  }

  async retryConnection(): Promise<void> {
    this.toast = null;
    await this.connection.retry();
    this.refresh();
  }

  async logout(): Promise<void> {
    try {
      await this.connection.logout();
    } catch (err) {
      this.showToast(`No se pudo cerrar la sesión: ${errorMessage(err)}`, 'error');
    }
  }

  private onAuthCleared(): void {
    this.me = null;
    this.meJid = '';
    this.meLid = '';
    this.activeChatJid = null;
    this.presenceMap.clear();
  }

  private wireConnection(): void {
    this.connection.on('socket', (sock) => {
      this.socket = sock;
      this.wireSocket(sock);
    });

    this.connection.on('qr', (qr) => {
      this.qr = qr;
      this.pairingCode = null;
      this.refresh();
    });

    this.connection.on('pairingCode', (code) => {
      this.pairingCode = code;
      this.refresh();
    });

    this.connection.on('phase', (phase, message) => {
      this.phase = phase;
      this.phaseMessage = message ?? '';
      if (phase === 'open') {
        this.qr = null;
        this.pairingCode = null;
      } else if (phase !== 'pairing') {
        this.pairingCode = null;
      }
      if (phase === 'logged_out' || phase === 'waiting_qr') {
        this.me = null;
        this.activeChatJid = null;
        this.presenceMap.clear();
      }
      if (phase === 'logged_out') this.qr = null;
      this.refresh();
    });

    this.connection.on('open', (user) => {
      const sock = this.connection.getSocket();
      const rawUser = (sock?.user ?? user) as
        | { id?: string | null; name?: string | null; phoneNumber?: string | null; lid?: string | null }
        | undefined;
      if (!rawUser?.id) return;
      this.meJid = bareJid(rawUser.id);
      this.meLid = bareJid(rawUser.lid ?? '');
      const phone = jidToPhone(rawUser.phoneNumber ?? '') || jidToPhone(rawUser.id);
      const pushName = rawUser.name && rawUser.name !== '~' ? rawUser.name : '';
      this.me = { id: this.meJid, name: pushName || (phone ? `+${phone}` : fallbackNameForJid(this.meJid)), phone, lid: this.meLid || null };
      this.refresh();
    });
  }

  /**
   * Comprueba el límite de envío y avisa si se alcanzó.
   *
   * Devuelve `true` si se puede enviar. Se llama **antes** de tocar el socket:
   * si el límite está agotado no se molesta a WhatsApp, que es el punto.
   */
  private checkSendAllowed(): boolean {
    const decision = this.rateLimiter.check();
    if (decision.allowed) return true;
    this.logger.warn({ retryAfterMs: decision.retryAfterMs }, 'Envío bloqueado por límite de tasa');
    this.showToast(rateLimitMessage(decision.retryAfterMs, this.rateLimiter.limit), 'error');
    return false;
  }

  private requireSocket(): WASocket | null {
    const sock = this.socket;
    if (!sock || this.phase !== 'open') {
      this.showToast('Sin conexión con WhatsApp. Espera a que se restablezca.', 'error');
      return null;
    }
    return sock;
  }

  private wireSocket(sock: WASocket): void {
    sock.ev.on('contacts.upsert', (list) => this.upsertContacts(list));
    sock.ev.on('contacts.update', (list) => this.upsertContacts(list));
    sock.ev.on('groups.update', (groups) => this.onGroupsUpdate(groups));
    sock.ev.on('chats.upsert', (list) => this.onChatsUpsert(list));
    sock.ev.on('chats.update', (list) => this.onChatsUpdate(list));
    sock.ev.on('chats.delete', (jids) => this.onChatsDelete(jids));
    sock.ev.on('messaging-history.set', (data) => this.onHistory(data));
    sock.ev.on('lid-mapping.update', (mapping) => this.onLidMapping(mapping));
    sock.ev.on('messages.upsert', (ev) => this.onMessagesUpsert(ev.messages, ev.type));
    sock.ev.on('messages.update', (updates) => this.onMessagesUpdate(updates));
    sock.ev.on('messages.delete', (ev) => this.onMessagesDelete(ev));
    sock.ev.on('messages.reaction', (reactions) => this.onReactions(reactions));
    sock.ev.on('presence.update', (ev) => this.onPresence(ev.id, ev.presences));
  }

  // ---------------------------------------------------------------- nombres y contactos

  private upsertContacts(list: Array<Partial<Contact>>): void {
    if (!list.length) return;
    const now = Date.now();
    const tx = this.db.transaction(() => {
      for (const c of list) {
        if (!c) continue;
        const ids = new Set<string>();
        if (c.id) ids.add(bareJid(c.id));
        if (c.phoneNumber) ids.add(bareJid(c.phoneNumber));
        if (c.lid) ids.add(bareJid(c.lid));
        if (ids.size === 0) continue;
        const phone = jidToPhone(c.phoneNumber ?? c.id ?? '') || jidToPhone(c.lid ?? '');
        for (const jid of ids) {
          this.contacts.upsert({
            jid,
            name: c.name ?? null,
            notify: c.notify ?? null,
            phone: phone || null,
            updatedAt: now,
          });
        }
        const pn = bareJid(c.phoneNumber ?? '');
        const lid = bareJid(c.lid ?? '');
        if (pn && lid && pn !== lid) this.aliases.set(lid, pn, 'lid');
      }
    });
    tx();
    this.refresh();
  }

  /**
   * Baileys avisa cuando aprende que un LID y un teléfono son la misma persona.
   * Es la evidencia más limpia que recibimos, así que se registra sin esperar
   * al siguiente historial.
   */
  private onLidMapping(mapping: { lid?: string; pn?: string } | null | undefined): void {
    if (!mapping) return;
    const lid = bareJid(mapping.lid ?? '');
    const pn = bareJid(mapping.pn ?? '');
    if (!lid || !pn || lid === pn) return;
    this.aliases.set(lid, pn, 'mapping');
    this.logger.debug({ lid, pn }, 'Alias de identidad aprendido');
    this.refresh();
  }

  private learnPushName(jid: string, pushName: string | undefined): void {
    if (!jid || !pushName || isGroupJid(jid)) return;
    const existing = this.contacts.get(jid);
    if (existing?.name || existing?.notify) return;
    this.contacts.upsert({
      jid,
      name: null,
      notify: pushName,
      phone: jidToPhone(jid) || null,
      updatedAt: Date.now(),
    });
  }

  /**
   * Nombre guardado del contacto (o null).
   *
   * Se resuelve primero el alias: si el chat llegó por LID pero el nombre está
   * guardado bajo el JID de teléfono (o al revés), sin esto la lista mostraría
   * un número en vez del nombre que el usuario ya tiene guardado.
   */
  private contactName(jid: string): string | null {
    if (!jid) return null;
    if (jid === this.meJid || (this.meLid && jid === this.meLid)) return this.me?.name ?? null;
    const c = this.contacts.get(jid) ?? this.contacts.get(this.aliases.resolve(jid));
    const name = c?.name?.trim() || c?.notify?.trim();
    return name || null;
  }

  /** Nombre para mostrar de cualquier JID (contacto, "Tú" o fallback). */
  private nameOf(jid: string): string {
    const bare = bareJid(jid);
    if (!bare) return 'Desconocido';
    if (bare === this.meJid || (this.meLid && bare === this.meLid)) return 'Tú';
    return this.contactName(bare) || fallbackNameForJid(bare);
  }

  // ---------------------------------------------------------------- chats

  private chatInputFromBaileys(c: Partial<Chat>): ChatUpsertInput | null {
    const rawId = c.id ? String(c.id) : '';
    let jid = bareJid(rawId);
    if (!jid || isIgnoredJid(jid)) return null;

    // WhatsApp envía el mismo contacto con dos JIDs diferentes:
    // - JID de teléfono: 5491122334455@s.whatsapp.net
    // - LID: 5491122334455-1234567890@lid
    // bareJid no normaliza entre ellos, así que ON CONFLICT(jid) no detecta
    // duplicados y el mismo contacto aparece dos veces en la lista.
    // Si el JID es un LID, extraemos el número de teléfono del inicio del
    // user part y lo convertimos a JID de teléfono para unificarlos.
    const lidMatch = jid.match(/^(\d+)-\d+@lid$/);
    if (lidMatch) {
      const phoneJid = phoneToJid(lidMatch[1]!);
      if (phoneJid) jid = phoneJid;
    }

    const input: ChatUpsertInput = {
      jid,
      isGroup: isGroupJid(jid),
    };
    if (c.name !== undefined) input.name = c.name ?? null;
    if (c.unreadCount !== undefined && c.unreadCount !== null) input.unread = Math.max(0, toNumber(c.unreadCount));
    if (c.archived !== undefined && c.archived !== null) input.archived = !!c.archived;
    if (c.pinned !== undefined && c.pinned !== null) input.pinned = toNumber(c.pinned) > 0;
    const rawMute = (c as Record<string, unknown>).muteEndTime;
    if (rawMute !== undefined) input.mutedUntil = toNumber(rawMute) || null;
    return input;
  }

  private onChatsUpsert(list: Chat[]): void {
    let changed = false;
    for (const c of list) {
      const input = this.chatInputFromBaileys(c);
      if (!input) continue;
      this.chats.upsert(input);
      changed = true;
    }
    if (changed) this.refresh();
  }

  private onChatsUpdate(list: ChatUpdate[]): void {
    let changed = false;
    for (const c of list) {
      if (!c?.id) continue;
      const input = this.chatInputFromBaileys(c);
      if (!input) continue;
      this.chats.upsert(input);
      changed = true;
    }
    if (changed) this.refresh();
  }

  private onChatsDelete(jids: string[]): void {
    let changed = false;
    for (const raw of jids) {
      const jid = bareJid(raw);
      if (!jid) continue;
      this.chats.remove(jid);
      this.messages.deleteByChat(jid);
      if (this.activeChatJid === jid) this.activeChatJid = null;
      changed = true;
    }
    if (changed) this.refresh();
  }

  private onGroupsUpdate(groups: Array<Partial<GroupMetadata>>): void {
    let changed = false;
    for (const g of groups) {
      if (!g?.id || !g.subject) continue;
      const jid = bareJid(g.id);
      if (isIgnoredJid(jid)) continue;
      this.chats.upsert({ jid, name: g.subject });
      changed = true;
    }
    if (changed) this.refresh();
  }

  private ensureChat(jid: string): void {
    if (this.chats.get(jid)) return;
    const phone = jidToPhone(jid);
    this.chats.upsert({ jid, isGroup: isGroupJid(jid), phone: phone || null });
    if (isGroupJid(jid)) this.fetchGroupName(jid);
  }

  /**
   * Cuando aparece un grupo desconocido (sin nombre en la caché ni en el
   * historial), pide su metadata para mostrar el asunto en lugar del JID.
   */
  private fetchGroupName(jid: string): void {
    const sock = this.socket;
    if (!sock || this.groupNameRequests.has(jid)) return;
    if (typeof (sock as { groupMetadata?: unknown }).groupMetadata !== 'function') return;
    if (this.chats.get(jid)?.name) return;
    this.groupNameRequests.add(jid);
    sock
      .groupMetadata(jid)
      .then((meta) => {
        const subject = meta?.subject?.trim();
        if (subject) {
          this.chats.upsert({ jid, name: subject });
          this.refresh();
        }
      })
      .catch((err) => this.logger.debug({ err, jid }, 'No se pudo obtener la metadata del grupo'))
      .finally(() => this.groupNameRequests.delete(jid));
  }

  /** Recalcula preview y último mensaje del chat a partir de la caché. */
  private refreshChatPreview(jid: string): void {
    const chat = this.chats.get(jid);
    if (!chat) return;
    const last = this.messages.lastByChat(jid);
    if (!last) {
      this.chats.setLastMessage(jid, null, '', '');
      return;
    }
    const isGroup = isGroupJid(jid);
    const preview = buildPreview(last, isGroup, () => (isGroup ? '{sender}' : ''));
    this.chats.setLastMessage(jid, last.timestamp, preview, isGroup && !last.fromMe ? last.senderJid : '');
  }

  // ---------------------------------------------------------------- historial

  private onHistory(data: {
    chats: Chat[];
    contacts: Contact[];
    messages: WAMessage[];
    progress?: number | null;
    lidPnMappings?: Array<{ lid?: string; pn?: string }>;
  }): void {
    if (data.progress !== undefined) this.historyProgress = data.progress ?? null;
    if (data.contacts?.length) {
      const now = Date.now();
      for (const c of data.contacts) {
        const ids = new Set<string>();
        if (c.id) ids.add(bareJid(c.id));
        if (c.phoneNumber) ids.add(bareJid(c.phoneNumber));
        if (c.lid) ids.add(bareJid(c.lid));
        if (ids.size === 0) continue;
        const phone = jidToPhone(c.phoneNumber ?? '') || jidToPhone(c.lid ?? '');
        for (const jid of ids) {
          this.contacts.upsert({ jid, name: c.name ?? null, notify: c.notify ?? null, phone: phone || null, updatedAt: now });
        }
        // La misma persona puede llegar con `lid` y `phoneNumber` en el mismo
        // contacto. Eso es evidencia explícita de equivalencia y es lo único
        // que alimenta los alias: el JID de teléfono manda como canónico.
        const pn = bareJid(c.phoneNumber ?? '');
        const lid = bareJid(c.lid ?? '');
        if (pn && lid && pn !== lid) this.aliases.set(lid, pn, 'lid');
      }
    }

    // Los mapeos pn↔lid que envía el propio Baileys en el historial. Hasta
    // ahora se ignoraban: son la fuente más fiable que tenemos.
    if (data.lidPnMappings?.length) {
      const pairs = data.lidPnMappings
        .map(({ lid, pn }) => ({ jid: bareJid(lid ?? ''), canonicalJid: bareJid(pn ?? '') }))
        .filter((p) => p.jid && p.canonicalJid && p.jid !== p.canonicalJid);
      if (pairs.length) this.aliases.setMany(pairs, 'mapping');
    }

    const touched = new Set<string>();
    const tx = this.db.transaction(() => {
      for (const c of data.chats ?? []) {
        const input = this.chatInputFromBaileys(c);
        if (!input) continue;
        this.chats.upsert(input);
        touched.add(input.jid);
      }
      for (const raw of data.messages ?? []) {
        const inline = extractInlineReaction(raw);
        if (inline) {
          this.applyReaction(inline.targetKey, inline.text, inline.reactorKey ?? raw.key);
          const chatJid = bareJid(inline.targetKey.remoteJid);
          if (chatJid) touched.add(chatJid);
          continue;
        }
        const msg = normalizeMessage(raw, { meJid: this.meJid });
        if (!msg) continue;
        if (!this.chats.get(msg.chatJid)) {
          this.chats.upsert({ jid: msg.chatJid, isGroup: isGroupJid(msg.chatJid), phone: jidToPhone(msg.chatJid) || null });
        }
        this.messages.upsert(msg, { raw: msg.media ? safeStringify(raw) : null });
        touched.add(msg.chatJid);
      }
    });
    tx();

    for (const jid of touched) this.refreshChatPreview(jid);
    if (touched.size > 0 || this.historyProgress !== null) this.refresh();
  }

  // ---------------------------------------------------------------- mensajes entrantes

  private onMessagesUpsert(rawMessages: WAMessage[], type: 'notify' | 'append'): void {
    const live = type === 'notify';
    const touched = new Set<string>();
    let pendingNotification: NotificationInfo | null = null;

    for (const raw of rawMessages) {
      const inline = extractInlineReaction(raw);
      if (inline) {
        const chatJid = bareJid(inline.targetKey.remoteJid);
        if (this.applyReaction(inline.targetKey, inline.text, inline.reactorKey ?? raw.key) && chatJid) touched.add(chatJid);
        continue;
      }

      const msg = normalizeMessage(raw, { meJid: this.meJid });
      if (!msg) continue;

      this.ensureChat(msg.chatJid);
      if (!msg.fromMe) this.learnPushName(msg.chatJid, raw.pushName ?? undefined);
      if (msg.chatJid !== this.meJid) this.learnPushName(msg.senderJid, raw.pushName ?? undefined);
      this.messages.upsert(msg, { raw: msg.media ? safeStringify(raw) : null });
      touched.add(msg.chatJid);

      // Descarga temprana de imágenes/stickers y de los medios "ver una sola vez"
      // (antes de que otro dispositivo los consuma). El historial no se descarga solo.
      if (live && msg.media && !msg.deleted) this.maybeAutoDownload(msg.chatJid, msg.id);

      if (!live) continue;

      if (!msg.fromMe) {
        if (this.activeChatJid === msg.chatJid) {
          this.chats.setUnread(msg.chatJid, 0);
          if (!msg.deleted) this.sendReadReceipts(msg.chatJid, [msg]);
        } else {
          this.chats.addUnread(msg.chatJid, 1);
          if (!msg.deleted) {
            const chat = this.chats.get(msg.chatJid);
            const viewMessage: MessageRecord = {
              ...msg,
              reactions: {},
              raw: null,
              viewOnce: !!msg.media?.viewOnce,
              mediaState: 'none',
              mediaPath: null,
              mediaBytes: null,
              downloadedAt: null,
              viewOnceViewed: false,
            };
            const preview = buildPreview(viewMessage, isGroupJid(msg.chatJid), (jid) => this.nameOf(jid));
            pendingNotification = {
              chatJid: msg.chatJid,
              title: chat ? resolveChatName(chat, (jid) => this.contactName(jid)) : fallbackNameForJid(msg.chatJid),
              preview,
            };
          }
        }
      }
    }

    for (const jid of touched) this.refreshChatPreview(jid);
    if (touched.size > 0) {
      this.refresh();
      if (pendingNotification) this.emit('notify', pendingNotification);
    }
  }

  private onMessagesUpdate(updates: WAMessageUpdate[]): void {
    const touched = new Set<string>();
    for (const item of updates) {
      const rawKey = item?.key;
      const id = rawKey?.id;
      const chatJid = bareJid(rawKey?.remoteJid ?? '');
      if (!id || !chatJid || isIgnoredJid(chatJid)) continue;
      const update = item.update as Record<string, unknown> | undefined;
      if (!update) continue;
      let changed = false;

      const existing = this.messages.get(chatJid, id);

      // Revocación: Baileys emite message: null + messageStubType REVOKE.
      const stubType = update.messageStubType !== undefined ? toNumber(update.messageStubType) : undefined;
      const isRevoke =
        stubType === WAMessageStubType.REVOKE ||
        ('message' in update && (update.message === null || update.message === undefined) && stubType !== undefined);
      if (isRevoke) {
        if (existing && !existing.deleted) {
          this.messages.markDeleted(chatJid, id);
          changed = true;
        }
        touched.add(chatJid);
        continue;
      }

      // Edición: update.message = { editedMessage: { message: <contenido nuevo> } }.
      const updateMessage = update.message as Record<string, any> | null | undefined;
      if (updateMessage && typeof updateMessage === 'object') {
        const tsSec = toNumber(update.messageTimestamp) > 0 ? Math.floor(toNumber(update.messageTimestamp)) : Math.floor(Date.now() / 1000);
        if (updateMessage.editedMessage?.message && existing) {
          const edited = normalizeEditedContent(rawKey, updateMessage.editedMessage.message as proto.IMessage, tsSec, { meJid: this.meJid });
          if (edited) {
            this.messages.applyEdit(edited);
            changed = true;
          }
        } else if (updateMessage.protocolMessage) {
          if (toNumber(updateMessage.protocolMessage.type) === 0 && existing) {
            this.messages.markDeleted(chatJid, id);
            changed = true;
          }
        } else if (updateMessage.conversation !== undefined || updateMessage.extendedTextMessage || updateMessage.imageMessage || updateMessage.videoMessage || updateMessage.audioMessage || updateMessage.documentMessage || updateMessage.stickerMessage || updateMessage.locationMessage || updateMessage.contactMessage) {
          const fake = {
            key: rawKey,
            message: updateMessage as proto.IMessage,
            messageTimestamp: tsSec,
          } as WAMessage;
          const normalized = normalizeMessage(fake, { meJid: this.meJid });
          if (normalized) {
            this.messages.upsert(normalized);
            changed = true;
          }
        }
        if (changed) touched.add(chatJid);
      }

      if (update.status !== undefined && update.status !== null) {
        const next = statusFromCode(update.status);
        if (this.messages.setStatus(chatJid, id, next)) {
          changed = true;
          touched.add(chatJid);
        }
      }
    }
    if (touched.size > 0) {
      for (const jid of touched) this.refreshChatPreview(jid);
      this.refresh();
    }
  }

  private onMessagesDelete(ev: { keys: WAMessageKey[] } | { jid: string; all: true }): void {
    const touched = new Set<string>();
    if ('all' in ev && ev.all) {
      const jid = bareJid(ev.jid);
      if (!jid) return;
      for (const msg of this.messages.listByChat(jid, 10_000)) {
        if (msg.mediaPath) this.mediaStore.remove(msg.mediaPath);
      }
      this.messages.deleteByChat(jid);
      this.chats.setLastMessage(jid, null, '', '');
      this.refresh();
      return;
    }
    const keys = (ev as { keys: WAMessageKey[] }).keys ?? [];
    for (const key of keys) {
      const jid = bareJid(key.remoteJid ?? '');
      if (!key.id || !jid) continue;
      const existing = this.messages.get(jid, key.id);
      if (existing?.mediaPath) this.mediaStore.remove(existing.mediaPath);
      this.messages.delete(jid, key.id);
      touched.add(jid);
    }
    if (touched.size > 0) {
      for (const jid of touched) this.refreshChatPreview(jid);
      this.refresh();
    }
  }

  private onReactions(list: Array<{ key: WAMessageKey; reaction: proto.IReaction }>): void {
    const touched = new Set<string>();
    for (const item of list ?? []) {
      if (!item?.key) continue;
      const chatJid = bareJid(item.key.remoteJid ?? '');
      if (!chatJid) continue;
      if (this.applyReaction(item.key, item.reaction?.text ?? '', item.reaction?.key ?? undefined)) touched.add(chatJid);
    }
    if (touched.size > 0) this.refresh();
  }

  /** Aplica una reacción sobre un mensaje de la caché. Devuelve true si existía. */
  private applyReaction(targetKey: WAMessageKey, text: string, reactorKey: WAMessageKey | null | undefined): boolean {
    const chatJid = bareJid(targetKey.remoteJid ?? '');
    const id = targetKey.id;
    if (!chatJid || !id || isIgnoredJid(chatJid)) return false;
    const msg = this.messages.get(chatJid, id);
    if (!msg) return false;
    const actor = reactionActorJid(reactorKey ?? undefined, this.meJid);
    const reactions = { ...msg.reactions };
    if (text) reactions[actor] = text;
    else delete reactions[actor];
    this.messages.setReactions(chatJid, id, reactions);
    return true;
  }

  private onPresence(id: string, presences: { [participant: string]: { lastKnownPresence?: string; lastSeen?: number } }): void {
    const chatJid = bareJid(id);
    if (!chatJid) return;
    const values = Object.values(presences ?? {});
    const composing = values.some((p) => p.lastKnownPresence === 'composing');
    const recording = values.some((p) => p.lastKnownPresence === 'recording');
    const lastSeen = values.find((p) => typeof p.lastSeen === 'number')?.lastSeen;
    if (!composing && !recording && lastSeen === undefined) {
      this.presenceMap.delete(chatJid);
    } else {
      this.presenceMap.set(chatJid, { composing, recording, lastSeen });
    }
    if (this.activeChatJid === chatJid) this.refresh();
  }

  // ---------------------------------------------------------------- acciones de UI

  showToast(text: string, kind: Toast['kind'] = 'info'): void {
    if (this.stopped) return;
    const id = ++this.toastSeq;
    this.toast = { id, text, kind };
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      if (this.toast?.id === id) {
        this.toast = null;
        this.refresh();
      }
    }, 4500);
    this.toastTimer.unref?.();
    this.refresh();
  }

  dismissToast(): void {
    if (!this.toast) return;
    this.toast = null;
    this.refresh();
  }

  openChat(jid: string): void {
    const bare = bareJid(jid);
    if (!bare) return;
    this.ensureChat(bare);
    this.activeChatJid = bare;
    this.chats.setUnread(bare, 0);
    this.presenceMap.delete(bare);
    this.lastTypingAt = 0;

    const sock = this.socket;
    if (sock && this.phase === 'open') {
      sock.presenceSubscribe(bare).catch((err) => this.logger.debug({ err }, 'presenceSubscribe falló'));
      // Los mensajes "ver una sola vez" no se marcan como leídos en bloque:
      // su acuse (read/viewed) se envía solo cuando el usuario abre el medio.
      const incoming = this.messages
        .listByChat(bare, 60)
        .filter((m) => !m.fromMe && !m.deleted && !m.viewOnce)
        .slice(-25);
      if (incoming.length > 0) {
        sock
          .readMessages(incoming.map((m) => this.messageKeyFor(bare, m)))
          .catch((err) => this.logger.debug({ err }, 'readMessages falló'));
      }
    }
    this.refresh();
  }

  closeChat(): void {
    const previous = this.activeChatJid;
    this.activeChatJid = null;
    if (previous) {
      const sock = this.socket;
      if (sock && this.phase === 'open') {
        sock.sendPresenceUpdate('paused', previous).catch(() => undefined);
      }
    }
    this.refresh();
  }

  private messageKeyFor(chatJid: string, msg: { id: string; fromMe: boolean; senderJid: string }): WAMessageKey {
    const key: WAMessageKey = {
      remoteJid: chatJid,
      fromMe: msg.fromMe,
      id: msg.id,
    };
    if (isGroupJid(chatJid)) {
      key.participant = msg.fromMe ? this.meJid : msg.senderJid;
    }
    return key;
  }

  private sendReadReceipts(chatJid: string, msgs: Array<{ id: string; fromMe: boolean; senderJid: string }>): void {
    const sock = this.socket;
    if (!sock || this.phase !== 'open') return;
    const keys = msgs.filter((m) => !m.fromMe).map((m) => ({ remoteJid: chatJid, fromMe: false, id: m.id, ...(isGroupJid(chatJid) ? { participant: m.senderJid } : {}) }));
    if (keys.length === 0) return;
    sock.readMessages(keys).catch((err) => this.logger.debug({ err }, 'readMessages falló'));
  }

  // ---------------------------------------------------------------- medios

  /**
   * Decide si un mensaje recién recibido se descarga solo:
   * imágenes/stickers según `media.autoDownloadImages`, y medios "ver una sola
   * vez" según `media.viewOnce.downloadOnArrival` (para atraparlos antes de que
   * el teléfono los consuma). El historial sincronizado no se auto-descarga.
   */
  private maybeAutoDownload(chatJid: string, id: string): void {
    const rec = this.messages.get(chatJid, id);
    if (!rec || !rec.raw || !rec.media || rec.deleted) return;
    if (rec.mediaState === 'downloaded' && this.mediaStore.exists(rec.mediaPath)) return;
    if (rec.mediaState === 'pending') return;
    const isVisual = rec.type === 'image' || rec.type === 'sticker';
    // Los medios "ver una sola vez" se rigen por su propio ajuste; el resto de
    // imágenes/stickers por autoDownloadImages.
    const auto = rec.viewOnce ? this.config.media.viewOnce.downloadOnArrival : isVisual && this.config.media.autoDownloadImages;
    if (!auto) return;
    void this.downloadMedia(chatJid, id, { silent: true }).catch((err) => this.logger.debug({ err }, 'Auto-descarga falló'));
  }

  /**
   * Descarga el medio de un mensaje a la caché local (o reutiliza el archivo
   * existente). Actualiza `media_state` en SQLite y devuelve el registro final.
   */
  private async downloadMedia(chatJid: string, id: string, opts: { silent?: boolean } = {}): Promise<MessageRecord | null> {
    const rec = this.messages.get(chatJid, id);
    if (!rec || !rec.media || rec.deleted) {
      if (!opts.silent) this.showToast('Este mensaje no tiene un medio descargable.', 'info');
      return null;
    }
    if (rec.mediaState === 'downloaded' && this.mediaStore.exists(rec.mediaPath)) return rec;
    if (!rec.raw) {
      if (!opts.silent) this.showToast('No se conserva el mensaje original para descargar este medio.', 'error');
      return null;
    }
    if (rec.mediaState !== 'pending') {
      this.messages.setMediaState(chatJid, id, 'pending');
      this.refresh();
    }

    try {
      const result = await this.media.download({
        chatJid,
        messageId: id,
        rawJson: rec.raw,
        media: rec.media,
        type: rec.type,
        sock: this.socket,
      });
      this.messages.setMediaDownloaded(chatJid, id, { path: result.path, bytes: result.bytes });
      const updated = this.messages.get(chatJid, id);
      this.refresh();
      return updated;
    } catch (err) {
      const code = err instanceof MediaDownloadError ? err.code : 'error';
      const message = err instanceof Error ? err.message : 'No se pudo descargar el medio.';
      if (this.messages.get(chatJid, id)) {
        this.messages.setMediaState(chatJid, id, code === 'missing' ? 'missing' : 'error', { clearPath: true });
      }
      this.refresh();
      if (!opts.silent) this.showToast(message, 'error');
      return null;
    }
  }

  /** Envía el acuse `viewed` de un mensaje "ver una sola vez". */
  private async sendViewedReceipt(chatJid: string, rec: MessageRecord): Promise<boolean> {
    const sock = this.socket;
    if (!sock || this.phase !== 'open') return false;
    try {
      const participant = isGroupJid(chatJid) ? rec.senderJid : undefined;
      // Baileys tipa los tipos de recibo conocidos; "viewed" es válido en el protocolo.
      const sendReceipt = sock.sendReceipt.bind(sock) as (jid: string, participant: string | undefined, ids: string[], type: string) => Promise<void>;
      await sendReceipt(chatJid, participant, [rec.id], 'viewed');
      return true;
    } catch (err) {
      this.logger.debug({ err, chatJid, id: rec.id }, 'No se pudo enviar el acuse viewed');
      return false;
    }
  }

  /**
   * Abre el medio de un mensaje del chat activo. Descarga si hace falta.
   * Para imágenes/stickers con vista previa activada devuelve 'preview' (la UI
   * abre el modal); para el resto lo abre con el visor del sistema.
   *
   * En mensajes "ver una sola vez" la copia local se guarda ANTES de enviar el
   * acuse `viewed`, de modo que la foto se puede volver a ver siempre.
   */
  async openMedia(targetId: string): Promise<OpenMediaResult> {
    const chatJid = this.activeChatJid;
    const rec = chatJid ? this.messages.get(chatJid, targetId) : null;
    if (!chatJid || !rec) return 'none';
    if (rec.deleted) {
      this.showToast('El mensaje fue eliminado.', 'info');
      return 'none';
    }
    if (!rec.media) {
      this.showToast('Este mensaje no tiene un medio descargable.', 'info');
      return 'none';
    }

    let current = rec;
    if (!(current.mediaState === 'downloaded' && this.mediaStore.exists(current.mediaPath))) {
      const downloaded = await this.downloadMedia(chatJid, targetId);
      if (!downloaded?.mediaPath) return 'none';
      current = downloaded;
    }

    // Acuse "viewed": una sola vez, después de tener la copia local.
    if (current.viewOnce && !current.viewOnceViewed) {
      let marked = false;
      if (current.fromMe || !this.config.media.viewOnce.markViewed) {
        // Propio o con el acuse desactivado: solo se registra la vista local.
        marked = true;
      } else {
        marked = await this.sendViewedReceipt(chatJid, current);
      }
      if (marked) {
        this.messages.markViewOnceViewed(chatJid, current.id);
        this.refresh();
      }
    }

    const previewable = current.type === 'image' || current.type === 'sticker';
    if (previewable && this.config.media.terminalPreview) return 'preview';
    await this.openMediaExternally(targetId);
    return 'external';
  }

  /** Descarga (si hace falta) y abre el medio con el visor predeterminado del sistema. */
  async openMediaExternally(targetId: string): Promise<boolean> {
    const chatJid = this.activeChatJid;
    const rec = chatJid ? this.messages.get(chatJid, targetId) : null;
    if (!chatJid || !rec?.media) {
      this.showToast('Este mensaje no tiene un medio descargable.', 'info');
      return false;
    }
    let current = rec;
    if (!(current.mediaState === 'downloaded' && this.mediaStore.exists(current.mediaPath))) {
      const downloaded = await this.downloadMedia(chatJid, targetId);
      if (!downloaded?.mediaPath) return false;
      current = downloaded;
    }
    try {
      await this.openExternal(this.mediaStore.absPath(current.mediaPath!));
      return true;
    } catch (err) {
      this.logger.warn({ err }, 'No se pudo abrir el medio con el visor del sistema');
      this.showToast(`No se pudo abrir con el visor del sistema: ${errorMessage(err)}`, 'error');
      return false;
    }
  }

  /** Lee un archivo de la caché local para la vista previa de la TUI. */
  readMedia(relativePath: string | null | undefined): Buffer | null {
    try {
      if (!relativePath || !this.mediaStore.exists(relativePath)) return null;
      return this.mediaStore.read(relativePath);
    } catch (err) {
      this.logger.debug({ err, relativePath }, 'No se pudo leer el medio de la caché');
      return null;
    }
  }

  /**
   * Envía un archivo del equipo al chat activo (imagen, vídeo, audio o
   * documento). Guarda una copia local para poder volver a verlo sin descargar.
   */
  async sendAttachment(input: AttachmentInput, quotedId?: string | null): Promise<boolean> {
    const chatJid = this.activeChatJid;
    if (!chatJid) return false;
    const sock = this.requireSocket();
    if (!sock) return false;

    let absPath = cleanUserPath(input.path, homedir());
    if (!absPath) {
      this.showToast('Escribe la ruta de un archivo para adjuntar.', 'error');
      return false;
    }
    if (!isAbsolute(absPath)) absPath = resolve(process.cwd(), absPath);

    let stats: ReturnType<typeof statSync>;
    try {
      stats = statSync(absPath);
    } catch {
      this.showToast('No se encontró el archivo indicado.', 'error');
      return false;
    }
    if (!stats.isFile()) {
      this.showToast('La ruta indicada no es un archivo.', 'error');
      return false;
    }
    if (stats.size > this.config.media.maxUploadMb * 1024 * 1024) {
      this.showToast(`El archivo supera el límite de envío (${this.config.media.maxUploadMb} MB).`, 'error');
      return false;
    }
    let buffer: Buffer;
    try {
      buffer = readFileSync(absPath);
    } catch (err) {
      this.showToast(`No se pudo leer el archivo: ${errorMessage(err)}`, 'error');
      return false;
    }
    if (buffer.length === 0) {
      this.showToast('El archivo está vacío.', 'error');
      return false;
    }

    // La comprobación de cupo va DESPUÉS de validar el archivo a propósito: si
    // falta la ruta o el fichero no existe, el usuario debe ver ese error y no
    // un "límite alcanzado" que lo despiste.
    if (!this.checkSendAllowed()) return false;

    const fileName = basename(absPath);
    const mime = mimeForFile(absPath);
    const kind = attachmentKindFor(mime, fileName);
    const caption = (input.caption ?? '').trim();
    const wantsViewOnce = !!input.viewOnce && kind !== 'document';
    const ptt = kind === 'audio' && /\.(ogg|oga|opus)$/i.test(fileName);
    const mediaType: MessageType = kind === 'image' ? 'image' : kind === 'video' ? 'video' : kind === 'audio' ? (ptt ? 'voice' : 'audio') : 'document';
    const mediaInfo: MediaInfo = {
      mimetype: mime,
      fileLength: buffer.length,
      ...(kind === 'document' ? { fileName } : {}),
      ...(caption ? { caption } : {}),
      ...(wantsViewOnce ? { viewOnce: true } : {}),
    };

    let content: Record<string, unknown>;
    if (kind === 'image') {
      content = { image: buffer, mimetype: mime, ...(caption ? { caption } : {}), ...(wantsViewOnce ? { viewOnce: true } : {}) };
    } else if (kind === 'video') {
      content = { video: buffer, mimetype: mime, ...(caption ? { caption } : {}), ...(wantsViewOnce ? { viewOnce: true } : {}) };
    } else if (kind === 'audio') {
      content = { audio: buffer, mimetype: mime, ptt, ...(wantsViewOnce ? { viewOnce: true } : {}) };
    } else {
      content = { document: buffer, mimetype: mime, fileName, ...(caption ? { caption } : {}) };
    }

    try {
      const quotedTarget = quotedId ? this.messages.get(chatJid, quotedId) ?? null : null;
      const quoted = quotedTarget ? this.buildQuoted(chatJid, quotedTarget) : undefined;
      const sent = await sock.sendMessage(chatJid, content as Parameters<WASocket['sendMessage']>[1], quoted ? { quoted } : undefined);
      if (!sent) {
        this.showToast('WhatsApp no confirmó el envío del archivo.', 'error');
        return false;
      }
      this.rateLimiter.record();
      if (!sent.key?.id) {
        this.showToast('WhatsApp no devolvió el identificador del mensaje.', 'error');
        return false;
      }

      this.ensureChat(chatJid);
      const normalized: NormalizedMessage = normalizeMessage(sent, { meJid: this.meJid }) ?? {
        id: sent.key.id,
        chatJid,
        senderJid: this.meJid,
        fromMe: true,
        type: mediaType,
        body: caption,
        timestamp: Math.floor(Date.now() / 1000),
        status: 'sent',
        quoted: null,
        media: null,
        deleted: false,
        editedAt: null,
      };
      // El eco del servidor suele traer campos en undefined; no deben pisar los locales.
      const serverMedia = Object.fromEntries(Object.entries(normalized.media ?? {}).filter(([, value]) => value !== undefined));
      normalized.media = {
        ...mediaInfo,
        ...serverMedia,
        ...(wantsViewOnce ? { viewOnce: true } : {}),
      };
      if (!normalized.body && caption) normalized.body = caption;
      if (normalized.id !== sent.key.id) normalized.id = sent.key.id;
      // El tipo local manda: el eco del servidor puede no distinguir nota de voz.
      normalized.type = mediaType;
      if (quotedTarget && !normalized.quoted) {
        normalized.quoted = { id: quotedTarget.id, senderJid: quotedTarget.senderJid, body: quotedBodyFor(quotedTarget) };
      }

      this.messages.upsert(normalized, { raw: safeStringify(sent) });
      try {
        const saved = this.media.saveBuffer({
          chatJid,
          messageId: normalized.id,
          buffer,
          media: normalized.media,
          type: normalized.type,
        });
        this.messages.setMediaDownloaded(chatJid, normalized.id, { path: saved.path, bytes: saved.bytes });
      } catch (err) {
        this.logger.warn({ err }, 'No se pudo guardar la copia local del archivo enviado');
      }
      this.refreshChatPreview(chatJid);
      this.refresh();
      const label = ATTACHMENT_LABELS[kind];
      this.showToast(`${label} enviad${kind === 'document' ? 'o' : 'a'}${wantsViewOnce ? ' (una sola vez)' : ''}`, 'success');
      return true;
    } catch (err) {
      this.logger.warn({ err }, 'Error enviando archivo');
      this.showToast(`No se pudo enviar el archivo: ${errorMessage(err)}`, 'error');
      return false;
    }
  }

  /** Envía un mensaje de texto al chat activo. Devuelve true si se envió. */
  async sendText(text: string, quotedId?: string | null): Promise<boolean> {
    const chatJid = this.activeChatJid;
    const body = text.replace(/\s+$/, '');
    if (!chatJid || body.trim() === '') return false;
    const sock = this.requireSocket();
    if (!sock) return false;
    if (!this.checkSendAllowed()) return false;

    try {
      const quotedTarget = quotedId ? this.messages.get(chatJid, quotedId) ?? null : null;
      const quoted = quotedTarget ? this.buildQuoted(chatJid, quotedTarget) : undefined;
      const sent = await sock.sendMessage(chatJid, { text: body }, quoted ? { quoted } : undefined);
      if (!sent) {
        this.showToast('WhatsApp no confirmó el envío del mensaje.', 'error');
        return false;
      }
      // El cupo se consume solo cuando WhatsApp confirmó: un envío que falla no
      // debe gastar cupo, o el usuario vería el límite agotado sin haber enviado.
      this.rateLimiter.record();
      const normalized = normalizeMessage(sent, { meJid: this.meJid });
      if (normalized) {
        // Algunos ecos del servidor no traen contextInfo; conservamos la cita localmente.
        if (quotedTarget && !normalized.quoted) {
          normalized.quoted = {
            id: quotedTarget.id,
            senderJid: quotedTarget.senderJid,
            body: quotedBodyFor(quotedTarget),
          };
        }
        this.messages.upsert(normalized, { raw: normalized.media ? safeStringify(sent) : null });
        this.refreshChatPreview(chatJid);
        this.refresh();
      }
      return true;
    } catch (err) {
      this.logger.warn({ err }, 'Error enviando mensaje');
      this.showToast(`No se pudo enviar: ${errorMessage(err)}`, 'error');
      return false;
    }
  }

  private buildQuoted(chatJid: string, target: MessageRecord): WAMessage {
    return {
      key: this.messageKeyFor(chatJid, target),
      message: { conversation: quotedBodyFor(target) } as proto.IMessage,
      messageTimestamp: target.timestamp,
    } as WAMessage;
  }

  /** Reacciona (o quita la reacción si `emoji` es vacío) a un mensaje del chat activo. */
  async react(targetId: string, emoji: string): Promise<boolean> {
    const chatJid = this.activeChatJid;
    const msg = chatJid ? this.messages.get(chatJid, targetId) : null;
    if (!chatJid || !msg) return false;
    const sock = this.requireSocket();
    if (!sock) return false;
    if (!this.checkSendAllowed()) return false;
    try {
      const key = this.messageKeyFor(chatJid, msg);
      await sock.sendMessage(chatJid, { react: { text: emoji, key } });
      this.rateLimiter.record();
      const actor = this.meJid || 'me';
      const reactions = { ...msg.reactions };
      // Se localiza la reacción propia por cualquiera de los JID con los que
      // WhatsApp identifica a esta cuenta; buscar solo uno dejaba reacciones
      // huérfanas al quitar el emoji.
      const previos = ownReactionJids(this.meJid, this.meLid);
      const mine = Object.keys(reactions).find((jid) => previos.includes(jid));
      if (!emoji) {
        if (mine) delete reactions[mine];
      } else {
        // Una sola reacción por autor: reemplaza la anterior. Si la anterior
        // estaba bajo otro JID propio, se borra para no dejar dos.
        if (mine && mine !== actor) delete reactions[mine];
        reactions[actor] = emoji;
      }
      this.messages.setReactions(chatJid, targetId, reactions);
      this.refresh();
      return true;
    } catch (err) {
      this.logger.warn({ err }, 'Error enviando reacción');
      this.showToast(`No se pudo reaccionar: ${errorMessage(err)}`, 'error');
      return false;
    }
  }

  /** Edita un mensaje propio de texto. */
  async editMessage(targetId: string, newText: string): Promise<boolean> {
    const chatJid = this.activeChatJid;
    const msg = chatJid ? this.messages.get(chatJid, targetId) : null;
    const body = newText.trim();
    if (!chatJid || !msg || !body) return false;
    if (!msg.fromMe) {
      this.showToast('Solo puedes editar mensajes propios.', 'error');
      return false;
    }
    if (msg.type !== 'text' || msg.deleted) {
      this.showToast('Solo se pueden editar mensajes de texto.', 'error');
      return false;
    }
    if (body === msg.body) return true;
    const sock = this.requireSocket();
    if (!sock) return false;
    if (!this.checkSendAllowed()) return false;
    try {
      const key = this.messageKeyFor(chatJid, msg);
      await sock.sendMessage(chatJid, { text: body, edit: key });
      this.rateLimiter.record();
      const nowSec = Math.floor(Date.now() / 1000);
      const edited = normalizeEditedContent(key, { conversation: body } as proto.IMessage, nowSec, { meJid: this.meJid });
      if (edited) this.messages.applyEdit(edited);
      this.refreshChatPreview(chatJid);
      this.refresh();
      this.showToast('Mensaje editado', 'success');
      return true;
    } catch (err) {
      this.logger.warn({ err }, 'Error editando mensaje');
      this.showToast(`No se pudo editar: ${errorMessage(err)}`, 'error');
      return false;
    }
  }

  /** Elimina para todos un mensaje propio; los ajenos solo se ocultan localmente. */
  async deleteMessage(targetId: string): Promise<boolean> {
    const chatJid = this.activeChatJid;
    const msg = chatJid ? this.messages.get(chatJid, targetId) : null;
    if (!chatJid || !msg) return false;

    if (!msg.fromMe) {
      if (msg.mediaPath) this.mediaStore.remove(msg.mediaPath);
      this.messages.delete(chatJid, targetId);
      this.refreshChatPreview(chatJid);
      this.refresh();
      this.showToast('Mensaje oculto solo en este dispositivo.', 'info');
      return true;
    }

    const sock = this.requireSocket();
    if (!sock) return false;
    if (!this.checkSendAllowed()) return false;
    try {
      await sock.sendMessage(chatJid, { delete: this.messageKeyFor(chatJid, msg) });
      this.rateLimiter.record();
      this.messages.markDeleted(chatJid, msg.id);
      if (msg.mediaPath) {
        this.mediaStore.remove(msg.mediaPath);
        this.messages.setMediaState(chatJid, msg.id, 'none', { clearPath: true });
      }
      this.refreshChatPreview(chatJid);
      this.refresh();
      return true;
    } catch (err) {
      this.logger.warn({ err }, 'Error eliminando mensaje');
      this.showToast(`No se pudo eliminar: ${errorMessage(err)}`, 'error');
      return false;
    }
  }

  /** Archiva o desarchiva un chat. */
  async setArchived(jid: string, archived: boolean): Promise<void> {
    const sock = this.requireSocket();
    if (!sock) return;
    try {
      const last = this.messages.lastByChat(jid);
      const lastMessages = last
        ? [{ key: this.messageKeyFor(jid, last), messageTimestamp: last.timestamp }]
        : [];
      await sock.chatModify({ archive: archived, lastMessages }, jid);
      this.chats.setArchived(jid, archived);
      this.refresh();
      this.showToast(archived ? 'Chat archivado' : 'Chat desarchivado', 'success');
    } catch (err) {
      this.logger.warn({ err }, 'Error archivando chat');
      this.showToast(`No se pudo archivar: ${errorMessage(err)}`, 'error');
    }
  }

  /** Abre (o crea) el chat de un número telefónico usando onWhatsApp. */
  async openChatByPhone(input: string): Promise<boolean> {
    const phone = normalizePhoneInput(input);
    if (phone.length < 7) {
      this.showToast('Escribe el número completo con código de país (solo dígitos).', 'error');
      return false;
    }
    const sock = this.requireSocket();
    if (!sock) return false;
    try {
      const [result] = (await sock.onWhatsApp(phone)) ?? [];
      if (!result?.exists || !result.jid) {
        this.showToast(`El número +${phone} no está registrado en WhatsApp.`, 'error');
        return false;
      }
      const jid = bareJid(result.jid);
      const phoneJid = phoneToJid(phone);
      if (phoneJid && jid !== phoneJid) this.contacts.upsert({ jid: phoneJid, name: null, notify: null, phone, updatedAt: Date.now() });
      this.ensureChat(jid);
      this.openChat(jid);
      return true;
    } catch (err) {
      this.logger.warn({ err }, 'Error consultando número en WhatsApp');
      this.showToast(`No se pudo consultar el número: ${errorMessage(err)}`, 'error');
      return false;
    }
  }

  /** Indica "escribiendo…" al chat activo (con throttling). */
  notifyTyping(): void {
    const sock = this.socket;
    const chatJid = this.activeChatJid;
    if (!sock || !chatJid || this.phase !== 'open') return;
    const now = Date.now();
    if (now - this.lastTypingAt < 3000) return;
    this.lastTypingAt = now;
    sock.sendPresenceUpdate('composing', chatJid).catch(() => undefined);
  }

  stopTyping(): void {
    const sock = this.socket;
    const chatJid = this.activeChatJid;
    this.lastTypingAt = 0;
    if (!sock || !chatJid || this.phase !== 'open') return;
    sock.sendPresenceUpdate('paused', chatJid).catch(() => undefined);
  }

  /** Solicita código de emparejamiento por teléfono desde la pantalla de conexión. */
  async requestPairing(rawPhone: string): Promise<void> {
    try {
      await this.connection.requestPairingCode(rawPhone);
    } catch (err) {
      this.logger.warn({ err }, 'No se pudo solicitar el código de emparejamiento');
      this.showToast(`No se pudo obtener el código: ${errorMessage(err)}`, 'error');
    }
  }

  getActivePresence(): ChatPresence | null {
    return this.activeChatJid ? this.presenceMap.get(this.activeChatJid) ?? null : null;
  }
}

export function createControllerFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  profile: string | null = null,
): { controller: AppController; paths: AppPaths; logger: Logger } {
  const paths = resolvePaths(env, profile);
  const config = loadConfig(paths.configFile);
  const logger = createLogger(paths.logFile, env.WA_TERM_DEBUG === '1');
  const controller = new AppController({ paths, config, logger });
  return { controller, paths, logger };
}
