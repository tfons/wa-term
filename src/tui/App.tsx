import { Box, Text, useApp, useInput, useWindowSize, type Key } from 'ink';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { AppController, AppSnapshot } from '../app/controller.js';
import { filterChatViews, reactionIndexFor, summarizeReactions, type ChatView } from '../store/derive.js';
import type { MessageRecord } from '../store/types.js';
import { formatBytes, formatChatTime, padEndVisible, truncate, truncateKeep, truncateStart, visibleWidth } from '../util/format.js';
import { QUICK_REACTIONS } from './emojis.js';
import { ConnectScreen } from './ConnectScreen.js';
import { ImagePreview } from './ImagePreview.js';
import { renderMessageLines, windowLines, windowStart, initials, type RenderLine } from './render.js';
import { theme, toneColor } from './theme.js';

type Focus = 'sidebar' | 'conversation';

type Overlay =
  | { kind: 'help' }
  | { kind: 'newchat' }
  | { kind: 'image'; targetId: string }
  | { kind: 'attach' }
  | { kind: 'react'; targetId: string }
  | { kind: 'delete'; targetId: string }
  | { kind: 'edit'; targetId: string };

type AttachField = 'path' | 'caption';

/**
 * A partir de este tamaño el pie de la aplicación sugiere podar la caché. Es
 * un umbral alto a propósito: avisar antes de que moleste convierte el aviso en
 * ruido y se deja de leer. 1 GB es donde el usuario ya nota el disco.
 */
const CACHE_WARN_BYTES = 1024 * 1024 * 1024;

const HELP_SECTIONS: Array<{ title: string; entries: Array<[string, string]> }> = [
  {
    title: 'Lista de chats',
    entries: [
      ['↑/↓ o k/j', 'Mover la selección'],
      ['Enter', 'Abrir el chat seleccionado'],
      ['/', 'Buscar chats por nombre o último mensaje'],
      ['c', 'Abrir un chat nuevo escribiendo el número'],
      ['a', 'Archivar / desarchivar el chat seleccionado'],
      ['A', 'Ver chats archivados (o volver a los activos)'],
      ['Tab', 'Pasar a la conversación abierta'],
      ['?', 'Mostrar u ocultar esta ayuda'],
      ['q', 'Salir'],
    ],
  },
  {
    title: 'Conversación',
    entries: [
      ['↑/↓ · PgUp/PgDn', 'Seleccionar un mensaje (más antiguo / más reciente)'],
      ['Enter', 'Enviar el mensaje'],
      ['Alt+Enter o Ctrl+J', 'Insertar un salto de línea'],
      ['Alt+V', 'Ver el medio seleccionado (descarga si hace falta)'],
      ['Alt+A', 'Adjuntar un archivo (foto, vídeo, audio o documento)'],
      ['Alt+R', 'Responder citando el mensaje seleccionado'],
      ['Alt+E', 'Reaccionar al mensaje seleccionado'],
      ['Alt+X', 'Editar un mensaje propio de texto'],
      ['Alt+D', 'Eliminar (para todos si es propio; local si es ajeno)'],
      ['Esc', 'Cancelar cita → limpiar texto → volver a la lista'],
      ['Tab', 'Volver a la lista de chats'],
      ['Ctrl+U', 'Borrar todo el texto escrito'],
    ],
  },
  {
    title: 'Medios',
    entries: [
      ['Alt+V', 'Descarga y abre el medio seleccionado'],
      ['O', 'En la vista previa: abrir con el visor del sistema'],
      ['Esc', 'En la vista previa: cerrar y volver al chat'],
      ['Alt+A → Tab', 'Adjuntar: alternar entre ruta y comentario'],
      ['Alt+A → Alt+S', 'Adjuntar: enviar como "ver una sola vez" (imagen/vídeo/audio)'],
      ['', ''],
      ['', 'Las fotos de una sola vez se guardan en la caché local antes de'],
      ['', 'enviar el acuse "visto", así puedes volver a verlas siempre.'],
    ],
  },
  {
    title: 'General',
    entries: [
      ['Ctrl+C', 'Salir en cualquier momento'],
      ['', ''],
      ['', 'Los mensajes y medios se guardan en una caché local (~/.wa-term).'],
      ['', 'Sesión: las credenciales viven en la carpeta de datos; no las compartas.'],
    ],
  },
];

function fitRow(left: string, right: string, width: number): string {
  const rw = visibleWidth(right);
  const lw = Math.max(0, width - rw - (rw > 0 ? 1 : 0));
  return padEndVisible(truncate(left, lw), lw) + (rw > 0 ? ' ' : '') + right;
}

/**
 * Icono que resume el tipo de chat de un vistazo.
 *
 * El color de la fila no puede cargar con esto: una fila puede estar a la vez
 * seleccionada y con mensajes sin leer, y esos son dos ejes distintos. El icono
 * los separa y el color queda libre para lo que reclama atención ahora.
 */
function chatKindIcon(chat: ChatView): string {
  if (chat.archived) return '🗄';
  if (chat.isGroup) return '👥';
  const jid = chat.jid ?? '';
  // Los canales y las listas de difusión llegan con sufijos propios de Baileys.
  if (jid.includes('@newsletter')) return '📢';
  if (jid.includes('@broadcast')) return '📣';
  return '💬';
}

function stripControl(text: string): string {
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
}

// ------------------------------------------------------------------ subcomponentes

function SearchRow({ search, focused, width }: { search: string; focused: boolean; width: number }) {
  if (!focused && search === '') {
    return <Text dimColor wrap="truncate-end">{truncate('/ Buscar chats…', width)}</Text>;
  }
  const text = truncate(`/ ${search}${focused ? '█' : ''}`, width);
  return (
    <Text color={focused ? theme.accent : undefined} wrap="truncate-end">
      {text}
    </Text>
  );
}

