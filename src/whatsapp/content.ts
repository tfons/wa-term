import {
  getContentType,
  normalizeMessageContent,
  proto,
  type WAMessage,
  type WAMessageKey,
} from '@whiskeysockets/baileys';
import { bareJid, isIgnoredJid, senderJidFor } from './jid.js';

export type MessageType =
  | 'text'
  | 'image'
  | 'video'
  | 'audio'
  | 'voice'
  | 'document'
  | 'sticker'
  | 'location'
  | 'contact'
  | 'poll'
  | 'deleted'
  | 'unknown';

export type MessageStatus = 'pending' | 'sent' | 'delivered' | 'read' | 'played' | 'error';

export interface MediaInfo {
  mimetype?: string;
  fileName?: string;
  fileLength?: number;
  seconds?: number;
  width?: number;
  height?: number;
  pageCount?: number;
  caption?: string;
  /** El remitente lo envió como "ver una sola vez". */
  viewOnce?: boolean;
}

export interface QuotedInfo {
  id: string;
  senderJid?: string;
  body: string;
}

/** Mensaje ya normalizado, independiente de la UI y del protocolo. */
export interface NormalizedMessage {
  id: string;
  chatJid: string;
  senderJid: string;
  fromMe: boolean;
  type: MessageType;
  body: string;
  /** Segundos Unix. */
  timestamp: number;
  status: MessageStatus;
  quoted: QuotedInfo | null;
  media: MediaInfo | null;
  deleted: boolean;
  editedAt: number | null;
}

export interface NormalizeOptions {
  /** JID del usuario conectado (para mensajes propios). */
  meJid?: string;
}

// Contenido protobuf con acceso laxo: hay decenas de variantes y solo nos
// interesan unos pocos campos de cada una.
type LooseContent = Record<string, any>;

export function toNumber(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string') {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }
  if (typeof value === 'object') {
    const maybe = value as { toNumber?: () => number; low?: number; high?: number };
    if (typeof maybe.toNumber === 'function') {
      try {
        return maybe.toNumber();
      } catch {
        /* continúa */
      }
    }
  }
  return 0;
}

function timestampToSeconds(value: unknown): number {
  const n = toNumber(value);
  if (!n || n <= 0) return Math.floor(Date.now() / 1000);
  // Algunos orígenes entregan milisegundos.
  return n > 10_000_000_000 ? Math.floor(n / 1000) : Math.floor(n);
}

export function statusFromCode(code: unknown): MessageStatus {
  switch (toNumber(code)) {
    case proto.WebMessageInfo.Status.ERROR:
      return 'error';
    case proto.WebMessageInfo.Status.PENDING:
      return 'pending';
    case proto.WebMessageInfo.Status.SERVER_ACK:
      return 'sent';
    case proto.WebMessageInfo.Status.DELIVERY_ACK:
      return 'delivered';
    case proto.WebMessageInfo.Status.READ:
      return 'read';
    case proto.WebMessageInfo.Status.PLAYED:
      return 'played';
    default:
      return 'sent';
  }
}

const STATUS_RANK: Record<MessageStatus, number> = {
  error: -1,
  pending: 0,
  sent: 1,
  delivered: 2,
  read: 3,
  played: 4,
};

/** Los acuses solo deben avanzar (pending → sent → delivered → read/played). */
export function shouldUpgradeStatus(current: MessageStatus, next: MessageStatus): boolean {
  if (current === next) return false;
  if (next === 'error') return current !== 'read' && current !== 'played' && current !== 'delivered';
  if (current === 'error') return true;
  return STATUS_RANK[next] > STATUS_RANK[current];
}

/**
 * Detecta si un mensaje es de "ver una sola vez". Debe llamarse sobre el
 * contenido ORIGINAL (antes de desenvolver): `normalizeMessageContent` quita
 * los envoltorios viewOnceMessage* y se perdería la marca. También mira el
 * flag interno `viewOnce` y `key.isViewOnce` (respaldo que pone Baileys).
 */
