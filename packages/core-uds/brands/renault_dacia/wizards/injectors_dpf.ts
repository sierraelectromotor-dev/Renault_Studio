/**
 * Guided Wizard: Diesel Injectors Coding (IMA / C2I) & Forced DPF Regeneration.
 *
 * Targets Renault/Dacia dCi engines (K9K 1.5 dCi, M9T 2.3 dCi Master III, R9M 1.6 dCi Trafic/Alaskan)
 * on ECM TX 7E0 / RX 7E8.
 *
 * Features:
 * - Reads & validates 6-character alphanumeric IMA/C2I injector calibration codes (Cyl 1..4)
 * - Creates mandatory backup (.json + .bin) before writing new injector codes via UDS 0x2E
 * - Reads live DPF telemetry (soot mass g, coolant temp °C, differential pressure hPa, exhaust temp °C)
 * - Runs Forced DPF Regeneration routine (31 01 F040) with polling (31 03 F040) & safe abort (31 02 F040)
 */

import { UdsEngine, UdsRoutineSubfunction, UdsSession } from '../../../uds_engine';
import { BackupManager, type DidSnapshotEntry, type EcuBackupRecord } from '../../../backup_manager';
import {
  SecurityAccessManager,
  defaultSecurityAccessManager,
  getEcuDefinition,
} from '../security_access';
import type { WizardStepProgress } from './eps_wizard';

