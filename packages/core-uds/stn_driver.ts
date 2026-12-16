/**
 * STN2120 / vLinker FS / vLinker FD / ELM327 Low-Level Serial Protocol Driver.
 *
 * Handles:
 * - Adapter identification (ATI / STI) and chipset capability detection (STN vs ELM327)
 * - CAN 500kbps 11-bit initialization (ATSP6) & ISO-TP segmentation (STCSEGR 1 / STCSEGT 1)
 * - Dynamic CAN TX/RX addressing & Flow Control setup (AT SH / AT CRA / AT FCSH / AT FCSD / AT FCSM)
 * - Battery voltage polling via AT RV
 * - Optional STN fast-baudrate negotiation (STBR) for vLinker FS USB
 * - ISO 15765-2 multi-frame reassembly from ELM/STN formatted responses
 */

import type { IOBDTransport, RawFrameEvent } from './transport.interface';

export interface AdapterInfo {
  atiResponse: string;
  stiResponse: string | null;
  isStnChipset: boolean;
  isVlinker: boolean;
  stcsegrEnabled: boolean;
  voltage: number | null;
  protocol: string;
}

export type BusProtocolMode = 'can500' | 'kwp2000_fast';

export interface CanChannelConfig {
  txId: string;
  rxId: string;
  flowControlMode?: 'auto' | 'user';
}

export interface Kwp2000ChannelConfig {
  /** Target physical ECU address on K-Line (Renault Injection default: 7A) */
  ecuAddressHex?: string;
  /** Tester physical address (ISO 14230 default: F1) */
  testerAddressHex?: string;
}

export interface StnResponseFrame {
  rawResponse: string;
  rxCanId: string | null;
  payloadHex: string;
  elapsedMs: number;
}

const ERROR_TOKENS = [
  'NO DATA',
  'CAN ERROR',
  'BUS INIT: ...ERROR',
  'UNABLE TO CONNECT',
  'STOPPED',
  'ERROR',
  'BUFFER FULL',
  '?',
];

export class StnDriverError extends Error {
  constructor(
    message: string,
    public readonly command?: string,
    public readonly rawResponse?: string
  ) {
    super(message);
    this.name = 'StnDriverError';
  }
}

export class StnDriver {
  private adapterInfo: AdapterInfo | null = null;
  private protocolMode: BusProtocolMode = 'can500';
  private currentTxId: string | null = null;
  private currentRxId: string | null = null;
  private trafficListeners = new Set<(event: RawFrameEvent) => void>();
  private unsubscribeTransport?: () => void;

  constructor(private readonly transport: IOBDTransport) {
    if (transport.onRawTraffic) {
      this.unsubscribeTransport = transport.onRawTraffic((evt) => {
        for (const listener of this.trafficListeners) {
          listener(evt);
        }
      });
    }
  }

  getTransport(): IOBDTransport {
    return this.transport;
  }

  getAdapterInfo(): AdapterInfo | null {
    return this.adapterInfo;
  }

  getProtocolMode(): BusProtocolMode {
    return this.protocolMode;
  }

  onRawTraffic(listener: (event: RawFrameEvent) => void): () => void {
    this.trafficListeners.add(listener);
    return () => this.trafficListeners.delete(listener);
  }

  dispose(): void {
    this.unsubscribeTransport?.();
    this.trafficListeners.clear();
  }

  /** Sends an AT or ST command and returns the trimmed response */
  async sendCommand(command: string, timeoutMs = 3000): Promise<string> {
    if (!this.transport.isConnected()) {
      throw new StnDriverError('El transporte OBD2 no está conectado.', command);
    }
    const cleanCmd = command.trim().toUpperCase();
    const raw = await this.transport.sendRaw(cleanCmd, timeoutMs);
    return raw.replace(/\r/g, '\n').replace(/>/g, '').trim();
  }