export function isViewOnceContent(message: proto.IMessage | null | undefined, key?: { isViewOnce?: boolean | null } | null): boolean {
  if (key?.isViewOnce) return true;
  if (!message) return false;

  const visit = (content: LooseContent | undefined, depth: number): boolean => {
    if (!content || depth > 6) return false;
    // Envoltorios view-once (v1, v2 y extensión v2).
    if (content.viewOnceMessage || content.viewOnceMessageV2 || content.viewOnceMessageV2Extension) return true;
    // La marca también puede viajar en el flag interno del medio.
    const media = content.imageMessage ?? content.videoMessage ?? content.audioMessage;
    if (media?.viewOnce) return true;
    // Un view-once puede venir dentro de un efímero u otro envoltorio.
    const nested =
      content.ephemeralMessage?.message ??
      content.documentWithCaptionMessage?.message ??
      content.associatedChildMessage?.message ??
      content.editedMessage ??
      undefined;
    return nested ? visit(nested as LooseContent, depth + 1) : false;
  };

  return visit(message as LooseContent, 0);
}

/** Texto legible y corto de cualquier contenido (usado en citas y previews). */
export function describeContent(content: LooseContent | null | undefined): string {
  if (!content) return '';
  const c = content;
  if (typeof c.conversation === 'string') return c.conversation;
  if (c.extendedTextMessage) return c.extendedTextMessage.text ?? '';
  if (c.imageMessage) return c.imageMessage.caption ?? '';
  if (c.videoMessage) return c.videoMessage.caption ?? '';
  if (c.documentMessage) return c.documentMessage.caption || c.documentMessage.fileName || '';
  if (c.audioMessage) return '';
  if (c.stickerMessage) return '';
  if (c.locationMessage) return c.locationMessage.name || c.locationMessage.address || '';
  if (c.contactMessage) return c.contactMessage.displayName ?? '';
  if (c.contactsArrayMessage) return c.contactsArrayMessage.displayName ?? '';
  if (c.pollCreationMessage) return c.pollCreationMessage.name ?? '';
  if (c.pollCreationMessageV2) return c.pollCreationMessageV2.name ?? '';
  if (c.pollCreationMessageV3) return c.pollCreationMessageV3.name ?? '';
  return '';
}

function findContextInfo(content: LooseContent): LooseContent | undefined {
  return (
    content.contextInfo ??
    content.extendedTextMessage?.contextInfo ??
    content.imageMessage?.contextInfo ??
    content.videoMessage?.contextInfo ??
    content.audioMessage?.contextInfo ??
    content.documentMessage?.contextInfo ??
    content.stickerMessage?.contextInfo ??
    content.locationMessage?.contextInfo ??
    content.contactMessage?.contextInfo
  );
}

function extractQuoted(content: LooseContent): QuotedInfo | null {
  const ctx = findContextInfo(content);
  const rawQuoted = ctx?.quotedMessage;
  if (!ctx || !rawQuoted) return null;
  const quotedContent = (normalizeMessageContent(rawQuoted as proto.IMessage) ?? rawQuoted) as LooseContent;
  const body = describeContent(quotedContent);
  const senderJid = bareJid(ctx.participant ?? '');
  return {
    id: typeof ctx.stanzaId === 'string' ? ctx.stanzaId : '',
    senderJid: senderJid || undefined,
    body,
  };
}

function baseFor(
  raw: WAMessage,
  opts: NormalizeOptions,
  timestamp: number,
): Omit<NormalizedMessage, 'type' | 'body' | 'quoted' | 'media' | 'deleted' | 'editedAt'> {
  const key = raw.key;
  const chatJid = bareJid(key.remoteJid);
  const fromMe = !!key.fromMe;
  const meJid = bareJid(opts.meJid ?? '');
  const senderJid = senderJidFor(chatJid, key.participant, fromMe, meJid);
  return {
    id: key.id ?? '',
    chatJid,
    senderJid,
    fromMe,
    timestamp,
    status: fromMe ? statusFromCode(raw.status) : 'read',
  };
}

