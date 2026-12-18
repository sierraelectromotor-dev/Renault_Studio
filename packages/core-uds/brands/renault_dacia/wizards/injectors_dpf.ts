/**
 * Guided Wizard: Diesel Injectors Coding (IMA / C2I) & Forced DPF Regeneration.
 *
 * Uses official Renault DDT2000-verified diagnostic commands (verified against C:\DDT2000data\ecus):
 * - Bosch EDC17C11 / EDC17C42 / EDC17C84 (Master III X62 M9T 2.3 dCi):
 *     Read:  22 FDC4 (28B ASCII = 4x7) or individual 22 FDC5 (Cyl 1), 22 FD0E (Cyl 2),
 *            22 FD0F (Cyl 3), 22 FD10 (Cyl 4) — 7 ASCII chars each.
 *     Write: 2E FDC5 / 2E FD0E / 2E FD0F / 2E FD10 (7B ASCII each) or 2E FDC4 (28B ASCII).
 * - Bosch EDC16C36 CAN (Master II X70 G9U 2.5 dCi, 2006-2010):
 *     Read:  21 AD -> 61 AD <status:1B> <cyl1:7B> <cyl2:7B> <cyl3:7B> <cyl4:7B> (ASCII).
 *     Write: 3B AD FF <28B ASCII>.
 * - Bosch EDC16C3 / VCDD K-Line & CAN (Master II X70 / Trafic II X83, 2003-2006):
 *     Read:  21 DA -> 61 DA <status:1B> <cyl1:6B> <cyl2:6B> <cyl3:6B> <cyl4:6B> (ASCII).
 *     Write: 3B DA FF <24B ASCII>.
 * - Continental SID305 / SID307 / SID309 / SID310 (K9K 1.5 dCi / R9M):
 *     Read:  21 AD -> 61 AD <status:1B> <cyl1:6B> <cyl2:6B> <cyl3:6B> <cyl4:6B> (ASCII).
 *     Write: 3B AD FF <24B ASCII>.
 *
 * NOTE: Legacy placeholder DIDs 22 21 01..04 were intentionally REMOVED because on real
 * Renault EDC17/SID3xx ECUs those DIDs store Oil Wear Estimation (oil drain history),
 * NOT injector calibration codes.
 */

import {
  UdsEngine,
  UdsNegativeResponseError,
  UdsRoutineSubfunction,
  UdsSession,
  hexToPrintableAscii,
} from '../../../uds_engine';
import { BackupManager, type DidSnapshotEntry, type EcuBackupRecord } from '../../../backup_manager';
import {
  SecurityAccessManager,
  defaultSecurityAccessManager,
} from '../security_access';
import type { WizardStepProgress } from './eps_wizard';

export type InjectorProtocolId =
  | 'bosch_edc17_uds'
  | 'bosch_edc16c36_kwp'
  | 'bosch_edc16_vcdd_kwp'
  | 'continental_sid3xx_kwp';

export interface InjectorCodeEntry {
  cylinder: 1 | 2 | 3 | 4;
  /** Read/Write DID or KWP command label (e.g. "FDC5", "FD0E", "21AD#1", "21DA#1") */
  did: string;
  /** Decoded ASCII IMA/C2I code */
  code: string;
  /** Raw uppercase hex bytes for technician verification */
  rawHex?: string;
}

export interface ReadInjectorsResult {
  vin: string;
  protocol: InjectorProtocolId;
  protocolLabel: string;
  codeLength: 6 | 7;
  injectors: InjectorCodeEntry[];
  /** Optional status byte returned at byte 3 of KWP 21 AD / 21 DA frames */
  statusByteHex?: string;
}

export interface DpfTelemetry {
  sootMassGrams: number;
  coolantTempC: number;
  differentialPressureHpa: number;
  exhaustTempPreDpfC: number;
  batteryVoltage: number;
}

export interface DpfRegenTick {
  progressPercent: number;
  state: 'running' | 'completed' | 'aborted';
  telemetry: DpfTelemetry;
}

const ECM_TX = '7E0';
const ECM_RX = '7E8';

/** Official Renault DDT2000 individual IMA DIDs for Bosch EDC17C11 / EDC17C42 / EDC17C84 */
export const EDC17_IMA_DIDS: ReadonlyArray<{ cylinder: 1 | 2 | 3 | 4; did: string }> = [
  { cylinder: 1, did: 'FDC5' },
  { cylinder: 2, did: 'FD0E' },
  { cylinder: 3, did: 'FD0F' },
  { cylinder: 4, did: 'FD10' },
];