  /**
   * Initializes ELM327 / STN2120 / vLinker FS/FD adapter for Renault/Dacia CAN 500kbps UDS.
   * Automatically falls back to 38400 bps if a USB serial adapter does not answer ATZ at 115200 bps.
   */
  async initialize(options?: { protocol?: string; enableFastBaud?: number }): Promise<AdapterInfo> {
    const protocol = options?.protocol ?? '6'; // ATSP6 = ISO 15765-4 CAN (11 bit ID, 500 kbaud)

    // Soft reset with automatic 38400 bps fallback for standard ELM327 USB adapters
    try {
      await this.sendCommand('ATZ', 3500);
    } catch (firstErr) {
      if (this.transport.setBaudRate) {
        await this.transport.setBaudRate(38400);
        await this.sendCommand('ATZ', 3500);
      } else {
        throw firstErr;
      }
    }
    await this.sendCommand('ATE0'); // Echo OFF
    await this.sendCommand('ATL0'); // Linefeeds OFF
    await this.sendCommand('ATS0'); // Spaces OFF (higher throughput)
    await this.sendCommand('ATH1'); // CAN Headers ON (essential to verify ECU Rx ID)
    await this.sendCommand('ATAL'); // Allow long (>7 byte) messages
    await this.sendCommand('ATCAF1'); // CAN Automatic Formatting ON
    await this.sendCommand('ATST64'); // Response timeout = 0x64 * 4ms = 400ms
    await this.sendCommand(`ATSP${protocol}`); // CAN 11-bit 500kbps

    const atiResponse = await this.sendCommand('ATI');
    let stiResponse: string | null = null;
    let isStnChipset = false;
    let stcsegrEnabled = false;

    try {
      const sti = await this.sendCommand('STI', 1500);
      if (sti && !sti.includes('?')) {
        stiResponse = sti;
        isStnChipset = /STN|VLINKER|OBDLINK/i.test(sti) || /STN|VLINKER/i.test(atiResponse);
      }
    } catch {
      stiResponse = null;
    }

    // STN2120 / vLinker FS/FD native ISO-TP segmentation support
    if (isStnChipset) {
      const segR = await this.sendCommand('STCSEGR 1');
      const segT = await this.sendCommand('STCSEGT 1');
      stcsegrEnabled = /OK/i.test(segR) && /OK/i.test(segT);

      // Optional fast UART baudrate switch on USB STN2120 (e.g. 500000 or 2000000 bps)
      if (options?.enableFastBaud && this.transport.setBaudRate) {
        const stbr = await this.sendCommand(`STBR ${options.enableFastBaud}`, 2000);
        if (/OK/i.test(stbr)) {
          await this.transport.setBaudRate(options.enableFastBaud);
          await this.sendCommand('ATI', 1500);
        }
      }
    }

    const voltage = await this.readBatteryVoltage().catch(() => null);

    this.adapterInfo = {
      atiResponse,
      stiResponse,
      isStnChipset,
      isVlinker: /VLINKER/i.test(atiResponse) || /VLINKER/i.test(stiResponse ?? ''),
      stcsegrEnabled,
      voltage,
      protocol: `ATSP${protocol} (ISO 15765-4 CAN 11-bit 500kbps)`,
    };

    this.currentTxId = null;
    this.currentRxId = null;

    return this.adapterInfo;
  }

  /**
   * Reads vehicle battery voltage using AT RV (e.g. "12.6V" -> 12.6).
   */
  async readBatteryVoltage(): Promise<number> {
    const resp = await this.sendCommand('ATRV', 2000);
    const match = resp.match(/(\d+(?:\.\d+)?)\s*V?/i);
    if (!match) {
      throw new StnDriverError(`Respuesta inválida al leer voltaje (AT RV): "${resp}"`, 'ATRV', resp);
    }
    const parsed = parseFloat(match[1]);
    if (this.adapterInfo) {
      this.adapterInfo = { ...this.adapterInfo, voltage: parsed };
    }
    return parsed;
  }

  /**
   * Configures CAN TX header, RX filter, and ISO-TP Flow Control for a specific ECU (ATSP6).
   * Skips redundant AT commands if already pointing at the exact same ECU on CAN.
   */
  async configureCanChannel(config: CanChannelConfig): Promise<void> {
    const tx = config.txId.trim().toUpperCase().padStart(3, '0');
    const rx = config.rxId.trim().toUpperCase().padStart(3, '0');

    if (this.protocolMode === 'can500' && this.currentTxId === tx && this.currentRxId === rx) {
      return;
    }

    if (this.protocolMode !== 'can500') {
      await this.sendCommand('ATSP6');
      await this.sendCommand('ATCAF1');
      if (this.adapterInfo?.isStnChipset) {
        await this.sendCommand('STCSEGR 1');
        await this.sendCommand('STCSEGT 1');
      }
      this.protocolMode = 'can500';
      if (this.adapterInfo) {
        this.adapterInfo = {
          ...this.adapterInfo,
          protocol: 'ATSP6 (ISO 15765-4 CAN 11-bit 500kbps)',
        };
      }
    }

    // Invalidate cached channel state before touching hardware registers so partial failures never desync
    this.currentTxId = null;
    this.currentRxId = null;

    await this.sendCommand(`ATSH${tx}`);
    await this.sendCommand(`ATCRA${rx}`);
    // ISO-TP Flow Control: send CTS (30), Block Size 00 (no limit), STmin 00 (fastest)
    await this.sendCommand(`ATFCSH${tx}`);
    await this.sendCommand('ATFCSD300000');
    await this.sendCommand(config.flowControlMode === 'auto' ? 'ATFCSM0' : 'ATFCSM1');

    this.currentTxId = tx;
    this.currentRxId = rx;
  }