function extractBody(content: LooseContent, contentType: string | undefined): {
  type: MessageType;
  body: string;
  media: MediaInfo | null;
} {
  const c = content;

  if (typeof c.conversation === 'string') {
    return { type: 'text', body: c.conversation, media: null };
  }
  if (c.extendedTextMessage) {
    const et = c.extendedTextMessage;
    return { type: 'text', body: typeof et.text === 'string' ? et.text : '', media: null };
  }
  if (c.imageMessage) {
    const m = c.imageMessage;
    return {
      type: 'image',
      body: m.caption ?? '',
      media: { mimetype: m.mimetype, caption: m.caption, width: toNumber(m.width) || undefined, height: toNumber(m.height) || undefined, fileLength: toNumber(m.fileLength) || undefined },
    };
  }
  if (c.videoMessage) {
    const m = c.videoMessage;
    return {
      type: 'video',
      body: m.caption ?? '',
      media: { mimetype: m.mimetype, caption: m.caption, seconds: toNumber(m.seconds) || undefined, width: toNumber(m.width) || undefined, height: toNumber(m.height) || undefined, fileLength: toNumber(m.fileLength) || undefined },
    };
  }
  if (c.audioMessage) {
    const m = c.audioMessage;
    return {
      type: m.ptt ? 'voice' : 'audio',
      body: '',
      media: { mimetype: m.mimetype, seconds: toNumber(m.seconds) || undefined, fileLength: toNumber(m.fileLength) || undefined },
    };
  }
  if (c.documentMessage) {
    const m = c.documentMessage;
    return {
      type: 'document',
      body: m.caption ?? '',
      media: { mimetype: m.mimetype, fileName: m.fileName ?? undefined, fileLength: toNumber(m.fileLength) || undefined, pageCount: toNumber(m.pageCount) || undefined, caption: m.caption },
    };
  }
  if (c.stickerMessage) {
    const m = c.stickerMessage;
    return {
      type: 'sticker',
      body: '',
      media: { mimetype: m.mimetype, width: toNumber(m.width) || undefined, height: toNumber(m.height) || undefined },
    };
  }
  if (c.locationMessage) {
    const m = c.locationMessage;
    const coords = `${m.degreesLatitude ?? 0}, ${m.degreesLongitude ?? 0}`;
    return { type: 'location', body: [m.name, m.address, coords].filter(Boolean).join(' · '), media: null };
  }
  if (c.contactMessage) {
    return { type: 'contact', body: c.contactMessage.displayName ?? 'Contacto', media: null };
  }
  if (c.contactsArrayMessage) {
    const contacts = Array.isArray(c.contactsArrayMessage.contacts) ? c.contactsArrayMessage.contacts : [];
    const names = contacts.map((x: LooseContent) => x.displayName).filter(Boolean);
    return { type: 'contact', body: names.join(', ') || c.contactsArrayMessage.displayName || 'Contactos', media: null };
  }
  for (const key of ['pollCreationMessage', 'pollCreationMessageV2', 'pollCreationMessageV3'] as const) {
    if (c[key]) {
      const poll = c[key];
      const options = Array.isArray(poll.options) ? poll.options : [];
      const lines = options.map((o: LooseContent) => `• ${o.optionName ?? ''}`);
      return { type: 'poll', body: [poll.name ?? 'Encuesta', ...lines].join('\n'), media: null };
    }
  }

  // Botones, listas, plantillas e interactivos: extraemos el texto principal.
  for (const key of ['buttonsMessage', 'templateMessage', 'listMessage', 'interactiveMessage'] as const) {
    const msg = c[key];
    if (msg) {
      const text =
        msg.contentText ??
        msg.text ??
        msg.title ??
        msg.description ??
        msg.caption ??
        msg.buttonText?.displayText ??
        msg.footerText ??
        '';
      return { type: 'text', body: String(text), media: null };
    }
  }

  return { type: 'unknown', body: `[Mensaje no soportado${contentType ? `: ${contentType}` : ''}]`, media: null };
}

/**
 * Convierte un WAMessage de Baileys en un mensaje normalizado para la caché.
 * Devuelve null para eventos que no son mensajes mostrables (reacciones,
 * protocolo interno, chats ignorados o contenidos vacíos).
 */
