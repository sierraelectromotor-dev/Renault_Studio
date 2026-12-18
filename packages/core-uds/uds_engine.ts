/**
 * ISO 14229-1 UDS (Unified Diagnostic Services) Engine.
 *
 * Implements:
 * - 0x10 DiagnosticSessionControl (Default 01, Programming 02, Extended 03, Supplier/Renault C0)
 * - 0x11 ECUReset (Hard 01, KeyOffOn 02, Soft 03)
 * - 0x14 ClearDiagnosticInformation
 * - 0x19 ReadDTCInformation (Subfunctions 02, 04, 06) + ISO 15031-6 DTC decoder
 * - 0x22 ReadDataByIdentifier
 * - 0x27 SecurityAccess (RequestSeed / SendKey)
 * - 0x2E WriteDataByIdentifier
 * - 0x31 RoutineControl (Start 01, Stop 02, RequestResults 03)
 * - 0x3E TesterPresent (with optional keep-alive interval)
 * - 0x7F Negative Response Code (NRC) decoding + 0x78 ResponsePending handling
 */

import { StnDriver } from './stn_driver';
import { hexToBytes } from './backup_manager';

export const UdsSession = {
  Default: 0x01,
  Programming: 0x02,
  ExtendedDiagnostic: 0x03,
  SafetySystem: 0x04,
  /** KWP2000 / Nissan-platform (Renault Alaskan H60A/D23) default diagnostic session */
  KwpDefault: 0x81,
  RenaultSupplier: 0xc0,
  RenaultAfterSales: 0xfa,
} as const;

export type UdsSessionCode = (typeof UdsSession)[keyof typeof UdsSession] | number;

export const UdsResetType = {
  HardReset: 0x01,
  KeyOffOnReset: 0x02,
  SoftReset: 0x03,
} as const;

export type UdsResetCode = (typeof UdsResetType)[keyof typeof UdsResetType] | number;

export const UdsRoutineSubfunction = {
  StartRoutine: 0x01,
  StopRoutine: 0x02,
  RequestRoutineResults: 0x03,
} as const;

export type UdsRoutineSubfunctionCode =
  (typeof UdsRoutineSubfunction)[keyof typeof UdsRoutineSubfunction];

/** ISO 14229-1 Negative Response Code (NRC) dictionary */
export const UDS_NRC_MAP: Record<number, string> = {
  0x10: 'generalReject — Rechazo general de la ECU',
  0x11: 'serviceNotSupported — Servicio UDS no soportado por esta ECU',
  0x12: 'subFunctionNotSupported — Subfunción no soportada',
  0x13: 'incorrectMessageLengthOrInvalidFormat — Longitud o formato de trama inválido',
  0x14: 'responseTooLong — Respuesta demasiado larga',
  0x21: 'busyRepeatRequest — ECU ocupada, reintentar',
  0x22: 'conditionsNotCorrect — Condiciones de seguridad no cumplidas (motor encendido, velocidad > 0 o voltaje bajo)',
  0x24: 'requestSequenceError — Error de secuencia de comandos',
  0x31: 'requestOutOfRange — DID, rutina o parámetro fuera de rango',
  0x33: 'securityAccessDenied — Acceso de seguridad denegado (requiere servicio 27 Seed & Key)',
  0x35: 'invalidKey — Clave de seguridad (Key) incorrecta',
  0x36: 'exceededNumberOfAttempts — Número máximo de intentos de seguridad excedido',
  0x37: 'requiredTimeDelayNotExpired — Tiempo de espera de bloqueo de seguridad no expirado',
  0x70: 'uploadDownloadNotAccepted — Carga/descarga rechazada',
  0x72: 'generalProgrammingFailure — Error general de escritura en memoria Flash/EEPROM',
  0x78: 'requestCorrectlyReceivedResponsePending — ECU procesando solicitud (Response Pending)',
  0x7e: 'subFunctionNotSupportedInActiveSession — Subfunción no permitida en la sesión actual',
  0x7f: 'serviceNotSupportedInActiveSession — Servicio no permitido en la sesión actual (cambie a 10 03 o 10 C0)',
};

export const UDS_SERVICE_NAMES: Record<number, string> = {
  0x01: 'OBD2_LiveData',
  0x04: 'OBD2_ClearDTCs',
  0x09: 'OBD2_RequestVehicleInfo',
  0x10: 'DiagnosticSessionControl',
  0x11: 'ECUReset',
  0x14: 'ClearDiagnosticInformation',
  0x17: 'KWP_ReadDTCByStatus',
  0x19: 'ReadDTCInformation',
  0x21: 'KWP_ReadDataByLocalId',
  0x22: 'ReadDataByIdentifier',
  0x27: 'SecurityAccess',
  0x2e: 'WriteDataByIdentifier',
  0x2f: 'InputOutputControlByIdentifier',
  0x30: 'OutputControl',
  0x31: 'RoutineControl',
  0x32: 'StopRoutineByLocalIdentifier',
  0x3e: 'TesterPresent',
};

export interface DecodedDtcStatus {
  rawByte: number;
  testFailed: boolean;
  testFailedThisOperationCycle: boolean;
  pendingDtc: boolean;
  confirmedDtc: boolean;
  testNotCompletedSinceLastClear: boolean;
  testFailedSinceLastClear: boolean;
  testNotCompletedThisOperationCycle: boolean;
  warningIndicatorRequested: boolean;
}

export interface DecodedDtc {
  /** Standard ISO 15031-6 code (e.g. P0301, B1004, C1201, U0100) */
  code: string;
  /** 2-byte base DTC + 1-byte failure type byte (FTB) in hex (e.g. 030113) */
  rawHex: string;
  /** Failure Type Byte (ISO 14229 Annex D) */
  ftbHex: string;
  /** Decoded status flags */
  status: DecodedDtcStatus;
  /** Human-readable severity label */
  stateLabel: 'ACTIVO' | 'MEMORIZADO' | 'PENDIENTE';
}

export interface UdsReadDidResult {
  did: string;
  rawHex: string;
  bytes: Uint8Array;
  ascii: string;
}

export type VinReadMethod = 'UDS_22F190' | 'KWP_2181' | 'OBD2_0902' | 'OBD2_BROADCAST_7DF';

export interface VinReadResult {
  vin: string;
  rawHex: string;
  method: VinReadMethod;
}

export interface EcuIdentificationResult {
  partNumber?: string;
  hardwareNumber?: string;
  softwareVersion?: string;
  supplier?: string;
  /** Structured Renault 21 80 AutoIdent fields for exact DDT2000 XML matching */
  diagVersion?: string;
  supplierCode?: string;
  softCode?: string;
  versionCode?: string;
  protocolHint?: 'UDS' | 'KWP2000_CAN';
}