export const EDC17_IMA_ALL_DID = 'FDC4';

const PROTOCOL_LABELS: Record<InjectorProtocolId, string> = {
  bosch_edc17_uds: 'Bosch EDC17C11/C42/C84 (UDS 22 FDC4 / FDC5·FD0E·FD0F·FD10 · 7 car.)',
  bosch_edc16c36_kwp: 'Bosch EDC16C36 (KWP 21 AD / 3B AD · 7 car.)',
  bosch_edc16_vcdd_kwp: 'Bosch EDC16C3 / VCDD (KWP 21 DA / 3B DA · 6 car.)',
  continental_sid3xx_kwp: 'Continental SID3xx (KWP 21 AD / 3B AD · 6 car.)',
};

/** Validates standard 6 or 7-char Renault/Bosch/Continental/Delphi IMA/C2I alphanumeric code (allows I, e.g. Bosch 8P1PCIB; excludes O, Q) */
export function validateImaCode(
  rawCode: string,
  expectedLength?: 6 | 7
): { valid: boolean; normalized: string; error?: string } {
  const normalized = rawCode.trim().toUpperCase();
  if (expectedLength && normalized.length !== expectedLength) {
    return {
      valid: false,
      normalized,
      error: `Esta ECU requiere códigos IMA de exactamente ${expectedLength} caracteres.`,
    };
  }
  if (!/^[A-NPR-Z0-9]{6,7}$/.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: 'El código IMA/C2I debe tener 6 o 7 caracteres alfanuméricos válidos (sin O ni Q).',
    };
  }
  return { valid: true, normalized };
}

