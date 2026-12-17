import { Box, Text } from 'ink';
import { useEffect, useState } from 'react';
import { pixelsToAsciiRows, pixelsToRuns, prepareImagePreview, type PreparedPreview } from './image.js';
import { theme } from './theme.js';

interface Props {
  /** Bytes de la imagen (PNG/JPG/WebP/GIF...). null si no se pudo leer la caché. */
  buffer: Buffer | null;
  maxCols: number;
  maxRows: number;
  /** Si es false se dibuja en modo monocromo ASCII. */
  useColor: boolean;
}

type PreviewState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; preview: PreparedPreview };

/**
 * Vista previa de una imagen en la terminal con medios bloques de color.
 * Se recalcula solo cuando cambia el buffer o el tamaño disponible.
 */
export function ImagePreview({ buffer, maxCols, maxRows, useColor }: Props) {
  const [state, setState] = useState<PreviewState>({ status: 'loading' });

  useEffect(() => {
    let cancelled = false;
    if (!buffer) {
      setState({ status: 'error', message: 'No se pudo leer el archivo de la caché local.' });
      return;
    }
    setState({ status: 'loading' });
    prepareImagePreview(buffer, { maxCols, maxRows })
      .then((preview) => {
        if (!cancelled) setState({ status: 'ready', preview });
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setState({ status: 'error', message: err instanceof Error ? err.message : 'formato no soportado' });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [buffer, maxCols, maxRows]);

  if (state.status === 'loading') {
    return <Text dimColor>Preparando vista previa…</Text>;
  }
  if (state.status === 'error') {
    return (
      <Text color={theme.error} wrap="truncate-end">
        No se pudo generar la vista previa: {state.message}. Pulsa O para abrirla con el visor del sistema.
      </Text>
    );
  }

  const { preview } = state;
  if (!useColor) {
    const rows = pixelsToAsciiRows(preview.rgb, preview.cols, preview.pixelRows);
    return (
      <Box flexDirection="column">
        {rows.map((row, i) => (
          <Text key={i} wrap="truncate-end">
            {row}
          </Text>
        ))}
      </Box>
    );
  }

  const runs = pixelsToRuns(preview.rgb, preview.cols, preview.pixelRows);
  return (
    <Box flexDirection="column" alignItems="flex-start">
      {runs.map((row, i) => (
        <Text key={i} wrap="truncate-end">
          {row.map((run, j) => (
            <Text key={j} color={run.fg} backgroundColor={run.bg}>
              {run.text}
            </Text>
          ))}
        </Text>
      ))}
    </Box>
  );
}