const RENAULT_SUPPLIER_CODES: Record<string, string> = {
  '001': 'BOSCH',
  '037': 'BOSCH',
  '069': 'SIEMENS / CONTINENTAL',
  '096': 'SAGEM / VALEO',
  '127': 'AUTOLIV',
  '213': 'CONTINENTAL',
  '238': 'MAGNETI MARELLI',
  '329': 'JOHNSON CONTROLS / VISTEON',
  '345': 'TRW',
  '369': 'JTEKT',
  A34: 'MAGNETI MARELLI',
  A53: 'CONTINENTAL',
  FT2: 'NISSAN / ALLIANCE (FT2)',
  '139': 'HITACHI / NISSAN',
  '278': 'DENSO',
  '427': 'DENSO / NISSAN',
};

const KNOWN_RENAULT_WMIS = new Set([
  'VF1', 'VF6', 'VN1', 'UU1', '9FB', '8A1', '8AN', '93Y', 'VS5', 'VSK', 'X7L', 'KNM', '3N6', 'MNT', 'VFA',
  'JN1', 'SJN', 'VF3', 'VF7', 'WVW',
]);

function scoreVinCandidate(vin: string): number {
  let score = 0;
  const wmi = vin.slice(0, 3);
  if (KNOWN_RENAULT_WMIS.has(wmi)) score += 10;
  // Standard ISO 3779 VINs end in a 5-6 digit serial number (positions 12..17)
  if (/\d{6}$/.test(vin)) score += 6;
  else if (/\d{5}$/.test(vin)) score += 4;
  // Reversed VINs typically start with 5-6 digits from the serial number
  if (/^\d{6}/.test(vin)) score -= 6;
  else if (/^\d{5}/.test(vin)) score -= 4;
  // Year character (index 9) should be a valid ISO 3779 year code (not 0, U, Z)
  const yr = vin.charAt(9);
  if (/[1-9A-HJ-NPR-TV-Y]/.test(yr)) score += 2;
  return score;
}

function bytesToVinAscii(bytes: Uint8Array): string {
  let ascii = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b >= 0x30 && b <= 0x5a) {
      ascii += String.fromCharCode(b);
    } else if (b >= 0x61 && b <= 0x7a) {
      ascii += String.fromCharCode(b - 32);
    } else {
      ascii += ' ';
    }
  }
  return ascii;
}

/**
 * Extracts a clean 17-character ISO 3779 VIN from a hex payload.
 * Handles:
 * - Standard UDS 22 F190 (17 bytes forward)
 * - Renault Master III Bosch EDC17C42 quirk where 22 F190 returns the 19-byte [VIN + 2B CRC] buffer BYTE-REVERSED
 * - Renault KWP2000 21 81 (17 bytes VIN + 2 bytes CRC)
 * - OBD-II Mode 09 PID 02 (1 byte item count + 17 bytes VIN)
 */
export function extractValidVinFromHex(
  dataHex: string,
  options?: { allowReversed?: boolean }
): string | null {
  const bytes = hexToBytes(dataHex);
  const allowReversed = options?.allowReversed ?? true;

  const forwardAscii = bytesToVinAscii(bytes);
  const forwardMatch = forwardAscii.match(/[A-HJ-NPR-Z0-9]{17}/)?.[0] ?? null;
  const validForward =
    forwardMatch && !/^0{17}$/.test(forwardMatch) && !/^F{17}$/.test(forwardMatch)
      ? forwardMatch
      : null;

  let validReversed: string | null = null;
  if (allowReversed) {
    const revBytes = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) {
      revBytes[i] = bytes[bytes.length - 1 - i];
    }
    const revAscii = bytesToVinAscii(revBytes);
    const revMatch = revAscii.match(/[A-HJ-NPR-Z0-9]{17}/)?.[0] ?? null;
    if (revMatch && !/^0{17}$/.test(revMatch) && !/^F{17}$/.test(revMatch)) {
      validReversed = revMatch;
    }
  }

  if (validForward && validReversed) {
    return scoreVinCandidate(validReversed) > scoreVinCandidate(validForward)
      ? validReversed
      : validForward;
  }
  return validForward ?? validReversed;
}

function decodeRenaultField5Bytes(hex10: string): string {
  const bytes = hexToBytes(hex10);
  const allPrintable = bytes.length === 5 && bytes.every((b) => b >= 0x20 && b <= 0x7e);
  return allPrintable ? hexToPrintableAscii(hex10) : hex10.toUpperCase();
}

export interface ClearDtcsOptions {
  /** Whether the active ECU is the Engine ECM (enables OBD-II Mode 04 / 7DF fallback for pending codes) */
  isEngineEcm?: boolean;
  /** Optional list of specific 3-byte UDS DTC hex codes (e.g. ['200292']) to try clearing individually first */
  specificDtcHexList?: string[];
  /** Delay in ms after clear command so ECU commits EEPROM/RAM before re-reading (default: 250ms, 0 on simulator) */
  settleDelayMs?: number;
}

export interface ClearDtcsResult {
  cleared: boolean;
  methodUsed: 'UDS_SINGLE_DTC' | 'UDS_14FFFFFF' | 'KWP_14FF00' | 'OBD2_MODE04' | 'COMBINED';
  methodsExecuted: string[];
  remainingDtcs: DecodedDtc[];
}

/** ISO 14229-1 bitmask of actual fault indicators (excludes 0x10 & 0x40 "testNotCompleted" non-fault bits) */
export const UDS_REAL_FAULT_STATUS_MASK = 0xaf;

export interface UdsRoutineResult {
  subfunction: UdsRoutineSubfunctionCode;
  routineId: string;
  statusRecordHex: string;
  bytes: Uint8Array;
}

export interface UdsLogEntry {
  id: string;
  timestamp: number;
  ecuName: string;
  txId: string;
  rxId: string;
  direction: 'TX' | 'RX' | 'INFO' | 'ERROR';
  serviceName: string;
  payloadHex: string;
  summary: string;
  nrcHex?: string;
}

export class UdsNegativeResponseError extends Error {
  public readonly nrcDescription: string;

  constructor(
    public readonly serviceId: number,
    public readonly nrc: number,
    public readonly rawPayload: string
  ) {
    const sidHex = serviceId.toString(16).toUpperCase().padStart(2, '0');
    const nrcHex = nrc.toString(16).toUpperCase().padStart(2, '0');
    const desc = UDS_NRC_MAP[nrc] ?? `Código NRC desconocido (0x${nrcHex})`;
    super(`UDS NRC 0x${nrcHex} para servicio 0x${sidHex}: ${desc}`);
    this.name = 'UdsNegativeResponseError';
    this.nrcDescription = desc;
  }
}

export function decodeIso15031Dtc(highByte: number, midByte: number, ftbByte: number): {
  code: string;
  ftbHex: string;
} {
  const prefixMap = ['P', 'C', 'B', 'U'];
  const prefix = prefixMap[(highByte >> 6) & 0x03];
  const d1 = ((highByte >> 4) & 0x03).toString(16).toUpperCase();
  const d2 = (highByte & 0x0f).toString(16).toUpperCase();
  const d3 = ((midByte >> 4) & 0x0f).toString(16).toUpperCase();
  const d4 = (midByte & 0x0f).toString(16).toUpperCase();
  const ftbHex = ftbByte.toString(16).toUpperCase().padStart(2, '0');
  return {
    code: `${prefix}${d1}${d2}${d3}${d4}`,
    ftbHex,
  };
}

