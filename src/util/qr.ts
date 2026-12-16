import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const qrcode = require('qrcode-terminal') as {
  generate(input: string, opts?: { small?: boolean }, callback?: (qrcode: string) => void): void;
};

/** Genera el QR en modo compacto (mitades de bloque) como texto sin imprimirlo. */
export function renderQr(qr: string): string[] {
  let output = '';
  qrcode.generate(qr, { small: true }, (result: string) => {
    output = result;
  });
  return output.replace(/\n$/, '').split('\n');
}
