import sharp from 'sharp';

/** Dimensiones ajustadas dentro de un rectángulo máximo. */
export interface FitSize {
  width: number;
  height: number;
}

/** Tramo horizontal de celdas con el mismo color de frente/fondo. */
export interface ColorRun {
  text: string;
  /** Color superior en formato #rrggbb. */
  fg: string;
  /** Color inferior en formato #rrggbb. */
  bg: string;
}

export interface PreparedPreview {
  /** Columnas de la imagen ajustada. */
  cols: number;
  /** Filas de píxeles de la imagen ajustada. */
  pixelRows: number;
  /** Filas de medios bloques (2 píxeles por fila). */
  halfRows: number;
  /** RGB sin alfa, empaquetado (cols * pixelRows * 3 bytes). */
  rgb: Buffer;
  /** Dimensiones originales de la imagen. */
  sourceWidth: number;
  sourceHeight: number;
}

/**
 * Calcula el tamaño de la imagen preservando el aspecto. `maxWidth` está en
 * columnas y `maxHeight` en filas de píxeles (el doble de filas de terminal).
 */
export function fitImageSize(srcW: number, srcH: number, maxWidth: number, maxHeight: number): FitSize {
  const maxW = Math.max(1, Math.floor(maxWidth));
  const maxH = Math.max(1, Math.floor(maxHeight));
  if (!Number.isFinite(srcW) || !Number.isFinite(srcH) || srcW <= 0 || srcH <= 0) {
    return { width: maxW, height: maxH };
  }
  const scale = Math.min(maxW / srcW, maxH / srcH);
  let width = Math.max(1, Math.round(srcW * scale));
  let height = Math.max(1, Math.round(srcH * scale));
  // Si sobra algún píxel por redondeo, recortamos para no salir del rectángulo.
  width = Math.min(width, maxW);
  height = Math.min(height, maxH);
  if (height === 1 && maxH >= 2) height = 2;
  return { width, height };
}

export function rgbToHex(r: number, g: number, b: number): string {
  const hex = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

/**
 * Convierte píxeles RGB en filas de medios bloques `▀`: el color de frente es
 * el píxel superior y el de fondo el inferior. Agrupa celdas consecutivas con
 * el mismo par de colores para reducir el número de nodos en Ink.
 */
export function pixelsToRuns(rgb: Uint8Array | Buffer, width: number, height: number): ColorRun[][] {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const halfRows = Math.ceil(h / 2);
  const rows: ColorRun[][] = [];
  const data = rgb as Uint8Array;
  const at = (x: number, y: number): [number, number, number] => {
    const i = (y * w + x) * 3;
    return [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0];
  };

  for (let hr = 0; hr < halfRows; hr++) {
    const topY = hr * 2;
    const bottomY = topY + 1;
    const hasBottom = bottomY < h;
    const runs: ColorRun[] = [];
    let current: { fg: string; bg: string; count: number } | null = null;

    for (let x = 0; x < w; x++) {
      const [tr, tg, tb] = at(x, topY);
      const [br, bg, bb] = hasBottom ? at(x, bottomY) : [tr, tg, tb];
      const fg = rgbToHex(tr, tg, tb);
      const bgHex = rgbToHex(br, bg, bb);
      if (current && current.fg === fg && current.bg === bgHex) {
        current.count++;
      } else {
        if (current) runs.push({ text: '▀'.repeat(current.count), fg: current.fg, bg: current.bg });
        current = { fg, bg: bgHex, count: 1 };
      }
    }
    if (current) runs.push({ text: '▀'.repeat(current.count), fg: current.fg, bg: current.bg });
    rows.push(runs);
  }
  return rows;
}

const ASCII_RAMP = ' .:-=+*#%@';

/** Vista previa monocroma por luminancia (respaldo sin color). */
export function pixelsToAsciiRows(rgb: Uint8Array | Buffer, width: number, height: number): string[] {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const data = rgb as Uint8Array;
  const rows: string[] = [];
  for (let y = 0; y < h; y++) {
    let line = '';
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      const r = data[i] ?? 0;
      const g = data[i + 1] ?? 0;
      const b = data[i + 2] ?? 0;
      const luminance = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      const index = Math.min(ASCII_RAMP.length - 1, Math.max(0, Math.round(luminance * (ASCII_RAMP.length - 1))));
      line += ASCII_RAMP[index];
    }
    rows.push(line);
  }
  return rows;
}

/**
 * Decodifica y redimensiona una imagen (respeta la orientación EXIF, usa el
 * primer fotograma si es animada) al tamaño máximo indicado en columnas y
 * filas de terminal.
 */
export async function prepareImagePreview(buffer: Buffer, opts: { maxCols: number; maxRows: number }): Promise<PreparedPreview> {
  const maxCols = Math.max(4, Math.floor(opts.maxCols));
  const maxHalfRows = Math.max(2, Math.floor(opts.maxRows));
  let sourceWidth = 0;
  let sourceHeight = 0;
  try {
    const meta = await sharp(buffer, { animated: false }).metadata();
    sourceWidth = meta.width ?? 0;
    sourceHeight = meta.height ?? 0;
  } catch (err) {
    throw new Error('la imagen no es válida o su formato no está soportado');
  }
  // rotate() sin ángulo aplica la orientación EXIF; si no hay dimensiones, dejamos que sharp decida.
  const rotatedMeta = await sharp(buffer, { animated: false }).rotate().metadata();
  const orientedW = rotatedMeta.width || sourceWidth;
  const orientedH = rotatedMeta.height || sourceHeight;
  const fit = fitImageSize(orientedW, orientedH, maxCols, maxHalfRows * 2);
  const { data, info } = await sharp(buffer, { animated: false })
    .rotate()
    .resize(fit.width, fit.height, { fit: 'fill' })
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    cols: info.width,
    pixelRows: info.height,
    halfRows: Math.ceil(info.height / 2),
    rgb: data,
    sourceWidth: sourceWidth || orientedW,
    sourceHeight: sourceHeight || orientedH,
  };
}