export function decodeDtcStatus(statusByte: number): DecodedDtcStatus {
  return {
    rawByte: statusByte,
    testFailed: Boolean(statusByte & 0x01),
    testFailedThisOperationCycle: Boolean(statusByte & 0x02),
    pendingDtc: Boolean(statusByte & 0x04),
    confirmedDtc: Boolean(statusByte & 0x08),
    testNotCompletedSinceLastClear: Boolean(statusByte & 0x10),
    testFailedSinceLastClear: Boolean(statusByte & 0x20),
    testNotCompletedThisOperationCycle: Boolean(statusByte & 0x40),
    warningIndicatorRequested: Boolean(statusByte & 0x80),
  };
}

export function hexToPrintableAscii(hex: string): string {
  const bytes = hexToBytes(hex);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b >= 0x20 && b <= 0x7e) {
      out += String.fromCharCode(b);
    }
  }
  return out.trim();
}

export class UdsEngine {
  private activeEcu = { name: 'Broadcast', txId: '7E0', rxId: '7E8' };
  private activeSession: UdsSessionCode = UdsSession.Default;
  private logListeners = new Set<(entry: UdsLogEntry) => void>();
  private logSeq = 0;
  private keepAliveTimer: ReturnType<typeof setInterval> | null = null;
  private useKwpTesterPresent01 = false;

  constructor(private readonly driver: StnDriver) {}

  getDriver(): StnDriver {
    return this.driver;
  }

  getActiveEcu(): { name: string; txId: string; rxId: string } {
    return { ...this.activeEcu };
  }

  getActiveSession(): UdsSessionCode {
    return this.activeSession;
  }

  onLog(listener: (entry: UdsLogEntry) => void): () => void {
    this.logListeners.add(listener);
    return () => this.logListeners.delete(listener);
  }

  private emitLog(
    direction: UdsLogEntry['direction'],
    serviceName: string,
    payloadHex: string,
    summary: string,
    nrcHex?: string
  ): void {
    const entry: UdsLogEntry = {
      id: `uds-${++this.logSeq}`,
      timestamp: Date.now(),
      ecuName: this.activeEcu.name,
      txId: this.activeEcu.txId,
      rxId: this.activeEcu.rxId,
      direction,
      serviceName,
      payloadHex,
      summary,
      nrcHex,
    };
    for (const listener of this.logListeners) {
      listener(entry);
    }
  }

  /** Selects a target ECU CAN channel (configures AT SH / AT CRA / Flow Control) */
  async selectEcu(txId: string, rxId: string, name = `ECU_${txId}`): Promise<void> {
    this.stopKeepAlive();
    const normTx = txId.trim().toUpperCase().padStart(3, '0');
    const normRx = rxId.trim().toUpperCase().padStart(3, '0');
    await this.driver.configureCanChannel({ txId: normTx, rxId: normRx });
    this.activeEcu = { name, txId: normTx, rxId: normRx };
    this.activeSession = UdsSession.Default;
    this.useKwpTesterPresent01 = false;
    this.emitLog('INFO', 'ChannelSelect', `${normTx}->${normRx}`, `Canal CAN configurado para ${name} (TX ${normTx} / RX ${normRx})`);
  }

  /** Selects standard OBD-II Functional Broadcast (TX 7DF, open RX filter) */
  async selectObd2Broadcast(): Promise<void> {
    this.stopKeepAlive();
    await this.driver.configureFunctionalObd2Channel();
    this.activeEcu = { name: 'OBD-II Broadcast (7DF)', txId: '7DF', rxId: '7E8' };
    this.activeSession = UdsSession.Default;
    this.emitLog('INFO', 'ChannelSelect', '7DF->7E*', 'Canal OBD-II Broadcast (7DF) configurado');
  }

  /**
   * Selects a legacy K-Line KWP2000 Fast Init ECU (e.g. Renault Master II X70 EDC15C3 / EDC16C3).
   * Uses ATSP5 + AT SH 81 <ecuAddr> F1 + AT FI.
   */
  async selectKwp2000Ecu(
    ecuAddressHex = '7A',
    name = `KWP2000_ECU_0x${ecuAddressHex}`
  ): Promise<void> {
    this.stopKeepAlive();
    const normAddr = ecuAddressHex.trim().toUpperCase().padStart(2, '0');
    await this.driver.configureKwp2000Channel({ ecuAddressHex: normAddr, testerAddressHex: 'F1' });
    this.activeEcu = { name, txId: `KWP:${normAddr}`, rxId: 'KWP:F1' };
    this.activeSession = UdsSession.Default;
    this.emitLog(
      'INFO',
      'Kwp2000FastInit',
      `ATSP5/81${normAddr}F1`,
      `Canal K-Line KWP2000 Fast Init inicializado para ${name} (ECU 0x${normAddr})`
    );
  }

  /**
   * Low-level UDS service request with automatic validation of positive response (SID + 0x40)
   * and NRC 0x78 (ResponsePending) handling.
   */
  async sendService(requestHex: string, timeoutMs = 4500, maxPendingRetries = 5): Promise<string> {
    const cleanReq = requestHex.replace(/\s+/g, '').toUpperCase();
    const sid = parseInt(cleanReq.slice(0, 2), 16);
    const serviceName = UDS_SERVICE_NAMES[sid] ?? `Service_0x${cleanReq.slice(0, 2)}`;

    this.emitLog('TX', serviceName, cleanReq, `Solicitud ${serviceName} (${cleanReq})`);

    let attempts = 0;
    while (attempts <= maxPendingRetries) {
      attempts++;
      const frame = await this.driver.sendCanPayload(cleanReq, timeoutMs);
      const respHex = frame.payloadHex.toUpperCase();
      const respSid = parseInt(respHex.slice(0, 2), 16);

      // Negative Response: 7F <RequestedSID> <NRC>
      if (respSid === 0x7f && respHex.length >= 6) {
        const failedSid = parseInt(respHex.slice(2, 4), 16);
        const nrc = parseInt(respHex.slice(4, 6), 16);
        const nrcHex = respHex.slice(4, 6);

        if (nrc === 0x78 && attempts <= maxPendingRetries) {
          this.emitLog('INFO', serviceName, respHex, `ECU procesando solicitud (NRC 0x78 ResponsePending), esperando...`, nrcHex);
          await new Promise((r) => setTimeout(r, 350));
          continue;
        }

        const err = new UdsNegativeResponseError(failedSid, nrc, respHex);
        this.emitLog('ERROR', serviceName, respHex, err.message, nrcHex);
        throw err;
      }

      const expectedPositiveSid = (sid + 0x40) & 0xff;
      if (respSid !== expectedPositiveSid) {
        const msg = `Respuesta UDS inesperada: esperado 0x${expectedPositiveSid.toString(16).toUpperCase()}, recibido ${respHex}`;
        this.emitLog('ERROR', serviceName, respHex, msg);
        throw new Error(msg);
      }

      this.emitLog('RX', serviceName, respHex, `Respuesta positiva ${serviceName} (${frame.elapsedMs} ms)`);
      return respHex;
    }

    throw new Error(`Se excedió el límite de reintentos NRC 0x78 para ${cleanReq}`);
  }