function asciiToHex(str: string): string {
  let out = '';
  for (let i = 0; i < str.length; i++) {
    out += str.charCodeAt(i).toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

/** Verifies every byte in a hex slice is printable ASCII alphanumeric/valid IMA/C2I char (or placeholder 'A'/'0'/'F') */
function isPlausibleImaAsciiHex(hexSlice: string, charLen: 6 | 7): boolean {
  if (hexSlice.length !== charLen * 2) return false;
  for (let i = 0; i < hexSlice.length; i += 2) {
    const b = parseInt(hexSlice.slice(i, i + 2), 16);
    const isDigit = b >= 0x30 && b <= 0x39; // 0-9
    const isUpper = b >= 0x41 && b <= 0x5a; // A-Z
    const isLower = b >= 0x61 && b <= 0x7a; // a-z
    if (!isDigit && !isUpper && !isLower) {
      return false;
    }
  }
  return true;
}

export class InjectorsDpfWizard {
  private abortRequested = false;
  private lastDetectedProtocol: InjectorProtocolId | null = null;
  private lastCodeLength: 6 | 7 | null = null;

  constructor(
    private readonly uds: UdsEngine,
    private readonly backupManager: BackupManager,
    private readonly securityManager: SecurityAccessManager = defaultSecurityAccessManager
  ) {}

  private async selectEcm(): Promise<void> {
    // Preserve active K-Line KWP2000 session (e.g. Master II EDC16C3 on bench via ATSP5)
    if (this.uds.getDriver().getProtocolMode() === 'kwp2000_fast') {
      return;
    }
    await this.uds.selectEcu(ECM_TX, ECM_RX, 'Inyección / ECM');
  }

  private async readVinSafe(): Promise<string> {
    try {
      const u = await this.uds.readDataByIdentifier('F190');
      if (u.ascii.length >= 17) return u.ascii.slice(0, 17);
    } catch {
      // Fallback to KWP2000 21 81 (EDC16C36 / EDC16C3)
    }
    try {
      const resp = await this.uds.sendService('2181', 3000, 1);
      if (resp.startsWith('6181') && resp.length >= 38) {
        const ascii = hexToPrintableAscii(resp.slice(4, 38));
        if (ascii.length >= 17) return ascii.slice(0, 17);
      }
    } catch {
      // Ignore if VIN unavailable
    }
    return 'UNKNOWNVIN';
  }

  /**
   * Auto-detects the ECM's official Renault IMA/C2I protocol and reads all 4 injector codes.
   * Rejects non-ASCII/wrong-length payloads so unrelated DIDs (e.g. SID310 1-bit fuel heater
   * at 22 FDC4 or oil drain history at 22 21 01..04) are never mistaken for IMA codes.
   */
  async readInjectors(): Promise<ReadInjectorsResult> {
    await this.selectEcm();
    const vin = await this.readVinSafe();

    // Optional: read supplier/hardware hint to avoid wasted probes on KWP-only ECUs
    const supplier = (await this.uds.readDataByIdentifier('F18A').catch(() => null))?.ascii.toUpperCase() ?? '';
    const partNum = (await this.uds.readDataByIdentifier('F187').catch(() => null))?.ascii.toUpperCase() ?? '';
    const isEdc16Hint = /EDC16|8200635663|028101/.test(`${supplier} ${partNum}`);
    const isKLine = this.uds.getDriver().getProtocolMode() === 'kwp2000_fast';

    const probeOrder: Array<() => Promise<ReadInjectorsResult | null>> =
      isKLine || isEdc16Hint
        ? [
            () => this.tryReadKwpBlock('AD', vin),
            () => this.tryReadKwpBlock('DA', vin),
            () => this.tryReadEdc17Uds(vin),
          ]
        : [
            () => this.tryReadEdc17Uds(vin),
            () => this.tryReadKwpBlock('AD', vin),
            () => this.tryReadKwpBlock('DA', vin),
          ];

    for (const probe of probeOrder) {
      const result = await probe();
      if (result) {
        this.lastDetectedProtocol = result.protocol;
        this.lastCodeLength = result.codeLength;
        return result;
      }
    }

    throw new Error(
      'No se pudieron leer los códigos IMA/C2I con ningún protocolo Renault soportado (EDC17 UDS 22 FDC4/FDC5·FD0E·FD0F·FD10, EDC16C36 KWP 21 AD, EDC16C3 KWP 21 DA). Verifique que la ECM esté en contacto o compruebe el XML DDT2000 de su motor en la consola UDS.'
    );
  }

  private async tryReadEdc17Uds(vin: string): Promise<ReadInjectorsResult | null> {
    // 1. Read individual EDC17 DIDs FIRST: FDC5 (Cyl 1), FD0E (Cyl 2), FD0F (Cyl 3), FD10 (Cyl 4).
    // IMPORTANT: On real Bosch EDC17C42, combined DID 22 FDC4 is stored in firing order (1-3-4-2),
    // NOT sequential 1-2-3-4 — reading individual DIDs guarantees exact physical cylinder order.
    try {
      const injectors: InjectorCodeEntry[] = [];
      for (const item of EDC17_IMA_DIDS) {
        const res = await this.uds.readDataByIdentifier(item.did);
        const hex = res.rawHex.slice(0, 14);
        if (!isPlausibleImaAsciiHex(hex, 7)) {
          throw new Error('non-ascii');
        }
        injectors.push({
          cylinder: item.cylinder,
          did: item.did,
          code: hexToPrintableAscii(hex).toUpperCase(),
          rawHex: hex,
        });
      }
      return {
        vin,
        protocol: 'bosch_edc17_uds',
        protocolLabel: PROTOCOL_LABELS.bosch_edc17_uds,
        codeLength: 7,
        injectors,
      };
    } catch {
      // Fall through to combined 22 FDC4 read mapped in Bosch firing order (1-3-4-2)
    }

    // 2. Fallback: combined 22 FDC4 (28 bytes ASCII = 56 hex chars) in firing order [Cyl1, Cyl3, Cyl4, Cyl2]
    try {
      const allRes = await this.uds.readDataByIdentifier(EDC17_IMA_ALL_DID);
      if (allRes.rawHex.length >= 56) {
        const payload = allRes.rawHex.slice(0, 56);
        const rawSlices = [0, 1, 2, 3].map((i) => payload.slice(i * 14, (i + 1) * 14));
        if (rawSlices.every((hex) => isPlausibleImaAsciiHex(hex, 7))) {
          // Map firing-order index -> physical cylinder: 0->Cyl1, 3->Cyl2, 1->Cyl3, 2->Cyl4
          const firingOrderToCylIdx = [0, 3, 1, 2];
          return {
            vin,
            protocol: 'bosch_edc17_uds',
            protocolLabel: PROTOCOL_LABELS.bosch_edc17_uds,
            codeLength: 7,
            injectors: EDC17_IMA_DIDS.map((item, cylIdx) => {
              const hex = rawSlices[firingOrderToCylIdx[cylIdx]];
              return {
                cylinder: item.cylinder,
                did: item.did,
                code: hexToPrintableAscii(hex).toUpperCase(),
                rawHex: hex,
              };
            }),
          };
        }
      }
    } catch {
      // Not EDC17 UDS
    }

    return null;
  }

  private async tryReadKwpBlock(
    lid: 'AD' | 'DA',
    vin: string
  ): Promise<ReadInjectorsResult | null> {
    try {
      const resp = await this.uds.sendService(`21${lid}`, 3500, 1);
      const expectedPrefix = `61${lid}`;
      if (!resp.startsWith(expectedPrefix)) return null;

      // Byte 1-2: 61 <LID> (chars 0..3)
      // Byte 3: Status byte (chars 4..5)
      // Byte 4+: 4 injector codes (either 4x7 = 28 bytes = 56 hex chars, or 4x6 = 24 bytes = 48 hex chars)
      const statusByteHex = resp.slice(4, 6);
      const dataHex = resp.slice(6);

      const candidateLengths: Array<7 | 6> = lid === 'AD' ? [7, 6] : [6];
      for (const charLen of candidateLengths) {
        const neededChars = charLen * 2 * 4;
        if (dataHex.length >= neededChars) {
          const block = dataHex.slice(0, neededChars);
          const slices: string[] = [];
          for (let i = 0; i < 4; i++) {
            slices.push(block.slice(i * charLen * 2, (i + 1) * charLen * 2));
          }
          if (slices.every((s) => isPlausibleImaAsciiHex(s, charLen))) {
            const protocol: InjectorProtocolId =
              lid === 'DA'
                ? 'bosch_edc16_vcdd_kwp'
                : charLen === 7
                ? 'bosch_edc16c36_kwp'
                : 'continental_sid3xx_kwp';

            return {
              vin,
              protocol,
              protocolLabel: PROTOCOL_LABELS[protocol],
              codeLength: charLen,
              statusByteHex,
              injectors: slices.map((hex, idx) => ({
                cylinder: (idx + 1) as 1 | 2 | 3 | 4,
                did: `21${lid}#${idx + 1}`,
                code: hexToPrintableAscii(hex).toUpperCase(),
                rawHex: hex,
              })),
            };
          }
        }
      }
      return null;
    } catch {
      return null;
    }
  }

  private async writeWithOptionalSecurity(
    writeFn: () => Promise<void>,
    ecuId: string,
    manualSecurityKey?: string
  ): Promise<void> {
    try {
      await writeFn();
    } catch (err) {
      // Only invoke 0x27 Seed & Key if the ECU explicitly rejects with NRC 0x33 (securityAccessDenied).
      // Many Renault EDC16/EDC17 ECUs accept IMA coding directly in session 10 03 / 10 C0;
      // avoiding unnecessary 0x27 attempts prevents triggering NRC 0x36 lockout on real ECUs.
      if (err instanceof UdsNegativeResponseError && err.nrc === 0x33) {
        await this.securityManager.unlockEcu(this.uds, ecuId, ECM_TX, 0x01, manualSecurityKey);
        await writeFn();
        return;
      }
      throw err;
    }
  }

  async writeInjectors(
    newCodes: InjectorCodeEntry[],
    onProgress?: (update: WizardStepProgress) => void,
    options?: { manualSecurityKey?: string; protocol?: InjectorProtocolId }
  ): Promise<{ success: boolean; backup: EcuBackupRecord; verified: InjectorCodeEntry[] }> {
    const report = (stepId: string, label: string, status: WizardStepProgress['status'], detail?: string) =>
      onProgress?.({ stepId, label, status, detail });

    // Read current values & detect protocol if not already known
    report('backup', 'Leyendo códigos actuales y detectando protocolo IMA...', 'running');
    const current = await this.readInjectors();
    const protocol = options?.protocol ?? this.lastDetectedProtocol ?? current.protocol;
    const expectedLen: 6 | 7 =
      protocol === 'bosch_edc17_uds' || protocol === 'bosch_edc16c36_kwp'
        ? 7
        : this.lastCodeLength ?? current.codeLength;

    // Validate all codes upfront against exact expected length
    report('validate', `Validando formato de códigos IMA/C2I (${expectedLen} caracteres)`, 'running');
    const normalizedEntries: InjectorCodeEntry[] = [];
    for (const entry of newCodes) {
      const check = validateImaCode(entry.code, expectedLen);
      if (!check.valid) {
        report('validate', `Código inválido en Cilindro ${entry.cylinder}`, 'error', check.error);
        throw new Error(`Cilindro ${entry.cylinder}: ${check.error}`);
      }
      normalizedEntries.push({ ...entry, code: check.normalized });
    }
    if (normalizedEntries.length !== 4) {
      throw new Error('Se requieren los 4 códigos de cilindro (1 a 4) para escribir IMA/C2I.');
    }
    report('validate', `Códigos IMA validados (${expectedLen} car.)`, 'done');

    const volts = await this.uds.getDriver().readBatteryVoltage();
    if (volts < 12.0) {
      const msg = `Voltaje bajo (${volts.toFixed(1)}V). Mínimo 12.0V requerido para codificación de inyectores.`;
      report('backup', 'Voltaje insuficiente', 'error', msg);
      throw new Error(msg);
    }

    const didSnapshots: DidSnapshotEntry[] = current.injectors.map((inj) => ({
      did: inj.did,
      name: `Injector_Cyl_${inj.cylinder}`,
      rawHex: inj.rawHex ?? asciiToHex(inj.code),
      decodedValue: inj.code,
    }));

    const backup = await this.backupManager.createMandatoryBackup({
      vin: current.vin,
      brandPackage: 'renault_dacia',
      ecuId: protocol === 'bosch_edc17_uds' ? 'Injection_Master3_M9T' : 'Injection_EDC16C36_Master2',
      ecuName: PROTOCOL_LABELS[protocol],
      txId: ECM_TX,
      rxId: ECM_RX,
      operationReason: `Diesel Injectors IMA/C2I Coding (${protocol})`,
      dids: didSnapshots,
    });
    report('backup', 'Respaldo obligatorio de inyectores creado', 'done', backup.jsonFileName);

    // Open Extended Session (10 03, fallback to 10 C0 on KWP EDC16)
    report('session', 'Abriendo sesión diagnóstica extendida (10 03 / 10 C0)', 'running');
    try {
      await this.uds.diagnosticSessionControl(UdsSession.ExtendedDiagnostic);
    } catch {
      await this.uds.diagnosticSessionControl(UdsSession.RenaultSupplier);
    }
    report('session', 'Sesión extendida abierta', 'done');

    // Order strictly Cyl 1..4
    const ordered = [...normalizedEntries].sort((a, b) => a.cylinder - b.cylinder);
    const ecuId =
      protocol === 'bosch_edc17_uds' ? 'Injection_Master3_M9T' : 'Injection_EDC16C36_Master2';

    report('write', `Escribiendo códigos IMA (${PROTOCOL_LABELS[protocol]})`, 'running');
    if (protocol === 'bosch_edc17_uds') {
      await this.writeWithOptionalSecurity(
        async () => {
          for (const item of EDC17_IMA_DIDS) {
            const entry = ordered.find((e) => e.cylinder === item.cylinder)!;
            await this.uds.writeDataByIdentifier(item.did, asciiToHex(entry.code));
          }
        },
        ecuId,
        options?.manualSecurityKey
      );
    } else if (protocol === 'bosch_edc16c36_kwp' || protocol === 'continental_sid3xx_kwp') {
      const payloadAll = ordered.map((e) => asciiToHex(e.code)).join('');
      await this.writeWithOptionalSecurity(
        async () => {
          await this.uds.sendService(`3BADFF${payloadAll}`, 5000);
        },
        ecuId,
        options?.manualSecurityKey
      );
    } else if (protocol === 'bosch_edc16_vcdd_kwp') {
      const payloadAll = ordered.map((e) => asciiToHex(e.code)).join('');
      await this.writeWithOptionalSecurity(
        async () => {
          await this.uds.sendService(`3BDAFF${payloadAll}`, 5000);
        },
        ecuId,
        options?.manualSecurityKey
      );
    }
    report('write', 'Códigos IMA escritos en ECM', 'done');

    // Readback verification
    report('verify', 'Verificando lectura posterior de los 4 inyectores', 'running');
    const after = await this.readInjectors();
    for (const expected of ordered) {
      const actual = after.injectors.find((i) => i.cylinder === expected.cylinder);
      if (!actual || actual.code !== expected.code) {
        report('verify', `Discrepancia al verificar Cilindro ${expected.cylinder}`, 'error');
        throw new Error(
          `Verificación fallida en Cilindro ${expected.cylinder}: esperado ${expected.code}, leído ${actual?.code}`
        );
      }
    }
    report('verify', 'Codificación IMA/C2I verificada al 100%', 'done');

    return {
      success: true,
      backup,
      verified: after.injectors,
    };
  }

  async readDpfTelemetry(): Promise<DpfTelemetry> {
    await this.selectEcm();
    const batteryVoltage = await this.uds.getDriver().readBatteryVoltage();

    // Official Renault EDC17C42/C11/C84 DDT2000 DIDs:
    // - 22 242C: Soot mass in CSF (uint16 / 100, g)
    // - 22 F405: Engine coolant temp OBD (uint8 - 40, °C) — fallback 22 2001 (uint16 * 0.1 - 273, °C)
    // - 22 2542: CSF particulate differential pressure (uint16 - 32768, hPa)
    // - 22 2442: CSF upstream temperature ((uint16 - 2730) / 10, °C)
    const sootHex = (await this.uds.readDataByIdentifier('242C')).rawHex;
    let coolantTempC: number;
    try {
      const ectObdHex = (await this.uds.readDataByIdentifier('F405')).rawHex;
      coolantTempC = parseInt(ectObdHex.slice(0, 2), 16) - 40;
    } catch {
      const ectNativeHex = (await this.uds.readDataByIdentifier('2001')).rawHex;
      coolantTempC = Math.round(parseInt(ectNativeHex.slice(0, 4), 16) * 0.1 - 273);
    }
    const diffPressHex = (await this.uds.readDataByIdentifier('2542')).rawHex;
    const exhaustHex = (await this.uds.readDataByIdentifier('2442')).rawHex;

    return {
      sootMassGrams: Number((parseInt(sootHex.slice(0, 4), 16) * 0.01).toFixed(1)),
      coolantTempC,
      differentialPressureHpa: parseInt(diffPressHex.slice(0, 4), 16) - 32768,
      exhaustTempPreDpfC: Math.round((parseInt(exhaustHex.slice(0, 4), 16) - 2730) * 0.1),
      batteryVoltage,
    };
  }

  requestAbortDpfRegen(): void {
    this.abortRequested = true;
  }

  async runForcedDpfRegeneration(
    onTick?: (tick: DpfRegenTick) => void,
    onProgress?: (update: WizardStepProgress) => void,
    pollIntervalMs = 450
  ): Promise<{ completed: boolean; finalTelemetry: DpfTelemetry }> {
    this.abortRequested = false;
    const report = (stepId: string, label: string, status: WizardStepProgress['status'], detail?: string) =>
      onProgress?.({ stepId, label, status, detail });

    report('precheck', 'Verificando condiciones previas de Regeneración DPF', 'running');
    const pre = await this.readDpfTelemetry();
    if (pre.batteryVoltage < 12.0) {
      const msg = `Voltaje insuficiente (${pre.batteryVoltage.toFixed(1)}V). Motor en ralentí y >=12.0V requeridos.`;
      report('precheck', 'Condiciones DPF no cumplidas', 'error', msg);
      throw new Error(msg);
    }
    if (pre.coolantTempC < 60) {
      const msg = `Temperatura de refrigerante baja (${pre.coolantTempC}°C). Caliente el motor por encima de 60°C.`;
      report('precheck', 'Motor frío', 'error', msg);
      throw new Error(msg);
    }
    report(
      'precheck',
      'Condiciones DPF verificadas',
      'done',
      `Hollín: ${pre.sootMassGrams} g | Refrigerante: ${pre.coolantTempC}°C | ΔP: ${pre.differentialPressureHpa} hPa`
    );

    report('start', 'Abriendo sesión Renault (10 C0 / 10 03) e iniciando Regeneración DPF (31 0D 00)', 'running');
    try {
      await this.uds.diagnosticSessionControl(UdsSession.RenaultSupplier);
    } catch {
      await this.uds.diagnosticSessionControl(UdsSession.ExtendedDiagnostic);
    }
    this.uds.startKeepAlive(1800);

    // Official Renault EDC17C42 FAP regeneration uses KWP-style 1-byte RoutineLocalIdentifier:
    //   Start:  31 0D 00 -> 71 0D <status> (01=in progress, 02=complete OK, 03=complete NOK)
    //   Status: 31 0D 01 -> 71 0D <status>
    //   Stop:   32 0D 00 -> 72 0D <status>
    // Falls back to legacy 2-byte UDS 31 01 F040 only if the ECU rejects 31 0D with 0x11/0x12/0x31.
    let useKwp0D = true;
    let startPct = 10;
    try {
      const startResp = await this.uds.sendService('310D00', 6000);
      const st = parseInt(startResp.slice(4, 6) || '01', 16);
      if (st === 0x03) {
        this.uds.stopKeepAlive();
        const msg = 'La ECU rechazó/abortó la regeneración DPF (31 0D 00 → estado 0x03 NOK). Verifique DTCs activos y condiciones.';
        report('start', 'Regeneración DPF rechazada', 'error', msg);
        throw new Error(msg);
      }
      startPct = st === 0x02 ? 100 : 15;
    } catch (err) {
      if (
        err instanceof UdsNegativeResponseError &&
        [0x11, 0x12, 0x31].includes(err.nrc)
      ) {
        useKwp0D = false;
        const startRes = await this.uds.routineControl(UdsRoutineSubfunction.StartRoutine, 'F040');
        startPct = parseInt(startRes.statusRecordHex.slice(2, 4) || '10', 16);
      } else {
        this.uds.stopKeepAlive();
        throw err;
      }
    }

    onTick?.({
      progressPercent: startPct,
      state: startPct >= 100 ? 'completed' : 'running',
      telemetry: await this.readDpfTelemetry(),
    });
    report(
      'start',
      `Regeneración forzada en curso (${useKwp0D ? '31 0D' : '31 01 F040'})...`,
      'running',
      `Progreso inicial: ${startPct}%`
    );

    try {
      for (let step = 0; step < 40; step++) {
        await new Promise((r) => setTimeout(r, pollIntervalMs));

        if (this.abortRequested) {
          if (useKwp0D) {
            await this.uds.sendService('320D00', 4000).catch(() => undefined);
          } else {
            await this.uds.routineControl(UdsRoutineSubfunction.StopRoutine, 'F040').catch(() => undefined);
          }
          const finalTelemetry = await this.readDpfTelemetry();
          onTick?.({ progressPercent: startPct, state: 'aborted', telemetry: finalTelemetry });
          report('start', 'Regeneración DPF abortada por el usuario', 'warning');
          return { completed: false, finalTelemetry };
        }

        let completed = false;
        let failedNok = false;
        let progressPct = Math.min(95, startPct + (step + 1) * 15);

        if (useKwp0D) {
          const pollResp = await this.uds.sendService('310D01', 5000);
          const st = parseInt(pollResp.slice(4, 6) || '01', 16);
          if (st === 0x02) {
            completed = true;
            progressPct = 100;
          } else if (st === 0x03) {
            failedNok = true;
          }
        } else {
          const poll = await this.uds.routineControl(UdsRoutineSubfunction.RequestRoutineResults, 'F040');
          const statusByte = parseInt(poll.statusRecordHex.slice(0, 2) || '00', 16);
          progressPct = parseInt(poll.statusRecordHex.slice(2, 4) || '64', 16);
          completed = statusByte === 0x00 || progressPct >= 100;
        }

        const telemetry = await this.readDpfTelemetry();

        if (failedNok) {
          onTick?.({ progressPercent: progressPct, state: 'aborted', telemetry });
          report('start', 'Regeneración DPF detenida por la ECU (0x03 NOK)', 'error');
          return { completed: false, finalTelemetry: telemetry };
        }

        onTick?.({
          progressPercent: completed ? 100 : progressPct,
          state: completed ? 'completed' : 'running',
          telemetry,
        });

        if (completed) {
          report(
            'start',
            'Regeneración DPF completada exitosamente',
            'done',
            `Hollín final: ${telemetry.sootMassGrams} g | ΔP: ${telemetry.differentialPressureHpa} hPa`
          );
          return { completed: true, finalTelemetry: telemetry };
        }
      }

      const finalTelemetry = await this.readDpfTelemetry();
      return { completed: false, finalTelemetry };
    } finally {
      this.uds.stopKeepAlive();
    }
  }
}
