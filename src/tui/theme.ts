/** Paleta de la TUI (nombres de color de chalk, disponibles en cualquier terminal). */
export const theme = {
  accent: 'cyan',
  accentSoft: 'cyanBright',
  own: 'green',
  ownSoft: 'greenBright',
  dim: 'gray',
  dimSoft: 'gray',
  error: 'red',
  success: 'green',
  warning: 'yellow',
  brand: 'greenBright',
  border: 'gray',
  borderMuted: 'gray',
  borderActive: 'cyan',
  surface: 'black',
  unread: 'yellow',
  // Colores del rediseño visual (estilo WhatsApp en terminal)
  sidebar: 'black',        // fondo de la barra lateral
  sidebarSelected: 'green', // indicador de chat seleccionado (barra lateral izquierda)
  msgOwn: 'greenBright',   // burbuja de mensaje propio
  msgOther: 'gray',        // burbuja de mensaje ajeno
  msgSender: 'cyan',       // nombre del remitente sobre el mensaje
  badgeUnread: 'green',    // fondo del badge de no leído
  badgeUnreadText: 'black', // texto del badge de no leído
} as const;

export type Tone = 'normal' | 'dim' | 'own' | 'accent' | 'error' | 'success' | 'warning' | 'brand';

export function toneColor(tone: Tone | undefined): string | undefined {
  switch (tone) {
    case 'dim':
      return theme.dim;
    case 'own':
      return theme.own;
    case 'accent':
      return theme.accent;
    case 'error':
      return theme.error;
    case 'success':
      return theme.success;
    case 'warning':
      return theme.warning;
    case 'brand':
      return theme.brand;
    default:
      return undefined;
  }
}
