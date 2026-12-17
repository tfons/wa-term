import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import {
  fitImageSize,
  pixelsToAsciiRows,
  pixelsToRuns,
  prepareImagePreview,
  rgbToHex,
} from '../src/tui/image.js';

describe('fitImageSize', () => {
  it('ajusta preservando el aspecto dentro del rectángulo', () => {
    expect(fitImageSize(200, 100, 80, 20)).toEqual({ width: 40, height: 20 });
    expect(fitImageSize(100, 400, 20, 10)).toEqual({ width: 3, height: 10 });
    expect(fitImageSize(10, 10, 80, 40)).toEqual({ width: 40, height: 40 });
    expect(fitImageSize(4000, 3000, 60, 20)).toEqual({ width: 27, height: 20 });
  });

  it('maneja dimensiones inválidas y mínimos', () => {
    expect(fitImageSize(0, 0, 30, 10)).toEqual({ width: 30, height: 10 });
    // Si el alto calculado es 1 y hay sitio para 2, se fuerza 2 para que el medio bloque se vea.
    expect(fitImageSize(100, 1, 30, 10)).toEqual({ width: 30, height: 2 });
    expect(fitImageSize(1000, 2, 10, 4)).toEqual({ width: 10, height: 2 });
    // Con maxHeight=1 no se puede forzar y se queda en 1.
    expect(fitImageSize(100, 1, 30, 1).height).toBe(1);
    expect(fitImageSize(100, 100, 1, 1)).toEqual({ width: 1, height: 1 });
  });
});

describe('pixelsToRuns', () => {
  it('convierte píxeles en medios bloques agrupando colores consecutivos', () => {
    // 2x2: fila superior roja, inferior azul.
    const rgb = Buffer.from([255, 0, 0, 255, 0, 0, 0, 0, 255, 0, 0, 255]);
    const rows = pixelsToRuns(rgb, 2, 2);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual([{ text: '▀▀', fg: '#ff0000', bg: '#0000ff' }]);

    // 4x1: rojo, rojo, verde, azul → un solo medio bloque con 3 tramos.
    const wide = Buffer.from([255, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255]);
    expect(pixelsToRuns(wide, 4, 1)).toEqual([
      [
        { text: '▀▀', fg: '#ff0000', bg: '#ff0000' },
        { text: '▀', fg: '#00ff00', bg: '#00ff00' },
        { text: '▀', fg: '#0000ff', bg: '#0000ff' },
      ],
    ]);
  });

  it('maneja alturas impares usando el mismo color como fondo', () => {
    // 1x3: rojo, azul, verde.
    const rgb = Buffer.from([255, 0, 0, 0, 0, 255, 0, 255, 0]);
    const rows = pixelsToRuns(rgb, 1, 3);
    expect(rows).toEqual([
      [{ text: '▀', fg: '#ff0000', bg: '#0000ff' }],
      [{ text: '▀', fg: '#00ff00', bg: '#00ff00' }],
    ]);
  });

  it('convierte RGB a hex con clamping', () => {
    expect(rgbToHex(255, 0, 128)).toBe('#ff0080');
    expect(rgbToHex(-5, 300, 15.6)).toBe('#00ff10');
  });
});

describe('pixelsToAsciiRows', () => {
  it('mapea luminancia a caracteres de claro a oscuro', () => {
    // 3x1: blanco, gris medio, negro.
    const rgb = Buffer.from([255, 255, 255, 128, 128, 128, 0, 0, 0]);
    const rows = pixelsToAsciiRows(rgb, 3, 1);
    expect(rows).toHaveLength(1);
    expect(rows[0]![0]).toBe('@');
    expect(rows[0]![2]).toBe(' ');
    expect(rows[0]!.length).toBe(3);
  });
});

describe('prepareImagePreview', () => {
  it('redimensiona una imagen PNG y devuelve RGB', async () => {
    const png = await sharp({ create: { width: 200, height: 100, channels: 3, background: { r: 255, g: 0, b: 0 } } })
      .png()
      .toBuffer();
    const preview = await prepareImagePreview(png, { maxCols: 80, maxRows: 10 });
    expect(preview).toMatchObject({ cols: 40, pixelRows: 20, halfRows: 10, sourceWidth: 200, sourceHeight: 100 });
    expect(preview.rgb.length).toBe(40 * 20 * 3);
    expect(preview.rgb[0]).toBe(255);
    expect(preview.rgb[1]).toBe(0);
    const runs = pixelsToRuns(preview.rgb, preview.cols, preview.pixelRows);
    expect(runs).toHaveLength(10);
    expect(runs[0]).toEqual([{ text: '▀'.repeat(40), fg: '#ff0000', bg: '#ff0000' }]);
  });

  it('convierte imágenes con canal alfa (PNG/WebP) a RGB sin alfa', async () => {
    const webp = await sharp({ create: { width: 32, height: 32, channels: 4, background: { r: 0, g: 0, b: 255, alpha: 1 } } })
      .webp()
      .toBuffer();
    const preview = await prepareImagePreview(webp, { maxCols: 16, maxRows: 8 });
    expect(preview.cols).toBe(16);
    expect(preview.pixelRows).toBe(16);
    expect(preview.rgb.length).toBe(16 * 16 * 3);
    expect(preview.rgb[2]).toBe(255);
  });

  it('rechaza buffers que no son imágenes', async () => {
    await expect(prepareImagePreview(Buffer.from('no soy una imagen'), { maxCols: 20, maxRows: 5 })).rejects.toThrow(/no es válida|soportado/);
  });
});