  /** Service 0x10 - DiagnosticSessionControl */
  async diagnosticSessionControl(session: UdsSessionCode): Promise<string> {
    const subHex = (session & 0xff).toString(16).toUpperCase().padStart(2, '0');
    const resp = await this.sendService(`10${subHex}`);
    this.activeSession = session;
    return resp;
  }

  /** Service 0x11 - ECUReset */
  async ecuReset(resetType: UdsResetCode = UdsResetType.HardReset): Promise<string> {
    const subHex = (resetType & 0xff).toString(16).toUpperCase().padStart(2, '0');
    const resp = await this.sendService(`11${subHex}`);
    this.activeSession = UdsSession.Default;
    return resp;
  }

  /**
   * Service 0x14 - ClearDiagnosticInformation.
   * Supports 3-byte UDS group/DTC (`FFFFFF` or specific 3-byte DTC) with automatic
   * KWP2000 2-byte group fallback (`14 FF 00`) for Renault KWP2000-over-CAN modules.
   */
  async clearDiagnosticInformation(groupHex = 'FFFFFF'): Promise<string> {
    const clean = groupHex.replace(/\s+/g, '').toUpperCase();
    // Allow explicit 2-byte KWP group (4 hex chars like 'FF00') or standard 3-byte UDS group/DTC (6 hex chars)
    const group = clean.length === 4 ? clean : clean.padStart(6, '0');
    try {
      return await this.sendService(`14${group}`);
    } catch (err) {
      if (
        group === 'FFFFFF' &&
        err instanceof UdsNegativeResponseError &&
        (err.nrc === 0x11 || err.nrc === 0x12 || err.nrc === 0x13 || err.nrc === 0x31)
      ) {
        return this.sendService('14FF00');
      }
      throw err;
    }
  }

  /**
   * Robust multi-protocol DTC clearing for Renault/Dacia ECUs (Active, Memorized, and Pending DTCs):
   * 1. If `specificDtcHexList` is provided (e.g. clearing only PENDIENTE DTCs), attempts targeted
   *    ISO 14229-1 single-DTC clear (`14 <3B DTC>`) first.
   * 2. Falls back to group clear (`14 FF FF FF` -> KWP2000 `14 FF 00`) trying Renault session `10 C0`,
   *    Extended `10 03`, and Default `10 01` if a session rejects `0x14`.
   * 3. For Engine ECMs (`isEngineEcm`), also executes OBD-II Mode `04` (physical + `7DF` broadcast)
   *    whenever `0x14` fails OR when pending emission codes remain after `0x14`.
   * 4. Waits briefly for ECU NVM commit before re-reading DTCs.
   */
  async clearDtcsMultiProtocol(options?: ClearDtcsOptions): Promise<ClearDtcsResult> {
    const isSim = this.driver.getTransport().kind === 'simulator';
    const settleMs = options?.settleDelayMs ?? (isSim ? 0 : 280);
    const savedEcu = this.getActiveEcu();
    const isKwpChannel = this.driver.getProtocolMode() === 'kwp2000_fast';
    const isEcm = options?.isEngineEcm ?? savedEcu.txId === '7E0';
    const methodsExecuted: string[] = [];

    const waitSettle = async () => {
      if (settleMs > 0) {
        await new Promise((r) => setTimeout(r, settleMs));
      }
    };

    const reselectIfNeeded = async () => {
      if (isKwpChannel) return;
      if (this.activeEcu.txId !== savedEcu.txId || this.activeEcu.rxId !== savedEcu.rxId) {
        await this.selectEcu(savedEcu.txId, savedEcu.rxId, savedEcu.name);
      }
    };

    const tryEnterClearSession = async () => {
      for (const sess of [UdsSession.RenaultSupplier, UdsSession.ExtendedDiagnostic]) {
        try {
          await this.diagnosticSessionControl(sess);
          return;
        } catch {
          // Try next session
        }
      }
    };

    // Phase 1: Try targeted single-DTC UDS clear if caller requested specific DTCs (e.g. pending-only)
    const specificList = (options?.specificDtcHexList ?? [])
      .map((h) => h.replace(/\s+/g, '').toUpperCase())
      .filter((h) => /^[0-9A-F]{6}$/.test(h));

    if (specificList.length > 0 && !isKwpChannel) {
      await tryEnterClearSession();
      let allSingleSucceeded = true;
      for (const dtcHex of specificList) {
        try {
          await this.sendService(`14${dtcHex}`);
          methodsExecuted.push(`UDS 14 ${dtcHex}`);
        } catch {
          allSingleSucceeded = false;
          break;
        }
      }

      if (allSingleSucceeded) {
        await waitSettle();
        const afterSingle = await this.readDtcByStatusMask(UDS_REAL_FAULT_STATUS_MASK).catch(() => []);
        const stillPresent = afterSingle.some((d) => specificList.includes(d.rawHex.toUpperCase()));
        if (!stillPresent) {
          return {
            cleared: true,
            methodUsed: 'UDS_SINGLE_DTC',
            methodsExecuted,
            remainingDtcs: afterSingle,
          };
        }
      }
    }

    // Phase 2: Full group clear (UDS 14 FF FF FF / KWP2000 14 FF 00) across sessions
    let lastError: unknown = null;
    let groupCleared = false;

    const tryGroupClearInCurrentSession = async (): Promise<'UDS_14FFFFFF' | 'KWP_14FF00' | null> => {
      if (isKwpChannel) {
        try {
          await this.sendService('14FF00');
          methodsExecuted.push('KWP 14 FF 00');
          return 'KWP_14FF00';
        } catch (err) {
          lastError = err;
          return null;
        }
      }
      try {
        await this.sendService('14FFFFFF');
        methodsExecuted.push('UDS 14 FF FF FF');
        return 'UDS_14FFFFFF';
      } catch (err) {
        lastError = err;
        if (
          err instanceof UdsNegativeResponseError &&
          (err.nrc === 0x11 || err.nrc === 0x12 || err.nrc === 0x13 || err.nrc === 0x31)
        ) {
          try {
            await this.sendService('14FF00');
            methodsExecuted.push('KWP 14 FF 00');
            return 'KWP_14FF00';
          } catch (kwpErr) {
            lastError = kwpErr;
          }
        }
        return null;
      }
    };

    let primaryMethod: ClearDtcsResult['methodUsed'] = 'UDS_14FFFFFF';

    await tryEnterClearSession();
    const res1 = await tryGroupClearInCurrentSession();
    if (res1) {
      groupCleared = true;
      primaryMethod = res1;
    } else if (!isKwpChannel) {
      // Some Renault modules reject 0x14 inside 10 C0 / 10 03 and only accept it in Default Session (10 01)
      try {
        await this.diagnosticSessionControl(UdsSession.Default);
      } catch {
        // Ignore session switch error
      }
      const res2 = await tryGroupClearInCurrentSession();
      if (res2) {
        groupCleared = true;
        primaryMethod = res2;
      }
    }

    if (groupCleared) {
      await waitSettle();
    }

    let remaining = groupCleared
      ? await this.readDtcByStatusMask(UDS_REAL_FAULT_STATUS_MASK).catch(() => [])
      : [];

    // Phase 3: On Engine ECM (7E0), run OBD-II Mode 04 if UDS/KWP clear failed OR if PENDIENTE codes still remain
    const hasPendingRemaining = remaining.some((d) => d.stateLabel === 'PENDIENTE');
    if (isEcm && !isKwpChannel && (!groupCleared || hasPendingRemaining)) {
      let obdCleared = false;
      try {
        await this.diagnosticSessionControl(UdsSession.Default).catch(() => undefined);
        await this.sendService('04', 3500, 1);
        methodsExecuted.push('OBD-II 04 (7E0)');
        obdCleared = true;
      } catch (obdErr) {
        if (!lastError) lastError = obdErr;
        // Try standard functional broadcast 7DF Mode 04 (clears pending Mode 07 emission DTCs)
        try {
          await this.selectObd2Broadcast();
          await this.sendService('04', 3500, 1);
          methodsExecuted.push('OBD-II 04 (7DF)');
          obdCleared = true;
        } catch (bcastErr) {
          if (!lastError) lastError = bcastErr;
        } finally {
          await reselectIfNeeded().catch(() => undefined);
        }
      }

      if (obdCleared) {
        await waitSettle();
        remaining = await this.readDtcByStatusMask(UDS_REAL_FAULT_STATUS_MASK).catch(() => []);
        if (!groupCleared) {
          groupCleared = true;
          primaryMethod = 'OBD2_MODE04';
        } else {
          primaryMethod = 'COMBINED';
        }
      }
    }

    if (!groupCleared) {
      throw lastError ?? new Error('La ECU rechazó el borrado de códigos de falla.');
    }

    return {
      cleared: true,
      methodUsed: methodsExecuted.length > 1 ? 'COMBINED' : primaryMethod,
      methodsExecuted,
      remainingDtcs: remaining,
    };
  }

