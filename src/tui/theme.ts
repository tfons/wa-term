/** Paleta de la TUI (nombres de color de chalk, disponibles en cualquier terminal). */
export const theme = {
  accent: 'cyan',
  accentSoft: 'cyanBright',
  own: 'green',
  dim: 'gray',
  error: 'red',
  success: 'green',
  warning: 'yellow',
  brand: 'greenBright',
  border: 'gray',
  borderActive: 'cyan',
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
