import { describe, expect, it } from 'vitest';
import {
  bareJid,
  fallbackNameForJid,
  isGroupJid,
  isIgnoredJid,
  jidToPhone,
  normalizePhoneInput,
  phoneToJid,
  reactionActorJid,
  senderJidFor,
} from '../src/whatsapp/jid.js';

describe('jid', () => {
  it('normaliza JIDs quitando sufijo de dispositivo', () => {
    expect(bareJid('5491123456789:12@s.whatsapp.net')).toBe('5491123456789@s.whatsapp.net');
    expect(bareJid('12345@lid')).toBe('12345@lid');
    expect(bareJid('120363000000000000@g.us')).toBe('120363000000000000@g.us');
    expect(bareJid(null)).toBe('');
  });

  it('clasifica grupos, usuarios e ignorados', () => {
    expect(isGroupJid('123@g.us')).toBe(true);
    expect(isGroupJid('123@s.whatsapp.net')).toBe(false);
    expect(isIgnoredJid('status@broadcast')).toBe(true);
    expect(isIgnoredJid('123@newsletter')).toBe(true);
    expect(isIgnoredJid('123@broadcast')).toBe(true);
    expect(isIgnoredJid('123@s.whatsapp.net')).toBe(false);
    expect(isIgnoredJid('123@g.us')).toBe(false);
    expect(isIgnoredJid('')).toBe(true);
  });

  it('convierte entre teléfono y JID', () => {
    expect(normalizePhoneInput('+54 9 11 2345-6789')).toBe('5491123456789');
    expect(phoneToJid('+54 9 11 2345-6789')).toBe('5491123456789@s.whatsapp.net');
    expect(phoneToJid('abc')).toBe('');
    expect(jidToPhone('5491123456789:3@s.whatsapp.net')).toBe('5491123456789');
    expect(jidToPhone('12345@lid')).toBe('');
    expect(jidToPhone('123@g.us')).toBe('');
    expect(fallbackNameForJid('5491123456789@s.whatsapp.net')).toBe('+5491123456789');
    expect(fallbackNameForJid('999@lid')).toBe('999');
  });

  it('resuelve el remitente y el autor de reacciones', () => {
    const me = '5491100000000@s.whatsapp.net';
    expect(senderJidFor('120363@g.us', '5491122222222:5@s.whatsapp.net', false, me)).toBe('5491122222222@s.whatsapp.net');
    expect(senderJidFor('120363@g.us', undefined, true, me)).toBe(me);
    expect(senderJidFor('5491133333333@s.whatsapp.net', undefined, false, me)).toBe('5491133333333@s.whatsapp.net');

    expect(reactionActorJid({ fromMe: true }, me)).toBe(me);
    expect(reactionActorJid({ fromMe: false, participant: '5491122222222:1@s.whatsapp.net' }, me)).toBe('5491122222222@s.whatsapp.net');
    expect(reactionActorJid({ fromMe: false, remoteJid: '5491133333333@s.whatsapp.net' }, me)).toBe('5491133333333@s.whatsapp.net');
    expect(reactionActorJid(undefined, me)).toBe(me);
  });
});