  /** Service 0x19 02 - ReadDTCInformation (with automatic KWP2000 0x17 FF 00 fallback for Master III/II) */
  async readDtcByStatusMask(statusMask = UDS_REAL_FAULT_STATUS_MASK): Promise<DecodedDtc[]> {
    const maskHex = (statusMask & 0xff).toString(16).toUpperCase().padStart(2, '0');
    let resp: string;
    try {
      resp = await this.sendService(`1902${maskHex}`);
    } catch (err) {
      // KWP2000-over-CAN Renault ECUs (e.g. Master III Phase 1 EDC17C11/UCH/ABS) reject 0x19 with NRC 0x11
      if (err instanceof UdsNegativeResponseError && (err.nrc === 0x11 || err.nrc === 0x12)) {
        return this.readKwp2000Dtcs();
      }
      // If a strict ECU rejects 0xAF, retry with 0xFF and filter non-fault bits client-side
      if (
        statusMask !== 0xff &&
        err instanceof UdsNegativeResponseError &&
        (err.nrc === 0x31 || err.nrc === 0x12)
      ) {
        resp = await this.sendService('1902FF');
      } else {
        throw err;
      }
    }
    // Response: 59 02 <AvailabilityMask:1B> [<DTCHigh:1B><DTCMid:1B><FTB:1B><Status:1B>]*
    const body = resp.slice(6);
    const dtcs: DecodedDtc[] = [];

    for (let i = 0; i + 8 <= body.length; i += 8) {
      const chunk = body.slice(i, i + 8);
      const b1 = parseInt(chunk.slice(0, 2), 16);
      const b2 = parseInt(chunk.slice(2, 4), 16);
      const ftb = parseInt(chunk.slice(4, 6), 16);
      const statusByte = parseInt(chunk.slice(6, 8), 16);

      // Ignore ISO 14229-1 "testNotCompleted" only bytes (0x10 / 0x40 / 0x50 / 0x00) — they are NOT faults
      // and are intentionally set by the ECU right after Service 0x14 ClearDiagnosticInformation!
      if ((statusByte & UDS_REAL_FAULT_STATUS_MASK) === 0) {
        continue;
      }

      const { code, ftbHex } = decodeIso15031Dtc(b1, b2, ftb);
      const status = decodeDtcStatus(statusByte);
      const stateLabel: DecodedDtc['stateLabel'] = status.testFailed
        ? 'ACTIVO'
        : status.confirmedDtc
        ? 'MEMORIZADO'
        : 'PENDIENTE';

      dtcs.push({
        code,
        rawHex: chunk.slice(0, 6),
        ftbHex,
        status,
        stateLabel,
      });
    }

    return dtcs;
  }

  /** KWP2000 Service 0x17 FF 00 - ReadDTCByStatus (used by Renault KWP2000-over-CAN modules) */
  private async readKwp2000Dtcs(): Promise<DecodedDtc[]> {
    const resp = await this.sendService('17FF00');
    // Response: 57 <Count:1B> [<DTCHigh:1B><DTCLow:1B><Status:1B>]*
    if (resp.length < 4) return [];
    const body = resp.slice(4);
    const dtcs: DecodedDtc[] = [];
    for (let i = 0; i + 6 <= body.length; i += 6) {
      const chunk = body.slice(i, i + 6);
      const b1 = parseInt(chunk.slice(0, 2), 16);
      const b2 = parseInt(chunk.slice(2, 4), 16);
      const statusByte = parseInt(chunk.slice(4, 6), 16);
      const { code } = decodeIso15031Dtc(b1, b2, 0x00);
      const isActive = Boolean(statusByte & 0x40) || Boolean(statusByte & 0x01);
      const isStored = Boolean(statusByte & 0x20) || Boolean(statusByte & 0x08);
      dtcs.push({
        code,
        rawHex: chunk,
        ftbHex: statusByte.toString(16).toUpperCase().padStart(2, '0'),
        status: decodeDtcStatus(statusByte),
        stateLabel: isActive ? 'ACTIVO' : isStored ? 'MEMORIZADO' : 'PENDIENTE',
      });
    }
    return dtcs;
  }