function ChatRow({
  chat,
  selected,
  width,
  nowMs,
}: {
  chat: ChatView;
  selected: boolean;
  width: number;
  nowMs: number;
}) {
  const unread = chat.unread > 0;
  const muted = chat.mutedUntil !== null && chat.mutedUntil * 1000 > nowMs;
  const time = formatChatTime(chat.lastMessageAt, nowMs);

  // Avatar: iniciales del contacto (dos letras mayúsculas). Los grupos usan
  // "GP", los canales "CN", etc. Sirve de ancla visual en la lista.
  const avatar = initials(chat.displayName);

  // Línea 1: avatar + nombre + urgencia. El contador de sin leer va como badge
  // a la derecha del nombre; la hora se queda en la columna más a la derecha.
  const badge = unread ? ` [${chat.unread > 99 ? '99+' : chat.unread}]` : '';
  const flags = [chat.pinned ? '📌' : '', muted ? '🔇' : ''].filter(Boolean).join('');
  const headLeft = `${selected ? '▸' : ' '} ${avatar}  ${chat.displayName}${badge}`;
  const headRight = `${flags}${flags && time ? ' ' : ''}${time}`;

  // Línea 2: de qué va el chat. Sin esto, dos chats con el mismo nombre son
  // indistinguibles hasta abrirlos.
  const preview = chat.lastPreviewText?.trim() ?? '';
  const bodyLeft = `    ${preview || '—'}`;

  // Cuando está seleccionado, toda la fila se invierte (fondo/texto) para que
  // el ojo la localice de un vistazo sin depender solo del color.
  const rowInverse = selected;
  const headColor = selected ? undefined : unread ? theme.unread : theme.brand;
  const bodyColor = selected ? undefined : theme.dim;
  return (
    <>
      <Text
        color={headColor}
        inverse={rowInverse}
        bold={selected || unread}
        wrap="truncate-end"
      >
        {fitRow(headLeft, headRight, width)}
      </Text>
      <Text
        color={bodyColor}
        inverse={rowInverse}
        dimColor={!selected && !rowInverse}
        wrap="truncate-end"
      >
        {truncate(bodyLeft, width)}
      </Text>
    </>
  );
}

function Sidebar({
  chats,
  selectedIndex,
  search,
  searchFocused,
  showArchived,
  width,
  innerHeight,
  nowMs,
}: {
  chats: ChatView[];
  selectedIndex: number;
  search: string;
  searchFocused: boolean;
  showArchived: boolean;
  width: number;
  innerHeight: number;
  nowMs: number;
}) {
  // Cada chat ocupa ahora DOS líneas (nombre + resumen), así que el cálculo de
  // filas visibles tiene que trabajar en "chats que caben", no en líneas de
  // terminal. Si se dejara en líneas, la mitad de la lista quedaría cortada.
  const rowsHeight = Math.max(1, innerHeight - 3); // título + búsqueda + pista
  const listHeight = Math.max(1, Math.floor(rowsHeight / 2));
  const start = windowStart(selectedIndex, chats.length, listHeight);
  const visible = chats.slice(start, start + listHeight);
  const title = showArchived ? `Archivados (${chats.length})` : `Chats (${chats.length})`;

  return (
    <>
      <Text bold color={showArchived ? theme.warning : theme.brand} wrap="truncate-end">
        {truncate(title, width)}
      </Text>
      <SearchRow search={search} focused={searchFocused} width={width} />
      <Box flexDirection="column" height={rowsHeight} overflowY="hidden">
        {visible.length === 0 ? (
          <Text dimColor wrap="truncate-end">
            {truncate(search ? 'Sin resultados.' : showArchived ? 'No hay chats archivados.' : 'Aún no hay chats.', width)}
          </Text>
        ) : (
          visible.map((chat) => (
            <ChatRow key={chat.jid} chat={chat} selected={chat.jid === chats[selectedIndex]?.jid} width={width} nowMs={nowMs} />
          ))
        )}
      </Box>
      <Text dimColor wrap="truncate-end">
        {truncate('c nuevo · / buscar · A archivo · ? ayuda', width)}
      </Text>
    </>
  );
}

function LineView({ line, width, keyIndex }: { line: RenderLine; width: number; keyIndex: number }) {
  let text = line.text;
  let inverse = line.inverse ?? false;
  let bold = line.bold ?? false;
  let color = toneColor(line.tone);

  // Burbuja de mensaje: fondo de color (propia = verde, ajena = gris) con padding
  // interior ya aplicado en render.ts. Los mensajes propios van a la derecha,
  // los ajenos a la izquierda.
  if (line.bubble) {
    const padInner = ' '.repeat(2);
    const padded = `${padInner}${text}${padInner}`;
    const trimmed = truncateKeep(padded, width);
    if (line.align === 'right') {
      text = padded.length >= width ? trimmed : padded.padStart(width);
    } else {
      text = trimmed;
    }
    inverse = true;
    bold = true;
    color = line.bubbleOwn ? theme.msgOwn : theme.msgOther;
  } else if (line.align === 'right') {
    // Línea de cabecera de mensaje propio (hora + acuses): alineada a la derecha.
    text = text.length >= width ? truncateKeep(text, width) : text.padStart(width);
  } else if (line.align === 'center') {
    // Separador de día: centrado.
    const lw = visibleWidth(text);
    const pad = Math.max(0, Math.floor((width - lw) / 2));
    text = ' '.repeat(pad) + text;
  } else {
    text = line.inverse ? padEndVisible(line.text, width) : line.text;
  }

  return (
    <Text
      key={keyIndex}
      color={color}
      bold={bold}
      italic={line.italic}
      inverse={inverse}
      wrap="truncate-end"
    >
      {text}
    </Text>
  );
}

function HelpView({ width, height }: { width: number; height: number }) {
  const lines: RenderLine[] = [];
  lines.push({ text: 'Atajos de teclado', tone: 'accent', bold: true });
  lines.push({ text: '' });
  for (const section of HELP_SECTIONS) {
    lines.push({ text: section.title, tone: 'brand', bold: true });
    for (const [key, desc] of section.entries) {
      if (key === '' && desc === '') {
        lines.push({ text: '' });
        continue;
      }
      if (key === '') {
        lines.push({ text: truncate(`   ${desc}`, width), tone: 'dim' });
      } else {
        const keyCol = padEndVisible(key, 22);
        lines.push({ text: truncate(`  ${keyCol}${desc}`, width) });
      }
    }
    lines.push({ text: '' });
  }
  lines.push({ text: 'Pulsa cualquier tecla para cerrar la ayuda.', tone: 'dim' });
  return (
    <>
      {lines.slice(0, height).map((line, i) => (
        <LineView key={i} line={line} width={width} keyIndex={i} />
      ))}
    </>
  );
}