export interface InjectorCodeEntry {
  cylinder: 1 | 2 | 3 | 4;
  did: string;
  code: string;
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
const INJECTOR_DIDS: Array<{ cylinder: 1 | 2 | 3 | 4; did: string }> = [
  { cylinder: 1, did: '2101' },
  { cylinder: 2, did: '2102' },
  { cylinder: 3, did: '2103' },
  { cylinder: 4, did: '2104' },
];

/** Validates standard 6 or 7-char Renault/Delphi/Continental/Bosch IMA alphanumeric code (excludes I, O, Q) */
export function validateImaCode(rawCode: string): { valid: boolean; normalized: string; error?: string } {
  const normalized = rawCode.trim().toUpperCase();
  if (!/^[A-HJ-NPR-Z0-9]{6,7}$/.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: 'El código IMA/C2I debe tener 6 o 7 caracteres alfanuméricos válidos (sin I, O ni Q).',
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

export class InjectorsDpfWizard {
  private abortRequested = false;

  constructor(
    private readonly uds: UdsEngine,
    private readonly backupManager: BackupManager,
    private readonly securityManager: SecurityAccessManager = defaultSecurityAccessManager
  ) {}

  private async selectEcm(): Promise<void> {
    const def = getEcuDefinition('Injection_SID310_EMS3125');
    await this.uds.selectEcu(def?.txId ?? ECM_TX, def?.rxId ?? ECM_RX, def?.displayName ?? 'Inyección / ECM');
  }

  async readInjectors(): Promise<{ vin: string; injectors: InjectorCodeEntry[] }> {
    await this.selectEcm();
    const vin = (await this.uds.readDataByIdentifier('F190')).ascii;
    const injectors: InjectorCodeEntry[] = [];

    for (const item of INJECTOR_DIDS) {
      const res = await this.uds.readDataByIdentifier(item.did);
      injectors.push({
        cylinder: item.cylinder,
        did: item.did,
        code: res.ascii,
      });
    }
    return { vin, injectors };
  }

  async writeInjectors(
    newCodes: InjectorCodeEntry[],
    onProgress?: (update: WizardStepProgress) => void,
    options?: { manualSecurityKey?: string }
  ): Promise<{ success: boolean; backup: EcuBackupRecord; verified: InjectorCodeEntry[] }> {
    const report = (stepId: string, label: string, status: WizardStepProgress['status'], detail?: string) =>
      onProgress?.({ stepId, label, status, detail });

    // Validate all codes upfront
    report('validate', 'Validando formato de códigos IMA/C2I', 'running');
    const normalizedEntries: InjectorCodeEntry[] = [];
    for (const entry of newCodes) {
      const check = validateImaCode(entry.code);
      if (!check.valid) {
        report('validate', `Código inválido en Cilindro ${entry.cylinder}`, 'error', check.error);
        throw new Error(`Cilindro ${entry.cylinder}: ${check.error}`);
      }
      normalizedEntries.push({ ...entry, code: check.normalized });
    }
    report('validate', 'Códigos IMA validados', 'done');

    // Read current values & voltage
    report('backup', 'Leyendo códigos actuales y creando respaldo obligatorio (.json + .bin)', 'running');
    const current = await this.readInjectors();
    const volts = await this.uds.getDriver().readBatteryVoltage();
    if (volts < 12.0) {
      const msg = `Voltaje bajo (${volts.toFixed(1)}V). Mínimo 12.0V requerido para codificación de inyectores.`;
      report('backup', 'Voltaje insuficiente', 'error', msg);
      throw new Error(msg);
    }

    const didSnapshots: DidSnapshotEntry[] = current.injectors.map((inj) => ({
      did: inj.did,
      name: `Injector_Cyl_${inj.cylinder}`,
      rawHex: asciiToHex(inj.code),
      decodedValue: inj.code,
    }));

    const backup = await this.backupManager.createMandatoryBackup({
      vin: current.vin,
      brandPackage: 'renault_dacia',
      ecuId: 'Injection_SID310_EMS3125',
      ecuName: 'Inyección / ECM (SID310 / EMS3125)',
      txId: ECM_TX,
      rxId: ECM_RX,
      operationReason: 'Diesel Injectors IMA/C2I Coding',
      dids: didSnapshots,
    });
    report('backup', 'Respaldo obligatorio de inyectores creado', 'done', backup.jsonFileName);

    // Extended session + Security Access
    report('security', 'Sesión Extendida (10 03) y Security Access (27 01/02)', 'running');
    await this.uds.diagnosticSessionControl(UdsSession.ExtendedDiagnostic);
    await this.securityManager.unlockEcu(
      this.uds,
      'Injection_SID310_EMS3125',
      ECM_TX,
      0x01,
      options?.manualSecurityKey
    );
    report('security', 'ECM desbloqueada para escritura', 'done');

    // Write each cylinder via 2E
    report('write', 'Escribiendo códigos IMA en EEPROM ECM (2E)', 'running');
    for (const entry of normalizedEntries) {
      await this.uds.writeDataByIdentifier(entry.did, asciiToHex(entry.code));
    }
    report('write', 'Códigos IMA escritos', 'done');

    // Readback verification
    report('verify', 'Verificando lectura posterior de los 4 inyectores', 'running');
    const after = await this.readInjectors();
    for (const expected of normalizedEntries) {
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
    const sootHex = (await this.uds.readDataByIdentifier('2420')).rawHex;
    const coolantHex = (await this.uds.readDataByIdentifier('2421')).rawHex;
    const diffPressHex = (await this.uds.readDataByIdentifier('2422')).rawHex;
    const exhaustHex = (await this.uds.readDataByIdentifier('2423')).rawHex;

    return {
      sootMassGrams: Number((parseInt(sootHex, 16) * 0.1).toFixed(1)),
      coolantTempC: parseInt(coolantHex, 16) - 40,
      differentialPressureHpa: parseInt(diffPressHex, 16),
      exhaustTempPreDpfC: parseInt(exhaustHex, 16),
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

    report('start', 'Iniciando rutina de Regeneración Forzada DPF (10 03 + 31 01 F040)', 'running');
    await this.uds.diagnosticSessionControl(UdsSession.ExtendedDiagnostic);
    const startRes = await this.uds.routineControl(UdsRoutineSubfunction.StartRoutine, 'F040');
    const startPct = parseInt(startRes.statusRecordHex.slice(2, 4) || '10', 16);
    onTick?.({
      progressPercent: startPct,
      state: 'running',
      telemetry: await this.readDpfTelemetry(),
    });
    report('start', 'Regeneración forzada en curso...', 'running', `Progreso inicial: ${startPct}%`);

    for (let step = 0; step < 20; step++) {
      await new Promise((r) => setTimeout(r, pollIntervalMs));

      if (this.abortRequested) {
        await this.uds.routineControl(UdsRoutineSubfunction.StopRoutine, 'F040');
        const finalTelemetry = await this.readDpfTelemetry();
        onTick?.({ progressPercent: startPct, state: 'aborted', telemetry: finalTelemetry });
        report('start', 'Regeneración DPF abortada por el usuario', 'warning');
        return { completed: false, finalTelemetry };
      }

      const poll = await this.uds.routineControl(UdsRoutineSubfunction.RequestRoutineResults, 'F040');
      const statusByte = parseInt(poll.statusRecordHex.slice(0, 2) || '00', 16);
      const progressPct = parseInt(poll.statusRecordHex.slice(2, 4) || '64', 16);
      const telemetry = await this.readDpfTelemetry();

      const completed = statusByte === 0x00 || progressPct >= 100;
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
  }
}