  /**
   * Reads the 17-character VIN from the currently selected ECU trying all Renault diagnostic protocols:
   * 1. UDS 22 F190 (ISO 14229-1)
   * 2. Renault KWP2000-over-CAN 21 81 (DDT2000 / Master III EDC17C11, EDC17C42, UCH X62, TdB X62)
   * 3. Standard OBD-II Mode 09 PID 02 (09 02 -> 49 02 01 <VIN>)
   * 4. Retry 22 F190 / 21 81 inside Renault Diagnostic Session (10 C0) or Extended Session (10 03)
   */
  async readVinMultiProtocol(options?: { tryObd2Mode09?: boolean }): Promise<VinReadResult | null> {
    const tryRead22F190 = async (): Promise<VinReadResult | null> => {
      try {
        const res = await this.readDataByIdentifier('F190');
        const vin = extractValidVinFromHex(res.rawHex, { allowReversed: true });
        if (vin) return { vin, rawHex: res.rawHex, method: 'UDS_22F190' };
      } catch {
        // Fallback to next method
      }
      return null;
    };

    const tryReadKwp2181 = async (): Promise<VinReadResult | null> => {
      try {
        const resp = await this.sendService('2181', 3500);
        // Positive response: 61 81 <17B VIN> [2B CRC]
        const dataHex = resp.slice(4);
        const vin = extractValidVinFromHex(dataHex, { allowReversed: false });
        if (vin) return { vin, rawHex: dataHex, method: 'KWP_2181' };
      } catch {
        // Fallback to next method
      }
      return null;
    };

    const tryReadObd20902 = async (): Promise<VinReadResult | null> => {
      try {
        const resp = await this.sendService('0902', 3500);
        // Positive response: 49 02 [01] <17B VIN>
        const dataHex = resp.slice(4);
        const vin = extractValidVinFromHex(dataHex, { allowReversed: false });
        if (vin) return { vin, rawHex: dataHex, method: 'OBD2_0902' };
      } catch {
        // Fallback to next method
      }
      return null;
    };

    // 1. On ECMs, try UDS 22 F190 (with auto-reverse detection for Master III Bosch EDC17C42),
    //    and prefer native KWP 21 81 / OBD-II 09 02 if 22 F190 is unsupported or non-standard.
    const r1 = await tryRead22F190();
    if (r1) {
      // Cross-check if 22 F190 returned a 19-byte reversed buffer (like Master III EDC17C42):
      // prefer clean forward 21 81 / 09 02 raw frame if available, otherwise keep the auto-corrected VIN!
      if (r1.rawHex.length !== 34) {
        const cleanKwp = await tryReadKwp2181();
        if (cleanKwp) return cleanKwp;
        if (options?.tryObd2Mode09) {
          const cleanObd = await tryReadObd20902();
          if (cleanObd) return cleanObd;
        }
      }
      return r1;
    }

    // 2. Renault KWP2000-over-CAN 21 81 (extremely common on Master III X62 Phase 1/2!)
    const r2 = await tryReadKwp2181();
    if (r2) return r2;

    // 3. Standard OBD-II Mode 09 PID 02 (universal on all Master III ECMs 2010-2024)
    if (options?.tryObd2Mode09) {
      const r3 = await tryReadObd20902();
      if (r3) return r3;
    }

    // 4. Some Renault/Nissan (Alaskan H60A) modules require entering 10 C0, 10 03, or 10 81 before reading VIN
    for (const sess of [UdsSession.RenaultSupplier, UdsSession.ExtendedDiagnostic, UdsSession.KwpDefault]) {
      try {
        await this.diagnosticSessionControl(sess);
        const retryKwp = await tryReadKwp2181();
        if (retryKwp) return retryKwp;
        const retryUds = await tryRead22F190();
        if (retryUds) return retryUds;
        if (options?.tryObd2Mode09) {
          const retryObd = await tryReadObd20902();
          if (retryObd) return retryObd;
        }
      } catch {
        // Session not supported; try next
      }
    }

    return null;
  }

  private parseRenault24ByteIdent(
    dataHex: string,
    protocolHint: 'KWP2000_CAN'
  ): EcuIdentificationResult | null {
    if (dataHex.length < 20) return null;
    const partNumber = decodeRenaultField5Bytes(dataHex.slice(0, 10));
    const supAt6 = hexToPrintableAscii(dataHex.slice(12, 18));
    const supAt5 = hexToPrintableAscii(dataHex.slice(10, 16));
    const hasVdiagByte = /^[0-9A-Z]{3}$/.test(supAt6) && !/^[0-9A-Z]{3}$/.test(supAt5);

    const diagVersion = hasVdiagByte
      ? parseInt(dataHex.slice(10, 12), 16).toString(10)
      : undefined;
    const rawSupplier = hasVdiagByte ? supAt6 : supAt5;
    const supplierCode = /^[0-9A-Z]{2,3}$/.test(rawSupplier) ? rawSupplier : '';
    const hwStart = hasVdiagByte ? 18 : 16;
    const swStart = hwStart + 10;

    const hardwareNumber =
      dataHex.length >= hwStart + 10
        ? decodeRenaultField5Bytes(dataHex.slice(hwStart, hwStart + 10))
        : undefined;
    const softCode = dataHex.length >= swStart + 4 ? dataHex.slice(swStart, swStart + 4) : undefined;
    const versionCode =
      dataHex.length >= swStart + 8 ? dataHex.slice(swStart + 4, swStart + 8) : undefined;
    const softwareVersion =
      softCode && versionCode ? `${softCode}_${versionCode}` : softCode;

    const supplierMapped = RENAULT_SUPPLIER_CODES[supplierCode]
      ? `${RENAULT_SUPPLIER_CODES[supplierCode]} (${supplierCode})`
      : supplierCode || undefined;

    if (!partNumber && !hardwareNumber && !supplierCode) return null;

    return {
      partNumber: partNumber || undefined,
      hardwareNumber,
      softwareVersion,
      supplier: supplierMapped,
      diagVersion,
      supplierCode: supplierCode || undefined,
      softCode,
      versionCode,
      protocolHint,
    };
  }