function WelcomeView({ snapshot, width, height }: { snapshot: AppSnapshot; width: number; height: number }) {
  const lines = useMemo(() => {
    const out: RenderLine[] = [];
    out.push({ text: 'wa-term', tone: 'brand', bold: true });
    out.push({ text: 'Cliente de WhatsApp para la terminal (no oficial)', tone: 'dim' });
    out.push({ text: '' });
    if (snapshot.chats.length === 0) {
      out.push({ text: 'Aún no hay chats en la caché local.' });
      out.push({ text: 'Cuando WhatsApp sincronice tus chats aparecerán en la lista de la izquierda.', tone: 'dim' });
      out.push({ text: 'También puedes abrir un chat nuevo con "c" escribiendo un número.', tone: 'dim' });
    } else {
      out.push({ text: 'Selecciona un chat en la lista y pulsa Enter para abrirlo.', tone: 'dim' });
    }
    out.push({ text: '' });
    out.push({ text: `${snapshot.chats.filter((c) => !c.archived).length} chats activos · ${snapshot.unreadTotal} mensajes sin leer`, tone: 'dim' });
    out.push({ text: '' });
    out.push({ text: 'Atajos rápidos:', bold: true });
    out.push({ text: '  ↑/↓        mover por la lista', tone: 'dim' });
    out.push({ text: '  Enter      abrir chat', tone: 'dim' });
    out.push({ text: '  /          buscar chats', tone: 'dim' });
    out.push({ text: '  c          nuevo chat por número', tone: 'dim' });
    out.push({ text: '  A          ver archivados', tone: 'dim' });
    out.push({ text: '  ?          ayuda completa', tone: 'dim' });
    return out;
  }, [snapshot.chats, snapshot.unreadTotal]);

  return (
    <Box flexDirection="column" height={height} paddingX={1} overflowY="hidden">
      {lines.slice(0, height).map((line, i) => (
        <LineView key={i} line={line} width={Math.max(10, width - 2)} keyIndex={i} />
      ))}
    </Box>
  );
}

function NewChatView({ prompt, width, height }: { prompt: string; width: number; height: number }) {
  const lines = useMemo(() => {
    const out: RenderLine[] = [];
    out.push({ text: 'Nuevo chat', tone: 'accent', bold: true });
    out.push({ text: '' });
    out.push({ text: 'Escribe el número con código de país (solo dígitos):', tone: 'dim' });
    out.push({ text: '' });
    out.push({ text: `  ${prompt || '54911...'}█`, bold: true, tone: 'accent' });
    out.push({ text: '' });
    out.push({ text: 'Ejemplo: 5491123456789 (Argentina) · 34612345678 (España)', tone: 'dim' });
    out.push({ text: '', });
    out.push({ text: 'Enter abrir chat · Esc cancelar', tone: 'dim' });
    return out;
  }, [prompt]);
  return (
    <>
      {lines.slice(0, height).map((line, i) => (
        <LineView key={i} line={line} width={width} keyIndex={i} />
      ))}
    </>
  );
}

// ------------------------------------------------------------------ App