  /**
   * Configures standard OBD-II Functional Broadcast addressing (TX 7DF, open RX filter, auto Flow Control).
   * Used for universal Mode 09 PID 02 (VIN) queries when physical UDS 22 F190 is unsupported.
   */
  async configureFunctionalObd2Channel(): Promise<void> {
    this.currentTxId = null;
    this.currentRxId = null;

    if (this.protocolMode !== 'can500') {
      await this.sendCommand('ATSP6');
      await this.sendCommand('ATCAF1');
      if (this.adapterInfo?.isStnChipset) {
        await this.sendCommand('STCSEGR 1');
        await this.sendCommand('STCSEGT 1');
      }
      this.protocolMode = 'can500';
    }

    await this.sendCommand('ATSH7DF');
    await this.sendCommand('ATCRA'); // Clear RX filter so any OBD-II ECU (7E8..7EF) can respond
    await this.sendCommand('ATFCSM0'); // Automatic ISO-TP Flow Control for broadcast

    this.currentTxId = '7DF';
    this.currentRxId = null;
  }

  /**
   * Configures K-Line ISO 14230-4 KWP2000 Fast Init (ATSP5) for legacy Renault ECUs
   * such as Master II (X70) Bosch EDC15C3 / EDC16C3 (Physical ECU address 0x7A, Tester 0xF1).
   */
  async configureKwp2000Channel(config?: Kwp2000ChannelConfig): Promise<void> {
    const ecuAddr = (config?.ecuAddressHex ?? '7A').trim().toUpperCase().padStart(2, '0');
    const testerAddr = (config?.testerAddressHex ?? 'F1').trim().toUpperCase().padStart(2, '0');

    // Mark K-Line mode BEFORE sending ATSP5 so any ATFI error still forces ATSP6 restore on next CAN select
    this.protocolMode = 'kwp2000_fast';
    this.currentTxId = null;
    this.currentRxId = null;

    await this.sendCommand('ATSP5'); // ISO 14230-4 KWP2000 (Fast Init, 10.4 kbaud)
    await this.sendCommand(`ATSH81${ecuAddr}${testerAddr}`); // Format 0x81 + Target + Source
    await this.sendCommand(`ATWM81${ecuAddr}${testerAddr}3E`); // Periodic TesterPresent wakeup
    const fiResp = await this.sendCommand('ATFI', 5000); // Fast Initialization pulse on K-Line (Pin 7)
    if (/ERROR|UNABLE|NO DATA/i.test(fiResp)) {
      throw new StnDriverError(`Falló K-Line Fast Init (${fiResp})`, 'ATFI', fiResp);
    }

    this.currentTxId = ecuAddr;
    this.currentRxId = testerAddr;

    if (this.adapterInfo) {
      this.adapterInfo = {
        ...this.adapterInfo,
        protocol: `ATSP5 (ISO 14230-4 KWP2000 Fast Init — ECU 0x${ecuAddr})`,
      };
    }
  }

  /**
   * Sends a UDS/ISO-TP hex request payload to the currently configured CAN ECU
   * and returns the reassembled UDS response payload (PCI bytes stripped).
   */
  async sendCanPayload(hexPayload: string, timeoutMs = 4500): Promise<StnResponseFrame> {
    const cleanHex = hexPayload.replace(/\s+/g, '').toUpperCase();
    if (!/^[0-9A-F]+$/.test(cleanHex) || cleanHex.length % 2 !== 0) {
      throw new StnDriverError(`Payload hexadecimal inválido: "${hexPayload}"`, hexPayload);
    }

    const start = Date.now();
    const rawResponse = await this.sendCommand(cleanHex, timeoutMs);
    const elapsedMs = Date.now() - start;

    const upper = rawResponse.toUpperCase();
    for (const token of ERROR_TOKENS) {
      if (upper === token || upper.includes(token)) {
        throw new StnDriverError(
          `Error de bus CAN / adaptador (${token}) para solicitud ${cleanHex}`,
          cleanHex,
          rawResponse
        );
      }
    }

    const parsed = this.parseIsoTpResponse(rawResponse, this.currentRxId);
    return {
      rawResponse,
      rxCanId: parsed.rxCanId,
      payloadHex: parsed.payloadHex,
      elapsedMs,
    };
  }