  /**
   * Reads ECU Part Number, Hardware, Software & Supplier via:
   * 1. UDS (F187/F191/F195/F188/F194/F18A)
   * 2. Renault KWP2000-over-CAN 21 80 (ReadECUIdentification)
   * 3. Nissan/Renault Alliance 21 83 (NissanIdentification — used by all Renault Alaskan H60A/D23 ECUs)
   * 4. Retries 21 83 / 21 80 in session 10 C0 if blocked in default session
   */
  async readEcuIdentification(): Promise<EcuIdentificationResult> {
    const partRes = await this.readDataByIdentifier('F187').catch(() => null);
    const hwRes = await this.readDataByIdentifier('F191').catch(() => null);
    const swRes =
      (await this.readDataByIdentifier('F195').catch(() => null)) ??
      (await this.readDataByIdentifier('F188').catch(() => null)) ??
      (await this.readDataByIdentifier('F194').catch(() => null));
    const supRes = await this.readDataByIdentifier('F18A').catch(() => null);

    if (partRes?.ascii || hwRes?.ascii || swRes?.ascii || supRes?.ascii) {
      return {
        partNumber: partRes?.ascii || undefined,
        hardwareNumber: hwRes?.ascii || undefined,
        softwareVersion: swRes?.ascii || undefined,
        supplier: supRes?.ascii || undefined,
        protocolHint: 'UDS',
      };
    }

    // Fallback 1: Renault KWP2000-over-CAN 21 80 (ReadECUIdentification)
    try {
      const resp = await this.sendService('2180', 3500);
      const parsed = this.parseRenault24ByteIdent(resp.slice(4), 'KWP2000_CAN');
      if (parsed) return parsed;
    } catch {
      // KWP 21 80 not supported
    }

    // Fallback 2: Nissan / Renault Alliance 21 83 (NissanIdentification — Alaskan H60A/D23)
    const tryRead2183 = async (): Promise<EcuIdentificationResult | null> => {
      try {
        const resp = await this.sendService('2183', 3500);
        // Layout matches N_H60A_ECM_COMM: 61 83 + [5B Part][1B DiagId][3B Supplier][5B HW][2B SW][2B Ed]
        return this.parseRenault24ByteIdent(resp.slice(4), 'KWP2000_CAN');
      } catch {
        return null;
      }
    };

    const nissanId = await tryRead2183();
    if (nissanId) return nissanId;

    // Fallback 3: Retry 21 83 and 21 80 after opening Renault/Nissan extended session (10 C0)
    try {
      await this.diagnosticSessionControl(UdsSession.RenaultSupplier);
      const nissanRetry = await tryRead2183();
      if (nissanRetry) return nissanRetry;
      const resp80 = await this.sendService('2180', 3000);
      const parsed80 = this.parseRenault24ByteIdent(resp80.slice(4), 'KWP2000_CAN');
      if (parsed80) return parsed80;
    } catch {
      // Ignore session / ident errors
    }

    return {};
  }

  /** Service 0x22 - ReadDataByIdentifier */
  async readDataByIdentifier(didHex: string): Promise<UdsReadDidResult> {
    const did = didHex.replace(/^0x/i, '').toUpperCase().padStart(4, '0');
    const resp = await this.sendService(`22${did}`);
    // Positive response: 62 <DID_HI><DID_LO> <DATA...>
    const dataHex = resp.slice(6);
    return {
      did,
      rawHex: dataHex,
      bytes: hexToBytes(dataHex),
      ascii: hexToPrintableAscii(dataHex),
    };
  }

  /** Service 0x2E - WriteDataByIdentifier */
  async writeDataByIdentifier(didHex: string, dataHex: string): Promise<string> {
    const did = didHex.replace(/^0x/i, '').toUpperCase().padStart(4, '0');
    const cleanData = dataHex.replace(/\s+/g, '').toUpperCase();
    return this.sendService(`2E${did}${cleanData}`);
  }

  /** Service 0x27 (odd level) - SecurityAccess RequestSeed */
  async securityAccessRequestSeed(level = 0x01): Promise<string> {
    const lvlHex = (level & 0xff).toString(16).toUpperCase().padStart(2, '0');
    const resp = await this.sendService(`27${lvlHex}`);
    // Response: 67 <LVL> <SEED...>
    return resp.slice(4);
  }

  /** Service 0x27 (even level) - SecurityAccess SendKey */
  async securityAccessSendKey(level = 0x02, keyHex: string): Promise<string> {
    const lvlHex = (level & 0xff).toString(16).toUpperCase().padStart(2, '0');
    const cleanKey = keyHex.replace(/\s+/g, '').toUpperCase();
    return this.sendService(`27${lvlHex}${cleanKey}`);
  }

  /** Service 0x31 - RoutineControl */
  async routineControl(
    subfunction: UdsRoutineSubfunctionCode,
    routineIdHex: string,
    optionRecordHex = ''
  ): Promise<UdsRoutineResult> {
    const subHex = subfunction.toString(16).toUpperCase().padStart(2, '0');
    const rid = routineIdHex.replace(/^0x/i, '').toUpperCase().padStart(4, '0');
    const opt = optionRecordHex.replace(/\s+/g, '').toUpperCase();
    const resp = await this.sendService(`31${subHex}${rid}${opt}`, 6000);
    // Response: 71 <SUB> <RID_HI><RID_LO> <RoutineStatusRecord...>
    const statusRecordHex = resp.slice(8);
    return {
      subfunction,
      routineId: rid,
      statusRecordHex,
      bytes: hexToBytes(statusRecordHex),
    };
  }

  /** Service 0x3E - TesterPresent (with automatic KWP2000 3E 01 fallback for Nissan/JATCO TCMs) */
  async testerPresent(suppressPositiveResponse = false): Promise<string | null> {
    if (suppressPositiveResponse) {
      const cmd = this.useKwpTesterPresent01 ? '3E01' : '3E80';
      const frame = await this.driver.sendCanPayload(cmd, 1000).catch(() => null);
      if (
        !this.useKwpTesterPresent01 &&
        frame?.payloadHex &&
        /^7F3E12/i.test(frame.payloadHex) &&
        (this.activeSession === UdsSession.RenaultSupplier ||
          this.activeSession === UdsSession.KwpDefault)
      ) {
        this.useKwpTesterPresent01 = true;
        await this.driver.sendCanPayload('3E01', 1000).catch(() => null);
      }
      return null;
    }
    if (this.useKwpTesterPresent01) {
      return this.sendService('3E01', 2000);
    }
    try {
      return await this.sendService('3E00', 2000);
    } catch (err) {
      if (err instanceof UdsNegativeResponseError && err.nrc === 0x12) {
        this.useKwpTesterPresent01 = true;
        return this.sendService('3E01', 2000);
      }
      throw err;
    }
  }