export function App({ controller }: { controller: AppController }) {
  const { columns, rows } = useWindowSize();
  const { exit } = useApp();
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Snapshot del controller: se lee de forma reactiva. Cada vez que el
  // controller emite 'change' (mensaje enviado/recibido, lectura, reacción,
  // edición, etc.) forzamos un re-render para que Ink dibuje la nueva pantalla.
  // useSyncExternalStore no se propaga de forma fiable en Ink, así que usamos
  // useState + useEffect como mecanismo más robusto.
  const [snapshot, setSnapshot] = useState(() => controller.getSnapshot());
  useEffect(() => {
    const unsub = controller.subscribe(() => setSnapshot(controller.getSnapshot()));
    return unsub;
  }, [controller]);

  // El foco inicial siempre es la lista; al abrir un chat el efecto inferior pasa a la conversación.
  const [focus, setFocus] = useState<Focus>('sidebar');
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [search, setSearch] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [sidebarIndex, setSidebarIndex] = useState(0);
  const [showArchived, setShowArchived] = useState(false);
  const [composer, setComposer] = useState('');
  const [quotedId, setQuotedId] = useState<string | null>(null);
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(null);
  const [reactIndex, setReactIndex] = useState(0);
  const [prompt, setPrompt] = useState('');
  // Formulario de adjuntar archivo (Alt+A).
  const [attachPath, setAttachPath] = useState('');
  const [attachCaption, setAttachCaption] = useState('');
  const [attachField, setAttachField] = useState<AttachField>('path');
  const [attachViewOnce, setAttachViewOnce] = useState(false);
  const [attachBusy, setAttachBusy] = useState(false);

  const cols = Math.max(48, columns || 80);
  const totalRows = Math.max(14, rows || 24);

  const visibleChats = useMemo(
    () => filterChatViews(snapshot.chats, { search, showArchived }),
    [snapshot.chats, search, showArchived],
  );
  const safeIndex = visibleChats.length === 0 ? 0 : Math.min(Math.max(0, sidebarIndex), visibleChats.length - 1);
  const selectedChat = visibleChats[safeIndex] ?? null;

  const activeChat = snapshot.activeChat;
  const messages = snapshot.messages;
  const isGroup = !!activeChat?.isGroup;
  const effectiveSelectedId = useMemo(() => {
    if (selectedMessageId && messages.some((m) => m.id === selectedMessageId)) return selectedMessageId;
    return messages.length > 0 ? messages[messages.length - 1]!.id : null;
  }, [messages, selectedMessageId]);
  const selectedMessage: MessageRecord | null = useMemo(
    () => messages.find((m) => m.id === effectiveSelectedId) ?? null,
    [messages, effectiveSelectedId],
  );
  const quotedMessage = useMemo(() => (quotedId ? messages.find((m) => m.id === quotedId) ?? null : null), [messages, quotedId]);

  const colorEnabled =
    process.env.NO_COLOR === undefined &&
    process.env.FORCE_COLOR !== '0' &&
    process.env.TERM !== 'dumb' &&
    process.stdout.isTTY !== false;

  // Registro del mensaje cuya imagen se está previsualizando y sus bytes en caché.
  const imageOverlayRecord = useMemo(
    () => (overlay?.kind === 'image' ? messages.find((m) => m.id === overlay.targetId) ?? null : null),
    [overlay, messages],
  );
  const previewBuffer = useMemo(() => {
    if (!imageOverlayRecord || imageOverlayRecord.mediaState !== 'downloaded' || !imageOverlayRecord.mediaPath) return null;
    return controller.readMedia(imageOverlayRecord.mediaPath);
    // snapshot.version fuerza a releer si el archivo se descargó o cambió.
  }, [controller, imageOverlayRecord?.mediaPath, imageOverlayRecord?.downloadedAt, imageOverlayRecord?.mediaState, snapshot.version]);

  const nameOf = (jid: string): string => {
    if (!jid) return 'Desconocido';
    const me = snapshot.me;
    if (me && jid === me.id) return 'Tú';
    return snapshot.senderNames[jid] ?? fallbackName(jid);
  };

  // ---------------------------------------------------------------- efectos

  useEffect(() => {
    const onNotify = (info: { title: string; preview: string }) => {
      if (controller.config.bell) {
        try {
          process.stdout.write('\x07');
        } catch {
          /* terminal sin soporte */
        }
      }
      if (controller.config.notifications) {
        controller.showToast(`💬 ${info.title}: ${info.preview}`, 'info');
      }
    };
    controller.on('notify', onNotify);
    return () => {
      controller.off('notify', onNotify);
    };
  }, [controller]);

  // Al cambiar de chat: reiniciar estado de la conversación y mover el foco.
  // Al cambiar de chat: reiniciar el estado de la conversación.
  //
  // El foco NO se toca aquí. Este efecto también se dispara al cerrar un chat,
  // al alternar archivados y en cada refresco que cambie de chat activo, así
  // que forzar `conversation` sacaba al usuario de la barra lateral cuando
  // estaba a punto de pulsar `c` (nuevo chat) o navegando entre archivados. La
  // intención legítima —"al abrir un chat, pasa a la conversación"— se aplica
  // en los manejadores de la acción, que son los únicos que saben que el
  // usuario pidió abrir un chat.
  const previousChatRef = useRef<string | null>(snapshot.activeChatJid);
  useEffect(() => {
    if (previousChatRef.current === snapshot.activeChatJid) return;
    previousChatRef.current = snapshot.activeChatJid;
    setComposer('');
    setQuotedId(null);
    setSelectedMessageId(null);
    setOverlay(null);
    setReactIndex(0);
    setPrompt('');
    setAttachPath('');
    setAttachCaption('');
    setAttachField('path');
    setAttachViewOnce(false);
    setAttachBusy(false);
  }, [snapshot.activeChatJid]);

  // Mantener siempre un mensaje seleccionado válido (por defecto el último).
  useEffect(() => {
    if (messages.length === 0) {
      if (selectedMessageId !== null) setSelectedMessageId(null);
      return;
    }
    if (!selectedMessageId || !messages.some((m) => m.id === selectedMessageId)) {
      setSelectedMessageId(messages[messages.length - 1]!.id);
    }
  }, [snapshot.version, messages, selectedMessageId]);

  // Reloj para las horas de la lista (se actualiza cada minuto).
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    timer.unref?.();
    return () => clearInterval(timer);
  }, []);

  // ---------------------------------------------------------------- acciones

  const quit = () => {
    exit();
  };

  const openOverlay = (next: Overlay) => {
    setOverlay(next);
  };

  const submitMessage = () => {
    const text = composer;
    if (!text.trim()) return;
    const quoted = quotedId;
    setComposer('');
    setQuotedId(null);
    setSelectedMessageId(null);
    controller.stopTyping();
    void controller.sendText(text, quoted).then((ok) => {
      if (!ok) {
        setComposer((current) => (current ? current : text));
        setQuotedId((current) => current ?? quoted);
      }
    });
  };

  const moveSelection = (delta: number) => {
    if (messages.length === 0) return;
    const current = messages.findIndex((m) => m.id === effectiveSelectedId);
    const base = current < 0 ? messages.length - 1 : current;
    const next = Math.min(messages.length - 1, Math.max(0, base + delta));
    setSelectedMessageId(messages[next]!.id);
  };

  const startReply = () => {
    const target = selectedMessage ?? messages[messages.length - 1];
    if (target) setQuotedId(target.id);
  };

  const startReact = () => {
    const target = selectedMessage ?? messages[messages.length - 1];
    if (!target) {
      controller.showToast('No hay mensajes para reaccionar.', 'info');
      return;
    }
    const idx = reactionIndexFor(target.reactions, snapshot.me?.id, snapshot.me?.lid, QUICK_REACTIONS);
    setReactIndex(idx);
    openOverlay({ kind: 'react', targetId: target.id });
  };

  const startEdit = () => {
    const target = selectedMessage ?? messages[messages.length - 1];
    if (!target) return;
    if (!target.fromMe || target.deleted || target.type !== 'text') {
      controller.showToast('Solo puedes editar mensajes propios de texto.', 'error');
      return;
    }
    setPrompt(target.body.replace(/\n/g, ' '));
    openOverlay({ kind: 'edit', targetId: target.id });
  };

  const startDelete = () => {
    const target = selectedMessage ?? messages[messages.length - 1];
    if (!target) return;
    openOverlay({ kind: 'delete', targetId: target.id });
  };

  const startAttach = () => {
    setAttachPath('');
    setAttachCaption('');
    setAttachField('path');
    setAttachViewOnce(false);
    setAttachBusy(false);
    openOverlay({ kind: 'attach' });
  };

  const submitAttach = () => {
    if (attachBusy) return;
    if (!attachPath.trim()) {
      controller.showToast('Escribe la ruta de un archivo para adjuntar.', 'error');
      setAttachField('path');
      return;
    }
    const quoted = quotedId;
    setAttachBusy(true);
    void controller
      .sendAttachment({ path: attachPath, caption: attachCaption, viewOnce: attachViewOnce }, quoted)
      .then((ok) => {
        setAttachBusy(false);
        if (ok) {
          setOverlay(null);
          setAttachPath('');
          setAttachCaption('');
          setAttachViewOnce(false);
          setQuotedId(null);
          setSelectedMessageId(null);
        }
      });
  };

  /** Alt+V: descarga (si hace falta) y abre el medio seleccionado. */
  const openSelectedMedia = () => {
    const target = selectedMessage ?? messages[messages.length - 1];
    if (!target) return;
    if (!target.media) {
      controller.showToast('Este mensaje no tiene un medio descargable.', 'info');
      return;
    }
    const targetId = target.id;
    void controller.openMedia(targetId).then((result) => {
      if (result === 'preview') setOverlay({ kind: 'image', targetId });
    });
  };

  // ---------------------------------------------------------------- teclado

  const handleOverlayKey = (input: string, key: Key) => {
    if (!overlay) return;
    switch (overlay.kind) {
      case 'help': {
        setOverlay(null);
        return;
      }
      case 'image': {
        if (key.escape || key.return) {
          setOverlay(null);
          return;
        }
        if (input === 'o' || input === 'O') {
          void controller.openMediaExternally(overlay.targetId);
        }
        return;
      }
      case 'attach': {
        if (attachBusy) return;
        if (key.escape) {
          setOverlay(null);
          return;
        }
        if (key.tab) {
          setAttachField((f) => (f === 'path' ? 'caption' : 'path'));
          return;
        }
        if (key.meta && input.toLowerCase() === 's') {
          setAttachViewOnce((v) => !v);
          return;
        }
        if (key.return) {
          submitAttach();
          return;
        }
        if (key.backspace || key.delete) {
          if (attachField === 'path') setAttachPath((p) => Array.from(p).slice(0, -1).join(''));
          else setAttachCaption((c) => Array.from(c).slice(0, -1).join(''));
          return;
        }
        if (input && !key.ctrl && !key.meta && !key.return && !key.escape && !key.tab && !key.backspace && !key.delete) {
          const clean = stripControl(input);
          if (attachField === 'path') setAttachPath((p) => (p + clean).slice(0, 500));
          else setAttachCaption((c) => (c + clean).slice(0, 1024));
        }
        return;
      }
      case 'react': {
        if (key.escape) {
          setOverlay(null);
          return;
        }
        if (key.leftArrow || input === 'h') {
          setReactIndex((i) => (i - 1 + QUICK_REACTIONS.length) % QUICK_REACTIONS.length);
          return;
        }
        if (key.rightArrow || input === 'l' || key.tab) {
          setReactIndex((i) => (i + 1) % QUICK_REACTIONS.length);
          return;
        }
        if (key.return) {
          const emoji = QUICK_REACTIONS[reactIndex] ?? QUICK_REACTIONS[0];
          const targetId = overlay.targetId;
          setOverlay(null);
          setSelectedMessageId(targetId);
          void controller.react(targetId, emoji);
          return;
        }
        if (input === '0' || input === 'x' || input === 'X') {
          const targetId = overlay.targetId;
          setOverlay(null);
          void controller.react(targetId, '');
          return;
        }
        return;
      }
      case 'delete': {
        if (key.escape || input === 'n' || input === 'N') {
          setOverlay(null);
          return;
        }
        if (key.return || input === 'y' || input === 'Y') {
          const targetId = overlay.targetId;
          setOverlay(null);
          setSelectedMessageId(null);
          void controller.deleteMessage(targetId);
        }
        return;
      }
      case 'edit': {
        if (key.escape) {
          setOverlay(null);
          setPrompt('');
          return;
        }
        if (key.return) {
          const targetId = overlay.targetId;
          const text = prompt;
          setOverlay(null);
          setPrompt('');
          if (text.trim()) void controller.editMessage(targetId, text);
          return;
        }
        if (key.backspace || key.delete) {
          setPrompt((p) => Array.from(p).slice(0, -1).join(''));
          return;
        }
        if (input && !key.ctrl && !key.meta) setPrompt((p) => stripControl(p + input).slice(0, 4000));
        return;
      }
      case 'newchat': {
        if (key.escape) {
          setOverlay(null);
          setPrompt('');
          return;
        }
        if (key.return) {
          const value = prompt;
          void controller.openChatByPhone(value).then((ok) => {
            if (ok) {
              setOverlay(null);
              setPrompt('');
              setFocus('conversation');
            }
          });
          return;
        }
        if (key.backspace || key.delete) {
          setPrompt((p) => p.slice(0, -1));
          return;
        }
        if (/^[\d+\s]+$/.test(input)) setPrompt((p) => (p + input.replace(/\s+/g, '')).slice(0, 20));
        return;
      }
    }
  };

  const handleSearchKey = (input: string, key: Key) => {
    if (key.return) {
      if (selectedChat) {
        setSearchFocused(false);
        controller.openChat(selectedChat.jid);
        setFocus('conversation');
      } else {
        setSearchFocused(false);
      }
      return;
    }
    if (key.escape) {
      setSearch('');
      setSearchFocused(false);
      setSidebarIndex(0);
      return;
    }
    if (key.tab) {
      setSearchFocused(false);
      if (activeChat) setFocus('conversation');
      return;
    }
    if (key.upArrow) {
      setSidebarIndex(Math.max(0, safeIndex - 1));
      return;
    }
    if (key.downArrow) {
      setSidebarIndex(visibleChats.length === 0 ? 0 : Math.min(visibleChats.length - 1, safeIndex + 1));
      return;
    }
    if (key.backspace || key.delete) {
      setSearch((s) => Array.from(s).slice(0, -1).join(''));
      setSidebarIndex(0);
      return;
    }
    if (input && !key.ctrl && !key.meta) {
      setSearch((s) => stripControl(s + input).slice(0, 80));
      setSidebarIndex(0);
    }
  };

  const handleSidebarKey = (input: string, key: Key) => {
    if (key.upArrow || input === 'k') {
      setSidebarIndex(Math.max(0, safeIndex - 1));
      return;
    }
    if (key.downArrow || input === 'j') {
      setSidebarIndex(visibleChats.length === 0 ? 0 : Math.min(visibleChats.length - 1, safeIndex + 1));
      return;
    }
    if (key.pageUp) {
      setSidebarIndex(Math.max(0, safeIndex - 8));
      return;
    }
    if (key.pageDown) {
      setSidebarIndex(visibleChats.length === 0 ? 0 : Math.min(visibleChats.length - 1, safeIndex + 8));
      return;
    }
    if (key.return) {
      if (selectedChat) {
        controller.openChat(selectedChat.jid);
        setFocus('conversation');
      }
      return;
    }
    if (key.tab) {
      if (activeChat) setFocus('conversation');
      return;
    }
    if (key.escape) {
      if (search) {
        setSearch('');
        setSidebarIndex(0);
      } else if (activeChat) {
        controller.closeChat();
      }
      return;
    }
    switch (input) {
      case '/':
        setSearchFocused(true);
        return;
      case 'c':
      case 'C':
        setPrompt('');
        openOverlay({ kind: 'newchat' });
        return;
      case 'a': {
        if (!selectedChat) return;
        void controller.setArchived(selectedChat.jid, !selectedChat.archived).then(() => {
          setSidebarIndex((i) => Math.max(0, Math.min(i, visibleChats.length - 2)));
        });
        return;
      }
      case 'A':
        setShowArchived((v) => !v);
        setSidebarIndex(0);
        return;
      case '?':
        openOverlay({ kind: 'help' });
        return;
      case 'q':
      case 'Q':
        quit();
        return;
      default:
        return;
    }
  };

  const handleConversationKey = (input: string, key: Key) => {
    // La ayuda se comprueba antes que el texto libre, así que `?` la abre y no
    // se inserta el carácter en el compositor.
    if (input === '?' && !key.meta && !key.ctrl) {
      openOverlay({ kind: 'help' });
      return;
    }
    if (key.tab) {
      setFocus('sidebar');
      return;
    }
    if (key.escape) {
      if (quotedId) setQuotedId(null);
      else if (composer !== '') setComposer('');
      else controller.closeChat();
      return;
    }
    if (key.return) {
      if (key.meta || key.ctrl) {
        setComposer((c) => c + '\n');
        return;
      }
      submitMessage();
      return;
    }
    if (key.upArrow) {
      moveSelection(-1);
      return;
    }
    if (key.downArrow) {
      moveSelection(1);
      return;
    }
    if (key.pageUp) {
      moveSelection(-8);
      return;
    }
    if (key.pageDown) {
      moveSelection(8);
      return;
    }
    if (key.backspace || key.delete) {
      setComposer((c) => Array.from(c).slice(0, -1).join(''));
      return;
    }
    if (key.ctrl && input.toLowerCase() === 'u') {
      setComposer('');
      return;
    }
    if (key.meta) {
      const lowered = input.toLowerCase();
      if (lowered === 'r') startReply();
      else if (lowered === 'e') startReact();
      else if (lowered === 'x') startEdit();
      else if (lowered === 'd') startDelete();
      else if (lowered === 'v') openSelectedMedia();
      else if (lowered === 'a') startAttach();
      return;
    }
    if (input && !key.ctrl && !key.return && !key.escape && !key.tab && !key.backspace && !key.delete) {
      setComposer((c) => stripControl(c + input).slice(0, 4000));
      controller.notifyTyping();
    }
  };

  useInput((input, key) => {
    if (overlay) {
      handleOverlayKey(input, key);
      return;
    }
    if (searchFocused) {
      handleSearchKey(input, key);
      return;
    }
    if (focus === 'sidebar') {
      handleSidebarKey(input, key);
      return;
    }
    handleConversationKey(input, key);
  });

  // ---------------------------------------------------------------- render: conexión

  if (snapshot.phase !== 'open') {
    return (
      <ConnectScreen controller={controller} snapshot={snapshot} columns={cols} rows={totalRows} onQuit={quit} />
    );
  }

  // ---------------------------------------------------------------- render: principal

  const sidebarWidth = Math.min(40, Math.max(26, Math.floor(cols * 0.3)));
  const bodyHeight = Math.max(8, totalRows - 2);
  const sidebarInnerW = sidebarWidth - 2;
  const sidebarInnerH = bodyHeight - 2;
  const rightInnerW = Math.max(20, cols - sidebarWidth - 2);
  const rightInnerH = bodyHeight - 2;

  const me = snapshot.me;
  const meLabel = me ? (me.phone ? `${me.name} · +${me.phone}` : me.name) : '';
  const statusLabel = snapshot.phase === 'open' ? '● conectada' : '◌ reconectando…';
  const leftHeader = `wa-term  ·  ${meLabel}`;
  const headerGap = ' '.repeat(Math.max(1, cols - visibleWidth(leftHeader) - visibleWidth(statusLabel)));

  const footerRight = snapshot.unreadTotal > 0 ? `${snapshot.unreadTotal} sin leer` : '';
  let footerLeft: string;
  let footerColor: string | undefined;
  if (snapshot.toast) {
    footerLeft = `${snapshot.toast.kind === 'error' ? '✖' : snapshot.toast.kind === 'success' ? '✔' : 'ℹ'} ${snapshot.toast.text}`;
    footerColor = snapshot.toast.kind === 'error' ? theme.error : snapshot.toast.kind === 'success' ? theme.success : theme.accent;
  } else {
    footerLeft =
      focus === 'conversation' && activeChat
        ? 'Enter enviar · Alt+V ver · Alt+A adjuntar · Alt+R responder · Alt+E reaccionar · Alt+D eliminar · Tab chats'
        : '↑/↓ mover · Enter abrir · / buscar · c nuevo · ? ayuda · q salir';
    // El aviso de caché grande gana a las pistas de atajos: si el disco se está
    // llenando, eso es más urgente que recordar cómo se busca un chat.
    if (snapshot.cacheBytes >= CACHE_WARN_BYTES) {
      footerLeft = `⚠ caché de ${formatBytes(snapshot.cacheBytes)} · poda con "wa-term --prune"`;
      footerColor = theme.warning;
    }
  }

  const promptOverlay = overlay?.kind === 'react' || overlay?.kind === 'delete' || overlay?.kind === 'edit' ? overlay : null;

  const renderRightPanel = () => {
    if (overlay?.kind === 'help') {
      return <HelpView width={rightInnerW} height={rightInnerH} />;
    }
    if (overlay?.kind === 'newchat') {
      return <NewChatView prompt={prompt} width={rightInnerW} height={rightInnerH} />;
    }
    if (overlay?.kind === 'image') {
      const rec = imageOverlayRecord;
      if (!rec) {
        return (
          <>
            <Text bold color={theme.brand} wrap="truncate-end">
              Vista previa
            </Text>
            <Text dimColor wrap="truncate-end">
              {truncate('El medio ya no está disponible en esta conversación.', rightInnerW)}
            </Text>
            <Text dimColor wrap="truncate-end">
              Esc cerrar
            </Text>
          </>
        );
      }
      const who = rec.fromMe ? 'Tú' : nameOf(rec.senderJid);
      const vOnce = rec.viewOnce || !!rec.media?.viewOnce;
      const details = [rec.media?.width && rec.media?.height ? `${rec.media.width}×${rec.media.height}` : '', rec.mediaState === 'downloaded' ? 'guardada' : '']
        .filter(Boolean)
        .join(' · ');
      const title = `${rec.type === 'sticker' ? 'Sticker' : 'Foto'} de ${who}${vOnce ? ' · una sola vez' : ''}${details ? ` · ${details}` : ''}`;
      const previewMaxRows = Math.max(3, rightInnerH - 4);
      return (
        <>
          <Text bold color={vOnce ? theme.warning : theme.brand} wrap="truncate-end">
            {truncate(title, rightInnerW)}
          </Text>
          <Box flexDirection="column" height={previewMaxRows} overflowY="hidden" alignItems="flex-start">
            <ImagePreview buffer={previewBuffer} maxCols={Math.max(8, Math.min(rightInnerW - 1, 84))} maxRows={previewMaxRows} useColor={colorEnabled} />
          </Box>
          <Text wrap="truncate-end">{rec.body ? truncate(rec.body, rightInnerW) : ' '}</Text>
          <Text dimColor wrap="truncate-end">
            {truncate('O abrir en el visor del sistema · Esc cerrar', rightInnerW)}
          </Text>
        </>
      );
    }
    if (overlay?.kind === 'attach') {
      const pathText = attachPath ? truncateStart(attachPath, Math.max(8, rightInnerW - 6), '…') : '~/ruta/al/archivo.jpg';
      const captionText = attachCaption ? truncateStart(attachCaption, Math.max(8, rightInnerW - 6), '…') : '(sin comentario)';
      const cursor = '█';
      return (
        <>
          <Text bold color={theme.accent} wrap="truncate-end">
            {truncate('Adjuntar archivo', rightInnerW)}
          </Text>
          <Text> </Text>
          <Text bold={attachField === 'path'} color={attachField === 'path' ? theme.accent : undefined} wrap="truncate-end">
            {truncate('Ruta del archivo (arrástralo aquí o escríbela, admite ~):', rightInnerW)}
          </Text>
          <Text dimColor={!attachPath} wrap="truncate-end">
            {`> ${pathText}${attachField === 'path' && !attachBusy ? cursor : ''}`}
          </Text>
          <Text> </Text>
          <Text bold={attachField === 'caption'} color={attachField === 'caption' ? theme.accent : undefined} wrap="truncate-end">
            {truncate('Comentario (opcional):', rightInnerW)}
          </Text>
          <Text dimColor={!attachCaption} wrap="truncate-end">
            {`> ${captionText}${attachField === 'caption' && !attachBusy ? cursor : ''}`}
          </Text>
          <Text> </Text>
          <Text color={attachViewOnce ? theme.warning : undefined} wrap="truncate-end">
            {truncate(`[${attachViewOnce ? 'x' : ' '}] Enviar como una sola vez (imagen, vídeo o audio) · Alt+S`, rightInnerW)}
          </Text>
          <Text dimColor wrap="truncate-end">
            {truncate('Tipo detectado automáticamente: imagen, vídeo, audio (ogg/opus = nota de voz) o documento.', rightInnerW)}
          </Text>
          {quotedMessage ? (
            <Text dimColor wrap="truncate-end">
              {truncate(`Se enviará citando: ${quotedMessage.body.replace(/\s+/g, ' ') || '…'}`, rightInnerW)}
            </Text>
          ) : null}
          <Text> </Text>
          <Text color={attachBusy ? theme.accent : undefined} wrap="truncate-end">
            {attachBusy
              ? 'Enviando archivo…'
              : truncate('Tab cambiar campo · Alt+S una sola vez · Enter enviar · Esc cancelar', rightInnerW)}
          </Text>
        </>
      );
    }
    if (!activeChat) {
      return <WelcomeView snapshot={snapshot} width={rightInnerW} height={rightInnerH} />;
    }

    const presence = snapshot.presences[activeChat.jid];
    // Cajas con borde: alto total = líneas de contenido + 2 (un borde arriba y otro abajo).
    const composerHeight = promptOverlay?.kind === 'react' || promptOverlay?.kind === 'delete' ? 4 : promptOverlay ? 3 : quotedMessage ? 4 : 3;
    const composerTotal = composerHeight + 1; // + fila de pista
    const messagesHeight = Math.max(2, rightInnerH - 1 - composerTotal);

    const lines = renderMessageLines(messages, {
      width: rightInnerW,
      isGroup,
      selectedId: effectiveSelectedId,
      nameOf,
      nowMs,
    });
    const visible = windowLines(lines, messagesHeight, effectiveSelectedId);

    let presenceLabel = '';
    if (presence?.composing) presenceLabel = ' · escribiendo…';
    else if (presence?.recording) presenceLabel = ' · grabando audio…';
    const chatAvatar = initials(activeChat.displayName);
    const titleText = fitRow(
      `${chatAvatar}  ${activeChat.displayName}${activeChat.archived ? '  [archivado]' : ''}${activeChat.isGroup ? '  (grupo)' : ''}${presenceLabel}`,
      '',
      rightInnerW,
    );

    const composerDisplay = composer.replace(/\n/g, ' ↵ ');
    const inputWidth = Math.max(8, rightInnerW - 5);

    return (
      <>
        <Text bold color={theme.brand} wrap="truncate-end">
          {titleText}
        </Text>
        <Text dimColor wrap="truncate-end">
          {'─'.repeat(Math.max(1, Math.min(rightInnerW, 40)))}
        </Text>
        <Box flexDirection="column" height={messagesHeight} overflowY="hidden">
          {visible.length === 0 ? (
            <Text dimColor>No hay mensajes en esta conversación. Escribe abajo para iniciar.</Text>
          ) : (
            visible.map((line, i) => <LineView key={i} line={line} width={rightInnerW} keyIndex={i} />)
          )}
        </Box>

        {promptOverlay?.kind === 'react' ? (
          (() => {
            const target = messages.find((m) => m.id === promptOverlay.targetId);
            const preview = target ? targetPreview(target, nameOf, nowMs) : '';
            const picker = QUICK_REACTIONS.map((emoji, i) => (i === reactIndex ? `[${emoji}]` : ` ${emoji} `)).join(' ');
            return (
              <>
                <Box borderStyle="round" borderColor={theme.accent} height={4} width={rightInnerW} flexDirection="column">
                  <Text wrap="truncate-end">{truncate(`Reaccionar a: ${preview}`, rightInnerW - 2)}</Text>
                  <Text wrap="truncate-end">{truncate(picker, rightInnerW - 2)}</Text>
                </Box>
                <Text dimColor wrap="truncate-end">
                  {truncate('←/→ elegir · Enter enviar · 0 quitar mi reacción · Esc cancelar', rightInnerW)}
                </Text>
              </>
            );
          })()
        ) : promptOverlay?.kind === 'delete' ? (
          (() => {
            const target = messages.find((m) => m.id === promptOverlay.targetId);
            const preview = target ? targetPreview(target, nameOf, nowMs) : '';
            const question = target?.fromMe
              ? '¿Eliminar este mensaje para todos?'
              : '¿Ocultar este mensaje solo en este dispositivo?';
            return (
              <>
                <Box borderStyle="round" borderColor={theme.error} height={4} width={rightInnerW} flexDirection="column">
                  <Text bold color={theme.error} wrap="truncate-end">
                    {truncate(question, rightInnerW - 2)}
                  </Text>
                  <Text dimColor wrap="truncate-end">
                    {truncate(preview, rightInnerW - 2)}
                  </Text>
                </Box>
                <Text dimColor wrap="truncate-end">
                  {truncate('Enter o Y confirmar · Esc o N cancelar', rightInnerW)}
                </Text>
              </>
            );
          })()
        ) : promptOverlay?.kind === 'edit' ? (
          <>
            <Box borderStyle="round" borderColor={theme.accent} height={3} width={rightInnerW} flexDirection="column">
              <Text wrap="truncate-end">
                {`> ${truncateStart(prompt, inputWidth, '…') || ' '}█`}
              </Text>
            </Box>
            <Text dimColor wrap="truncate-end">
              {truncate('Editando mensaje · Enter guardar · Esc cancelar', rightInnerW)}
            </Text>
          </>
        ) : (
          <>
            <Text dimColor wrap="truncate-end">
              {'─'.repeat(Math.max(1, Math.min(rightInnerW, 40)))}
            </Text>
            <Box
              borderStyle="round"
              borderColor={focus === 'conversation' ? theme.borderActive : theme.borderMuted}
              height={quotedMessage ? 4 : 3}
              width={rightInnerW}
              flexDirection="column"
            >
              {quotedMessage ? (
                <Text dimColor wrap="truncate-end">
                  {truncate(
                    `↳ Respondiendo a ${nameOf(quotedMessage.senderJid)}: ${quotedMessage.body.replace(/\s+/g, ' ') || '…'}  (Esc cancela)`,
                    rightInnerW - 2,
                  )}
                </Text>
              ) : null}
              {composer === '' ? (
                <Text dimColor wrap="truncate-end">{`> ${focus === 'conversation' ? 'Escribe un mensaje…' : 'Pulsa Tab para escribir…'}`}</Text>
              ) : (
                <Text wrap="truncate-end">{`> ${truncateStart(composerDisplay, inputWidth, '…')}█`}</Text>
              )}
            </Box>
            <Text dimColor wrap="truncate-end">
              {truncate(
                focus === 'conversation'
                  ? 'Enter enviar · Alt+V ver · Alt+A adjuntar · Alt+R responder · Alt+E reaccionar · Tab chats'
                  : 'Pulsa Tab para escribir en este chat',
                rightInnerW,
              )}
            </Text>
          </>
        )}
      </>
    );
  };

  return (
    <Box flexDirection="column" width={cols} height={totalRows}>
      <Box height={1} width={cols}>
        <Text wrap="truncate-end">
          <Text bold color={theme.brand}>
            wa-term
          </Text>
          <Text dimColor>{`  ·  ${meLabel}${headerGap}`}</Text>
          <Text color={theme.success}>{statusLabel}</Text>
        </Text>
      </Box>

      <Box flexDirection="row" height={bodyHeight} width={cols}>
        <Box
          width={sidebarWidth}
          height={bodyHeight}
          borderStyle="round"
          borderColor={focus === 'sidebar' || searchFocused ? theme.borderActive : theme.border}
          flexDirection="column"
          paddingX={0}
        >
          <Box flexDirection="column" height={sidebarInnerH} width={sidebarInnerW} overflowY="hidden">
            <Sidebar
              chats={visibleChats}
              selectedIndex={safeIndex}
              search={search}
              searchFocused={searchFocused}
              showArchived={showArchived}
              width={sidebarInnerW}
              innerHeight={sidebarInnerH}
              nowMs={nowMs}
            />
          </Box>
        </Box>

        <Box
          flexGrow={1}
          height={bodyHeight}
          borderStyle="round"
          borderColor={focus === 'conversation' && !overlay ? theme.borderActive : theme.border}
          flexDirection="column"
          paddingX={0}
        >
          <Box flexDirection="column" height={rightInnerH} width={rightInnerW} overflowY="hidden">
            {renderRightPanel()}
          </Box>
        </Box>
      </Box>

      <Box height={1} width={cols}>
        <Text wrap="truncate-end">
          <Text color={footerColor}>{fitRow(footerLeft, footerRight, cols)}</Text>
        </Text>
      </Box>
    </Box>
  );
}

// ------------------------------------------------------------------ helpers de render

function fallbackName(jid: string): string {
  if (!jid) return 'Desconocido';
  const at = jid.indexOf('@');
  const user = (at >= 0 ? jid.slice(0, at) : jid).split(':')[0] ?? '';
  const server = at >= 0 ? jid.slice(at + 1) : '';
  if (server === 's.whatsapp.net' || server === 'c.us') return user ? `+${user}` : jid;
  if (server === 'g.us') return 'Grupo';
  return user || jid;
}

function targetPreview(msg: MessageRecord, nameOf: (jid: string) => string, _nowMs: number): string {
  const body = msg.deleted || msg.type === 'deleted' ? '[mensaje eliminado]' : msg.body || '…';
  return `${nameOf(msg.senderJid)}: ${body.replace(/\s+/g, ' ')}`;
}