  /**
   * Parses single-frame and multi-frame ISO-TP responses produced by STN2120 (STCSEGR 1)
   * or standard ELM327 (with ATH1 + ATCAF1).
   *
   * Supported formats:
   * 1. STN2120 STCSEGR 1 single/reassembled line:
   *    "7E862F190564631484A443230313631323334353637" (3-char header + pure UDS payload)
   * 2. Standard ELM327 multi-line with ATH1 + ATCAF1:
   *    "7E8101462F190564631"
   *    "7E821484A4432303136"
   *    "7E82231323334353637"
   * 3. Standard ELM327 single frame with PCI byte (ATH1 + ATCAF1):
   *    "7E8065003003201F4"
   * 4. ELM327 indexed multi-frame ("0:62F190..." / "1:484A..."):
   *    "014\n0:62F190564631\n1:484A4432303136\n2:31323334353637"
   */
  parseIsoTpResponse(
    raw: string,
    expectedRxId?: string | null
  ): { rxCanId: string | null; payloadHex: string } {
    const rawLines = raw
      .split(/[\r\n]+/)
      .map((l) => l.replace(/\s+/g, '').toUpperCase())
      .filter(
        (l) =>
          l.length > 0 &&
          l !== 'SEARCHING...' &&
          l !== 'OK' &&
          !l.startsWith('BUSINIT') &&
          !l.startsWith('STOPPED')
      );

    if (rawLines.length === 0) {
      throw new StnDriverError('Respuesta vacía desde la ECU.', undefined, raw);
    }

    // K-Line ISO 14230-4 KWP2000 response framing when ATH1 is active:
    // Format byte (0x80..0xBF = physical addressing, lower 6 bits = length or 0 if extra len byte)
    // + Target (F1) + Source (7A) + [Length if fmt==0x80] + Payload + Checksum (1B)
    if (this.protocolMode === 'kwp2000_fast') {
      const joined = rawLines[0];
      const fmt = parseInt(joined.slice(0, 2), 16);
      if (joined.length >= 10 && !Number.isNaN(fmt) && (fmt & 0xc0) === 0x80) {
        const lenInFmt = fmt & 0x3f;
        const headerChars = lenInFmt === 0 ? 8 : 6; // 4 bytes if extra length byte, else 3 bytes
        // Strip KWP header and trailing 1-byte checksum
        const payloadHex = joined.slice(headerChars, joined.length - 2);
        return { rxCanId: joined.slice(4, 6), payloadHex };
      }
      return { rxCanId: expectedRxId ?? '7A', payloadHex: joined };
    }

    // Strip intermediate UDS NRC 0x78 (ResponsePending) lines if real data lines follow.
    // Real Renault Master III ECUs (EDC17/SID309/UCH) frequently send 037F<SID>78 before the real frame.
    const isPendingLine = (line: string): boolean => {
      let body = line;
      if (expectedRxId && line.startsWith(expectedRxId)) {
        body = line.slice(expectedRxId.length);
      } else if (/^[0-7][0-9A-F]{2}/.test(line) && line.length >= 9 && !line.includes(':')) {
        body = line.slice(3);
      }
      return /^037F[0-9A-F]{2}78(00|55|AA|CC|FF)*$/.test(body) || /^7F[0-9A-F]{2}78$/.test(body);
    };

    const nonPendingLines = rawLines.filter((l) => !isPendingLine(l));
    const lines = nonPendingLines.length > 0 ? nonPendingLines : rawLines;

    // Format 4: Indexed multi-frame lines ("0:...", "1:..." or "7E80:...", "7E81:...")
    const indexedLines = lines.filter((l) => /^[0-9A-F]+:/.test(l));
    if (indexedLines.length > 0) {
      const stripCanPrefix = (l: string): string => {
        if (expectedRxId && l.startsWith(expectedRxId)) return l.slice(expectedRxId.length);
        if (/^[0-7][0-9A-F]{2}[0-9A-F]+:/.test(l)) return l.slice(3);
        return l;
      };
      const lengthLine = lines
        .map((l) => (expectedRxId && l.startsWith(expectedRxId) ? l.slice(expectedRxId.length) : l))
        .find((l) => /^[0-9A-F]{3,4}$/.test(l));
      const expectedByteLen = lengthLine ? parseInt(lengthLine, 16) : null;
      const joined = indexedLines
        .map((l) => stripCanPrefix(l).split(':')[1] ?? '')
        .join('');
      const payloadHex = expectedByteLen ? joined.slice(0, expectedByteLen * 2) : joined;
      return { rxCanId: expectedRxId ?? null, payloadHex };
    }

    // Format 2: Multi-line CAN frames with 11-bit header + ISO-TP PCI (10 LL ..., 21 ..., 22 ...)
    if (lines.length > 1) {
      const parsedFrames = lines.map((line) => {
        let id: string | null = expectedRxId ?? null;
        let frameData = line;
        if (expectedRxId && line.startsWith(expectedRxId)) {
          id = expectedRxId;
          frameData = line.slice(expectedRxId.length);
        } else if (/^[0-7][0-9A-F]{2}/.test(line) && line.length >= 7) {
          id = line.slice(0, 3);
          frameData = line.slice(3);
        }
        return { id, frameData };
      });

      // On broadcast (e.g. 7DF) multiple ECUs may respond; isolate a single ECU (prefer 7E8)
      const targetId =
        expectedRxId ??
        (parsedFrames.some((f) => f.id === '7E8') ? '7E8' : parsedFrames[0]?.id ?? null);
      const ecuFrames = targetId
        ? parsedFrames.filter((f) => f.id === targetId || f.id === null)
        : parsedFrames;

      // If filtering to one ECU leaves a single line (e.g. STN STCSEGR 1 response), parse it as single-line
      if (ecuFrames.length === 1) {
        return this.parseSingleCanLine(
          targetId ? `${targetId}${ecuFrames[0].frameData}` : ecuFrames[0].frameData,
          targetId
        );
      }

      let expectedByteLen: number | null = null;
      let reassembled = '';

      for (const { frameData } of ecuFrames) {
        const pciType = parseInt(frameData.slice(0, 1), 16);
        if (pciType === 0x1) {
          // First Frame: 1L LL <data...> — reset buffer cleanly
          expectedByteLen = parseInt(frameData.slice(1, 4), 16);
          reassembled = frameData.slice(4);
        } else if (pciType === 0x2) {
          // Consecutive Frame: 2N <data...>
          reassembled += frameData.slice(2);
        } else if (pciType === 0x0) {
          // Single Frame: 0L <data...>
          const sfLen = parseInt(frameData.slice(1, 2), 16);
          reassembled = frameData.slice(2, 2 + sfLen * 2);
          expectedByteLen = sfLen;
        } else {
          reassembled += frameData;
        }
      }

      const payloadHex = expectedByteLen ? reassembled.slice(0, expectedByteLen * 2) : reassembled;
      return { rxCanId: targetId, payloadHex };
    }

    return this.parseSingleCanLine(lines[0], expectedRxId);
  }