  /**
   * Reads DTC Freeze Frame / Snapshot (19 04 <DTC3B> FF) and Extended Data (19 06 <DTC3B> FF),
   * falling back to OBD-II Mode 02 if UDS 19 04 is not supported by the ECU.
   */
  async readDtcContext(dtcRawHex6: string): Promise<DtcContextReport> {
    const dtcHex = dtcRawHex6.replace(/[^0-9A-Fa-f]/g, '').toUpperCase().slice(0, 6).padStart(6, '0');
    const fields: DtcFreezeFrameField[] = [];
    let snapshotRawHex: string | null = null;
    let extendedDataRawHex: string | null = null;
    let source: DtcContextReport['source'] = 'none';
    let occurrenceCounter: number | undefined;
    let agingCounter: number | undefined;

    // 1. UDS 19 04 <DTC:3B> FF (reportDTCSnapshotRecordByDTCNumber)
    try {
      const resp = await this.sendService(`1904${dtcHex}FF`, 4000, 1);
      // 59 04 <DTC:3B> <Status:1B> [<RecNum:1B> <NumDids:1B> (<DID:2B> <Data...>)...]
      if (resp.startsWith('5904') && resp.length > 12) {
        snapshotRawHex = resp;
        source = 'uds_1904';
        let cursor = 16; // skip 5904 (4) + DTC (6) + status (2) + recNum (2) + numDids (2)
        if (resp.length >= 16) {
          const numDids = parseInt(resp.slice(14, 16), 16);
          for (let i = 0; i < numDids && cursor + 4 <= resp.length; i++) {
            const did = resp.slice(cursor, cursor + 4);
            cursor += 4;
            const dec = SNAPSHOT_DID_DECODERS[did];
            if (!dec || cursor + dec.bytes * 2 > resp.length) {
              break;
            }
            const dataHex = resp.slice(cursor, cursor + dec.bytes * 2);
            cursor += dec.bytes * 2;
            fields.push({ did, label: dec.label, value: dec.decode(dataHex), rawHex: dataHex });
          }
        }
      }
    } catch {
      // ECU may not support 19 04 or no snapshot stored
    }

    // 2. UDS 19 06 <DTC:3B> FF (reportDTCExtDataRecordByDTCNumber)
    try {
      const resp = await this.sendService(`1906${dtcHex}FF`, 3500, 1);
      // 59 06 <DTC:3B> <Status:1B> [<RecNum:1B> <Data...>]
      if (resp.startsWith('5906') && resp.length > 12) {
        extendedDataRawHex = resp;
        if (source === 'none') source = 'uds_1906';
        // Common ISO/Renault ext record: 5906 <DTC6> <ST2> <recNum2> <occ2> <aging2>
        if (resp.length >= 16) {
          occurrenceCounter = parseInt(resp.slice(14, 16), 16);
          fields.push({
            did: 'EXT01',
            label: 'Contador de Ocurrencias',
            value: `${occurrenceCounter} vez/veces`,
            rawHex: resp.slice(14, 16),
          });
        }
        if (resp.length >= 18) {
          agingCounter = parseInt(resp.slice(16, 18), 16);
          fields.push({
            did: 'EXT02',
            label: 'Contador de Envejecimiento (Aging)',
            value: `${agingCounter}`,
            rawHex: resp.slice(16, 18),
          });
        }
      }
    } catch {
      // Ignore if not supported
    }

    // 3. Fallback: OBD-II Mode 02 Freeze Frame (for ECM 7E0 if UDS 19 04 unavailable)
    if (fields.length === 0 && this.activeEcu.txId === '7E0') {
      const obdProbes: Array<{ cmd: string; label: string; did: string; decode: (h: string) => string }> = [
        { cmd: '020C00', label: 'Régimen Motor (OBD M02)', did: 'M02_0C', decode: (h) => `${Math.round(parseInt(h.slice(6, 10), 16) / 4)} RPM` },
        { cmd: '020500', label: 'Temp. Refrigerante (OBD M02)', did: 'M02_05', decode: (h) => `${parseInt(h.slice(6, 8), 16) - 40} °C` },
        { cmd: '020D00', label: 'Velocidad (OBD M02)', did: 'M02_0D', decode: (h) => `${parseInt(h.slice(6, 8), 16)} km/h` },
        { cmd: '022300', label: 'Presión Riel (OBD M02)', did: 'M02_23', decode: (h) => `${Math.round(parseInt(h.slice(6, 10), 16) * 0.1)} bar` },
      ];
      for (const p of obdProbes) {
        try {
          const r = await this.sendService(p.cmd, 2000, 0);
          if (r.length >= 8) {
            source = 'obd_mode02';
            fields.push({ did: p.did, label: p.label, value: p.decode(r), rawHex: r.slice(6) });
          }
        } catch {
          // Ignore unsupported PID
        }
      }
    }

    return {
      dtcRawHex: dtcHex,
      snapshotRawHex,
      extendedDataRawHex,
      source,
      fields,
      occurrenceCounter,
      agingCounter,
    };
  }

  /** Starts periodic TesterPresent (3E 00) keep-alive so extended/supplier sessions don't time out */
  startKeepAlive(intervalMs = 2000): void {
    this.stopKeepAlive();
    this.keepAliveTimer = setInterval(() => {
      this.testerPresent(true).catch(() => {
        // Ignore transient keepalive errors
      });
    }, intervalMs);
  }

  stopKeepAlive(): void {
    if (this.keepAliveTimer) {
      clearInterval(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
  }
}

export interface DtcFreezeFrameField {
  did: string;
  label: string;
  value: string;
  rawHex: string;
}

export interface DtcContextReport {
  dtcRawHex: string;
  snapshotRawHex: string | null;
  extendedDataRawHex: string | null;
  source: 'uds_1904' | 'uds_1906' | 'obd_mode02' | 'none';
  fields: DtcFreezeFrameField[];
  occurrenceCounter?: number;
  agingCounter?: number;
}

/** Well-known Renault / OBD-II snapshot DID decoders for ISO 14229 0x19 0x04 Freeze Frames */
const SNAPSHOT_DID_DECODERS: Record<
  string,
  { label: string; bytes: number; decode: (hex: string) => string }
> = {
  F405: { label: 'Temp. Refrigerante (OBD)', bytes: 1, decode: (h) => `${parseInt(h, 16) - 40} °C` },
  EF05: { label: 'Temp. Refrigerante (OBD)', bytes: 1, decode: (h) => `${parseInt(h, 16) - 40} °C` },
  '2001': {
    label: 'Temp. Refrigerante Motor',
    bytes: 2,
    decode: (h) => `${(parseInt(h, 16) * 0.1 - 273).toFixed(1)} °C`,
  },
  F40C: {
    label: 'Régimen Motor (RPM)',
    bytes: 2,
    decode: (h) => `${Math.round(parseInt(h, 16) / 4)} RPM`,
  },
  '2002': {
    label: 'Régimen Motor (RPM)',
    bytes: 2,
    decode: (h) => `${Math.round(parseInt(h, 16) * 0.125)} RPM`,
  },
  F40D: { label: 'Velocidad Vehículo', bytes: 1, decode: (h) => `${parseInt(h, 16)} km/h` },
  '2003': {
    label: 'Velocidad Vehículo',
    bytes: 2,
    decode: (h) => `${(parseInt(h, 16) * 0.01).toFixed(0)} km/h`,
  },
  F442: {
    label: 'Voltaje Batería',
    bytes: 2,
    decode: (h) => `${(parseInt(h, 16) / 1000).toFixed(2)} V`,
  },
  '2005': {
    label: 'Voltaje Batería',
    bytes: 1,
    decode: (h) => `${(parseInt(h, 16) * 0.1).toFixed(1)} V`,
  },
  F423: {
    label: 'Presión Riel Common Rail',
    bytes: 2,
    decode: (h) => `${Math.round(parseInt(h, 16) * 0.1)} bar`,
  },
  '2006': { label: 'Kilometraje Vehículo', bytes: 3, decode: (h) => `${parseInt(h, 16).toLocaleString()} km` },
  F431: { label: 'Distancia desde último borrado', bytes: 2, decode: (h) => `${parseInt(h, 16)} km` },
  '242C': {
    label: 'Masa Hollín DPF (CSF)',
    bytes: 2,
    decode: (h) => `${(parseInt(h, 16) * 0.01).toFixed(1)} g`,
  },
};