export function normalizeMessage(raw: WAMessage | null | undefined, opts: NormalizeOptions = {}): NormalizedMessage | null {
  if (!raw?.key?.id || !raw.key.remoteJid) return null;
  const chatJid = bareJid(raw.key.remoteJid);
  if (isIgnoredJid(chatJid)) return null;

  const viewOnce = isViewOnceContent(raw.message as proto.IMessage | undefined, raw.key as { isViewOnce?: boolean | null });
  let content = normalizeMessageContent(raw.message as proto.IMessage | undefined) as LooseContent | undefined;
  if (!content || Object.keys(content).length === 0) return null;

  if (content.reactionMessage || content.encReactionMessage) return null;

  const timestamp = timestampToSeconds(raw.messageTimestamp);
  let editedAt: number | null = null;

  const protocol = content.protocolMessage;
  if (protocol) {
    if (toNumber(protocol.type) === proto.Message.ProtocolMessage.Type.REVOKE) {
      return {
        ...baseFor(raw, opts, timestamp),
        type: 'deleted',
        body: '',
        quoted: null,
        media: null,
        deleted: true,
        editedAt: null,
      };
    }
    if (protocol.editedMessage) {
      content = normalizeMessageContent(protocol.editedMessage as proto.IMessage) as LooseContent | undefined;
      editedAt = timestamp;
      if (!content) return null;
    } else {
      return null;
    }
  }

  if (content.reactionMessage || content.encReactionMessage) return null;

  const contentType = getContentType(content as proto.IMessage);
  const { type, body, media } = extractBody(content, contentType);
  const quoted = extractQuoted(content);

  return {
    ...baseFor(raw, opts, timestamp),
    type,
    body,
    quoted,
    // La marca view-once solo tiene sentido si hay un medio asociado.
    media: media && viewOnce ? { ...media, viewOnce: true } : media,
    deleted: false,
    editedAt,
  };
}

/** Normaliza el contenido de una edición (ya desempaquetado de `editedMessage`). */
export function normalizeEditedContent(
  key: WAMessageKey,
  editedContent: proto.IMessage | null | undefined,
  timestampSec: number,
  opts: NormalizeOptions = {},
): NormalizedMessage | null {
  if (!key.id || !key.remoteJid || !editedContent) return null;
  const chatJid = bareJid(key.remoteJid);
  if (isIgnoredJid(chatJid)) return null;
  const content = (normalizeMessageContent(editedContent) ?? editedContent) as LooseContent;
  const contentType = getContentType(content as proto.IMessage);
  const { type, body, media } = extractBody(content, contentType);
  const fromMe = !!key.fromMe;
  const meJid = bareJid(opts.meJid ?? '');
  return {
    id: key.id,
    chatJid,
    senderJid: senderJidFor(chatJid, key.participant, fromMe, meJid),
    fromMe,
    timestamp: timestampSec,
    status: 'sent',
    type,
    body,
    quoted: extractQuoted(content),
    media,
    deleted: false,
    editedAt: timestampSec,
  };
}

export interface InlineReaction {
  targetKey: WAMessageKey;
  text: string;
  reactorKey: WAMessageKey | undefined;
}

/** Extrae una reacción que llegó como mensaje (útil en sincronización de historial). */
export function extractInlineReaction(raw: WAMessage | null | undefined): InlineReaction | null {
  const content = normalizeMessageContent(raw?.message as proto.IMessage | undefined) as LooseContent | undefined;
  const reaction = content?.reactionMessage;
  if (!reaction?.key?.id || !reaction.key.remoteJid) return null;
  return {
    targetKey: reaction.key as WAMessageKey,
    text: typeof reaction.text === 'string' ? reaction.text : '',
    reactorKey: raw?.key as WAMessageKey | undefined,
  };
}

/** Etiqueta corta de un tipo de mensaje para previews y cuerpo vacío. */
export function mediaLabel(type: MessageType): string {
  switch (type) {
    case 'image':
      return '[Foto]';
    case 'video':
      return '[Video]';
    case 'audio':
      return '[Audio]';
    case 'voice':
      return '[Nota de voz]';
    case 'document':
      return '[Documento]';
    case 'sticker':
      return '[Sticker]';
    case 'location':
      return '[Ubicación]';
    case 'contact':
      return '[Contacto]';
    case 'poll':
      return '[Encuesta]';
    default:
      return '';
  }
}
