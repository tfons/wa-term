import { Box, Text, useInput } from 'ink';
import { useMemo, useState, type ReactNode } from 'react';
import type { AppController, AppSnapshot } from '../app/controller.js';
import { truncate, visibleWidth } from '../util/format.js';
import { renderQr } from '../util/qr.js';
import { theme } from './theme.js';

interface Props {
  controller: AppController;
  snapshot: AppSnapshot;
  columns: number;
  rows: number;
  onQuit: () => void;
}

function center(text: string, width: number): string {
  const w = visibleWidth(text);
  if (w >= width) return truncate(text, width);
  const left = Math.floor((width - w) / 2);
  return ' '.repeat(left) + text;
}

export function ConnectScreen({ controller, snapshot, columns, rows, onQuit }: Props) {
  const [askPhone, setAskPhone] = useState(false);
  const [phone, setPhone] = useState('');

  const qrLines = useMemo(() => (snapshot.qr ? renderQr(snapshot.qr) : []), [snapshot.qr]);
  const width = Math.max(30, Math.min(columns - 2, 92));

  const submitPhone = () => {
    const digits = phone.replace(/\D+/g, '');
    setAskPhone(false);
    setPhone('');
    if (digits.length >= 7) void controller.requestPairing(digits);
    else controller.showToast('Escribe el número con código de país, solo dígitos.', 'error');
  };

  useInput((input, key) => {
    if (askPhone) {
      if (key.escape) {
        setAskPhone(false);
        setPhone('');
        return;
      }
      if (key.return) {
        submitPhone();
        return;
      }
      if (key.backspace || key.delete) {
        setPhone((p) => p.slice(0, -1));
        return;
      }
      if (/^[\d+\s]+$/.test(input)) setPhone((p) => (p + input.replace(/\s+/g, '')).slice(0, 20));
      return;
    }
    if (input === 'q' || input === 'Q') {
      onQuit();
      return;
    }
    if (input === 'p' || input === 'P') {
      setAskPhone(true);
      return;
    }
    if (input === 'r' || input === 'R') {
      void controller.retryConnection();
    }
  });

  const toastNode = snapshot.toast ? (
    <Text color={snapshot.toast.kind === 'error' ? theme.error : theme.accent}>ℹ {truncate(snapshot.toast.text, width)}</Text>
  ) : null;

  // ---------------------------------------------------------------- QR: diseño que nunca se recorta

  if (!askPhone && snapshot.phase === 'waiting_qr') {
    // El QR (32-35 líneas) es lo único imprescindible. El resto de textos se
    // añade solo si cabe: así el código nunca se recorta en terminales bajas.
    const qrCount = qrLines.length;
    const qrWidth = qrLines[0]?.length ?? 0;
    const qrCenter = Math.max(columns, qrWidth);
    const centerQr = (text: string) => {
      const w = visibleWidth(text);
      const left = Math.max(0, Math.floor((qrCenter - w) / 2));
      return ' '.repeat(left) + text;
    };

    const hasToast = !!toastNode;
    // Reservamos: hint1 (1) y, si hay toast, su hueco + línea (2).
    let extra = rows - qrCount - 1 - (hasToast ? 2 : 0);
    let topGap = false;
    let showTitle = false;
    let showSubtitle = false;
    let showInstruction = false;
    if (extra >= 4) {
      topGap = true;
      showTitle = true;
      showSubtitle = true;
      extra -= 3;
      if (extra >= 1) {
        showInstruction = true;
        extra -= 1;
      }
    } else if (extra >= 2) {
      topGap = true;
      showTitle = true;
      extra -= 2;
    }
    let gapBeforeQr = false;
    let gapAfterQr = false;
    let showSecondHint = false;
    if (extra >= 1) {
      gapBeforeQr = true;
      extra -= 1;
    }
    if (extra >= 1) {
      gapAfterQr = true;
      extra -= 1;
    }
    if (extra >= 1) {
      showSecondHint = true;
      extra -= 1;
    }

    const blocks: ReactNode[] = [];
    if (topGap) blocks.push(<Text key="topgap"> </Text>);
    if (showTitle) {
      blocks.push(
        <Text key="title" bold color={theme.brand}>
          {centerQr('wa-term · Vincula tu WhatsApp')}
        </Text>,
      );
    }
    if (showSubtitle) {
      blocks.push(
        <Text key="subtitle" dimColor>
          {centerQr('Cliente de WhatsApp para la terminal · no oficial')}
        </Text>,
      );
    }
    if (showInstruction) {
      blocks.push(
        <Text key="instr" dimColor>
          {centerQr('WhatsApp → Dispositivos vinculados → Vincular un dispositivo')}
        </Text>,
      );
    }
    if (gapBeforeQr) blocks.push(<Text key="gapqr1"> </Text>);
    blocks.push(
      <Box key="qr" flexDirection="column" alignItems="flex-start" marginLeft={Math.max(0, Math.floor((columns - qrWidth) / 2))}>
        {qrLines.map((line, i) => (
          <Text key={i}>{line}</Text>
        ))}
      </Box>,
    );
    if (gapAfterQr) blocks.push(<Text key="gapqr2"> </Text>);
    blocks.push(
      <Text key="hint1" dimColor>
        {centerQr(truncate('¿No puedes escanear? Pulsa P para vincular con tu número · Q salir', qrCenter))}
      </Text>,
    );
    if (showSecondHint) {
      blocks.push(
        <Text key="hint2" dimColor>
          {centerQr('El código QR se renueva automáticamente')}
        </Text>,
      );
    }
    if (hasToast) {
      blocks.push(<Text key="gapToast"> </Text>);
      blocks.push(
        <Text key="toast" color={snapshot.toast!.kind === 'error' ? theme.error : theme.accent}>
          {centerQr(truncate(`ℹ ${snapshot.toast!.text}`, qrCenter))}
        </Text>,
      );
    }

    // Cada bloque ocupa una línea salvo el Box del QR, que ocupa qrCount.
    const used = qrCount + (blocks.length - 1);
    const topPad = Math.max(0, Math.floor((rows - used) / 2));

    return (
      <Box width={columns} height={rows} flexDirection="column" alignItems="flex-start" overflowY="hidden">
        {Array.from({ length: topPad }, (_, i) => (
          <Text key={`pad${i}`}> </Text>
        ))}
        {blocks}
      </Box>
    );
  }

  // ---------------------------------------------------------------- resto de pantallas

  let body: ReactNode;

  if (askPhone) {
    body = (
      <Box flexDirection="column" alignItems="center">
        <Text bold color={theme.brand}>
          Vincular con número de teléfono
        </Text>
        <Text> </Text>
        <Text>Escribe tu número con código de país (solo dígitos, sin + ni espacios):</Text>
        <Text> </Text>
        <Text bold color={theme.accent}>
          {`  ${phone || '54911...'}█`}
        </Text>
        <Text> </Text>
        <Text dimColor>En el teléfono: Dispositivos vinculados → Vincular con número → introduce el código.</Text>
        <Text dimColor>Enter solicitar código · Esc cancelar</Text>
      </Box>
    );
  } else if (snapshot.phase === 'pairing') {
    const code = snapshot.pairingCode;
    const pretty = code && code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
    body = (
      <Box flexDirection="column" alignItems="center">
        <Text bold color={theme.brand}>
          Vincular con número de teléfono
        </Text>
        <Text> </Text>
        {pretty ? (
          <>
            <Text>En WhatsApp: Dispositivos vinculados → Vincular con número de teléfono.</Text>
            <Text>Introduce este código en tu teléfono:</Text>
            <Text> </Text>
            <Text bold color={theme.accent}>
              {`   ${pretty.split('').join(' ')}   `}
            </Text>
            <Text> </Text>
            <Text dimColor>El código caduca en unos minutos. Esperando confirmación…</Text>
          </>
        ) : (
          <Text>Solicitando código de emparejamiento…</Text>
        )}
        <Text> </Text>
        <Text dimColor>P volver a intentar con otro número · R reiniciar · Q salir</Text>
        {snapshot.phaseMessage ? <Text dimColor>{truncate(snapshot.phaseMessage, width)}</Text> : null}
      </Box>
    );
  } else if (snapshot.phase === 'logged_out') {
    body = (
      <Box flexDirection="column" alignItems="center">
        <Text bold color={theme.warning}>
          Sesión no activa
        </Text>
        <Text> </Text>
        <Text>{truncate(snapshot.phaseMessage || 'La sesión se cerró.', width)}</Text>
        <Text> </Text>
        <Text dimColor>R vincular de nuevo · Q salir</Text>
      </Box>
    );
  } else if (snapshot.phase === 'reconnecting') {
    body = (
      <Box flexDirection="column" alignItems="center">
        <Text bold color={theme.warning}>
          ◌ Reconectando…
        </Text>
        <Text> </Text>
        <Text dimColor>{truncate(snapshot.phaseMessage || 'Se perdió la conexión con WhatsApp.', width)}</Text>
        <Text dimColor>R reintentar ahora · Q salir</Text>
      </Box>
    );
  } else {
    body = (
      <Box flexDirection="column" alignItems="center">
        <Text bold color={theme.brand}>
          ◌ Conectando con WhatsApp…
        </Text>
        <Text> </Text>
        <Text dimColor>Se está estableciendo la sesión multi-dispositivo.</Text>
        {snapshot.phase === 'connecting' && snapshot.phaseMessage ? <Text dimColor>{truncate(snapshot.phaseMessage, width)}</Text> : null}
        <Text dimColor>Q salir</Text>
      </Box>
    );
  }

  return (
    <Box width={columns} height={rows} flexDirection="column" alignItems="center" justifyContent="center" overflowY="hidden">
      <Box flexDirection="column" width={Math.min(columns, Math.max(width, 60))} alignItems="center">
        <Text bold color={theme.brand}>
          {center('wa-term', Math.min(columns, Math.max(width, 60)))}
        </Text>
        <Text dimColor>{center('Cliente de WhatsApp para la terminal · no oficial', Math.min(columns, Math.max(width, 60)))}</Text>
        <Text> </Text>
        {body}
        {toastNode ? (
          <>
            <Text> </Text>
            {toastNode}
          </>
        ) : null}
      </Box>
    </Box>
  );
}
