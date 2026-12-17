import { EventEmitter } from 'node:events';
import { proto, type WAMessage } from '@whiskeysockets/baileys';
import pino from 'pino';

export const silentLogger = pino({ level: 'silent' });

let outgoingSeq = 0;

/** Crea un WAMessage saliente falso a partir del contenido enviado. */
export function makeOutgoing(jid: string, content: Record<string, any>, id?: string): WAMessage {
  const key = {
    id: id ?? `OUT${++outgoingSeq}`,
    remoteJid: jid,
    fromMe: true,
  };
  let message: Record<string, any> = {};
  if (typeof content.text === 'string') message = { conversation: content.text };
  else if (content.image) message = { imageMessage: { caption: content.caption ?? '', mimetype: 'image/jpeg' } };
  else if (content.react) message = { reactionMessage: { text: content.react.text, key: content.react.key } };
  return {
    key,
    message,
    messageTimestamp: Math.floor(Date.now() / 1000),
    status: proto.WebMessageInfo.Status.SERVER_ACK,
  } as unknown as WAMessage;
}

export interface SentItem {
  jid: string;
  content: Record<string, any>;
  options: Record<string, any> | undefined;
}

/** Socket falso con la superficie de WASocket que usa AppController. */
export class FakeSocket {
  ev = new EventEmitter();
  user: { id: string; name?: string; phoneNumber?: string } = {
    id: '5491100000000:2@s.whatsapp.net',
    name: 'Yo',
  };
  sent: SentItem[] = [];
  read: any[][] = [];
  receipts: Array<{ jid: string; participant: string | undefined; ids: string[]; type: string }> = [];
  presence: Array<{ type: string; jid?: string }> = [];
  subscribed: string[] = [];
  modifications: Array<{ mod: Record<string, any>; jid: string }> = [];
  whatsapp = new Map<string, Array<{ exists: boolean; jid?: string }>>();
  /** Permite simular errores o respuestas concretas en sendMessage. */
  sendImpl: ((jid: string, content: Record<string, any>, options?: Record<string, any>) => Promise<WAMessage | undefined> | WAMessage | undefined) | null = null;

  async sendMessage(jid: string, content: Record<string, any>, options?: Record<string, any>): Promise<WAMessage | undefined> {
    this.sent.push({ jid, content, options });
    if (this.sendImpl) return this.sendImpl(jid, content, options);
    return makeOutgoing(jid, content);
  }

  async readMessages(keys: any[]): Promise<void> {
    this.read.push(keys);
  }

  /** Acuses individuales (read, played, viewed...). */
  async sendReceipt(jid: string, participant: string | undefined, ids: string[], type: string): Promise<void> {
    this.receipts.push({ jid, participant, ids, type });
  }

  async presenceSubscribe(jid: string): Promise<void> {
    this.subscribed.push(jid);
  }

  async sendPresenceUpdate(type: string, jid?: string): Promise<void> {
    this.presence.push({ type, jid });
  }

  async chatModify(mod: Record<string, any>, jid: string): Promise<void> {
    this.modifications.push({ mod, jid });
  }

  async onWhatsApp(phone: string): Promise<Array<{ exists: boolean; jid?: string }> | undefined> {
    return this.whatsapp.get(phone) ?? [{ exists: false, jid: undefined }];
  }

  /** Metadata de grupo: sin asunto por defecto para no alterar los nombres en tests. */
  async groupMetadata(jid: string): Promise<{ id: string; subject?: string }> {
    return { id: jid };
  }

  emit(event: string, payload: unknown): void {
    this.ev.emit(event, payload);
  }
}

let msgSeq = 0;

/** Mensaje entrante de texto con valores por defecto razonables. */
export function incomingText(
  chatJid: string,
  body: string,
  opts: { id?: string; ts?: number; participant?: string; pushName?: string; fromMe?: boolean } = {},
): WAMessage {
  return {
    key: {
      id: opts.id ?? `IN${++msgSeq}`,
      remoteJid: chatJid,
      fromMe: opts.fromMe ?? false,
      ...(opts.participant ? { participant: opts.participant } : {}),
    },
    message: { conversation: body },
    messageTimestamp: opts.ts ?? Math.floor(Date.now() / 1000),
    pushName: opts.pushName,
    status: proto.WebMessageInfo.Status.SERVER_ACK,
  } as unknown as WAMessage;
}
