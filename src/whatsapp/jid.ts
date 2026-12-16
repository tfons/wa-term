/** Utilidades para JIDs de WhatsApp (sin dependencias de red). */

/** Quita el sufijo de dispositivo (`:12`) del usuario y devuelve `usuario@servidor`. */
export function bareJid(jid: string | null | undefined): string {
  if (!jid) return '';
  const at = jid.indexOf('@');
  if (at < 0) return jid;
  const user = jid.slice(0, at).split(':')[0] ?? '';
  return `${user}${jid.slice(at)}`;
}

export function jidServer(jid: string): string {
  const at = jid.indexOf('@');
  return at < 0 ? '' : jid.slice(at + 1);
}

export function isGroupJid(jid: string | null | undefined): boolean {
  return !!jid && jid.endsWith('@g.us');
}

export function isUserJid(jid: string | null | undefined): boolean {
  if (!jid) return false;
  const server = jidServer(jid);
  return server === 's.whatsapp.net' || server === 'c.us' || server === 'lid';
}

/**
 * Chats que no se muestran en la lista principal: estados, canales (newsletters)
 * y difusiones.
 */
export function isIgnoredJid(jid: string | null | undefined): boolean {
  if (!jid) return true;
  if (jid === 'status@broadcast') return true;
  if (jid.endsWith('@newsletter')) return true;
  const server = jidServer(jid);
  if (server === 'broadcast') return true;
  return false;
}

/** Devuelve el número en dígitos si el JID es de teléfono; '' en caso contrario. */
export function jidToPhone(jid: string | null | undefined): string {
  if (!jid) return '';
  const server = jidServer(jid);
  if (server !== 's.whatsapp.net' && server !== 'c.us') return '';
  const user = bareJid(jid).split('@')[0] ?? '';
  return /^\d+$/.test(user) ? user : '';
}

/** Limpia un número escrito por el usuario: deja solo dígitos. */
export function normalizePhoneInput(input: string): string {
  return String(input ?? '').replace(/\D+/g, '');
}

/** Convierte un número (con código de país) en JID de WhatsApp. */
export function phoneToJid(phone: string): string {
  const digits = normalizePhoneInput(phone);
  if (!digits) return '';
  return `${digits}@s.whatsapp.net`;
}

/**
 * Nombre visible de un JID de usuario cuando no hay contacto:
 * para LIDs muestra el número de LID en lugar de ocultarlo por completo.
 */
export function fallbackNameForJid(jid: string): string {
  const phone = jidToPhone(jid);
  if (phone) return `+${phone}`;
  const user = bareJid(jid).split('@')[0] ?? jid;
  return user || jid;
}

/** JID "principal" de un mensaje: en grupos es el participante, en DM el chat. */
export function senderJidFor(chatJid: string, participant: string | null | undefined, fromMe: boolean, meJid: string): string {
  if (fromMe) return bareJid(meJid) || bareJid(chatJid);
  if (isGroupJid(chatJid)) return bareJid(participant ?? '') || bareJid(chatJid);
  return bareJid(participant ?? '') || bareJid(chatJid);
}

/** Clave de remitente para reacciones: "yo" o el JID del autor. */
export function reactionActorJid(reactionKey: { fromMe?: boolean | null; participant?: string | null; remoteJid?: string | null } | null | undefined, meJid: string): string {
  if (!reactionKey) return bareJid(meJid);
  if (reactionKey.fromMe) return bareJid(reactionKey.participant ?? '') || bareJid(meJid);
  return bareJid(reactionKey.participant ?? reactionKey.remoteJid ?? '') || bareJid(meJid);
}