  private parseSingleCanLine(
    line: string,
    expectedRxId?: string | null
  ): { rxCanId: string | null; payloadHex: string } {
    let rxCanId: string | null = expectedRxId ?? null;
    let body = line;

    if (expectedRxId && line.startsWith(expectedRxId)) {
      rxCanId = expectedRxId;
      body = line.slice(expectedRxId.length);
    } else if (/^[0-7][0-9A-F]{2}/.test(line) && line.length % 2 === 1) {
      // 3-nibble 11-bit CAN ID + even-length hex body -> odd total length
      rxCanId = line.slice(0, 3);
      body = line.slice(3);
    }

    // Check if body begins with an explicit ISO-TP Single Frame PCI byte (0x01..0x07)
    // vs already stripped payload from STN2120 STCSEGR 1 / ATCAF1
    if (body.length >= 4 && body.startsWith('0')) {
      const sfLen = parseInt(body.slice(0, 2), 16);
      if (sfLen >= 1 && sfLen <= 7 && body.length >= 2 + sfLen * 2) {
        const candidateFirstByte = parseInt(body.slice(2, 4), 16);
        // Valid UDS/KWP positive responses (0x50..0x7E), Negative Response (0x7F), or OBD-II (0x41..0x4A)
        if (
          (candidateFirstByte >= 0x50 && candidateFirstByte <= 0x7f) ||
          (candidateFirstByte >= 0x41 && candidateFirstByte <= 0x4a)
        ) {
          return { rxCanId, payloadHex: body.slice(2, 2 + sfLen * 2) };
        }
      }
    }

    return { rxCanId, payloadHex: body };
  }
}
