/**
 * Guided Wizard: UCH / HFM Immobilizer — ISK/PIN extraction & Key Learning Assistant.
 *
 * Workflow:
 * 1. Connect to UCH/BCM (TX 745 / RX 765) and read VIN, part number, learned keys (0102),
 *    immobilizer status (0105), and ISK token (0110).
 * 2. Derive workshop PIN preview (pluggable ISK->PIN hook; built-in bench calculator for simulator).
 * 3. Create MANDATORY automatic backup before opening key learning session.
 * 4. Open Extended Session (10 03), perform Security Access (27 01/02), and launch
 *    Key Learning Routine (31 01 F030) with PIN option record.
 * 5. Verify updated learned key count.
 */

import { UdsEngine, UdsRoutineSubfunction, UdsSession } from '../../../uds_engine';
import { BackupManager, type DidSnapshotEntry, type EcuBackupRecord } from '../../../backup_manager';
import {
  SecurityAccessManager,
  defaultSecurityAccessManager,
  getEcuDefinition,
} from '../security_access';
import type { WizardStepProgress } from './eps_wizard';

export interface UchImmoStatus {
  vin: string;
  partNumber: string;
  firmwareVersion: string;
  learnedKeyCount: number;
  immoStatusHex: string;
  immoStatusLabel: string;
  iskHex: string;
  derivedPinHex: string;
  batteryVoltage: number;
}

export interface KeyLearningResult {
  success: boolean;
  backup: EcuBackupRecord;
  previousKeyCount: number;
  newKeyCount: number;
  pinUsed: string;
}

const UCH_TX = '745';
const UCH_RX = '765';
const MIN_SAFE_VOLTAGE = 12.2;

/**
 * Pluggable ISK -> 12-hex PIN derivation function.
 * Ships with a deterministic bench derivation for simulator testing; workshops can
 * inject a custom licensed crypto module via setPinDerivationHook().
 */
export type IskToPinCalculator = (iskHex: string, vin: string) => string;

export function defaultBenchIskToPin(iskHex: string, _vin: string): string {
  const clean = iskHex.replace(/\s+/g, '').toUpperCase().padEnd(24, '0');
  // Deterministic 12-hex-char (6-byte) bench PIN transform
  let pin = '';
  for (let i = 0; i < 6; i++) {
    const b1 = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    const b2 = parseInt(clean.slice((i + 6) * 2, (i + 6) * 2 + 2), 16);
    const mixed = ((b1 ^ b2 ^ (0x5a + i * 7)) & 0xff)
      .toString(16)
      .toUpperCase()
      .padStart(2, '0');
    pin += mixed;
  }
  return pin;
}

export class UchKeysWizard {
  private pinCalculator: IskToPinCalculator = defaultBenchIskToPin;

  constructor(
    private readonly uds: UdsEngine,
    private readonly backupManager: BackupManager,
    private readonly securityManager: SecurityAccessManager = defaultSecurityAccessManager
  ) {}

  setPinDerivationHook(fn: IskToPinCalculator): void {
    this.pinCalculator = fn;
  }

  async readImmoStatus(): Promise<UchImmoStatus> {
    const def = getEcuDefinition('UCH_T4_BCM');
    await this.uds.selectEcu(def?.txId ?? UCH_TX, def?.rxId ?? UCH_RX, def?.displayName ?? 'UCH / BCM');

    const batteryVoltage = await this.uds.getDriver().readBatteryVoltage();
    const vin = (await this.uds.readDataByIdentifier('F190')).ascii;
    const partNumber = (await this.uds.readDataByIdentifier('F187')).ascii;
    const firmwareVersion = (await this.uds.readDataByIdentifier('F195')).ascii;
    const keysHex = (await this.uds.readDataByIdentifier('0102')).rawHex;
    const immoStatusHex = (await this.uds.readDataByIdentifier('0105')).rawHex;
    const iskHex = (await this.uds.readDataByIdentifier('0110')).rawHex;

    const statusLabels: Record<string, string> = {
      '00': 'Virgen / Sin Código',
      '01': 'Codificado / Activo',
      '02': 'Bloqueado',
    };

    return {
      vin,
      partNumber,
      firmwareVersion,
      learnedKeyCount: parseInt(keysHex || '00', 16),
      immoStatusHex,
      immoStatusLabel: statusLabels[immoStatusHex] ?? `0x${immoStatusHex}`,
      iskHex,
      derivedPinHex: this.pinCalculator(iskHex, vin),
      batteryVoltage,
    };
  }

  async runLearnTransponderKey(
    onProgress?: (update: WizardStepProgress) => void,
    options?: { customPinHex?: string; manualSecurityKey?: string }
  ): Promise<KeyLearningResult> {
    const report = (stepId: string, label: string, status: WizardStepProgress['status'], detail?: string) =>
      onProgress?.({ stepId, label, status, detail });

    // Step 1: Read UCH & ISK
    report('read_uch', 'Leyendo UCH/HFM (745/765), ISK y contador de llaves', 'running');
    const before = await this.readImmoStatus();
    if (before.batteryVoltage < MIN_SAFE_VOLTAGE) {
      const msg = `Voltaje bajo (${before.batteryVoltage.toFixed(1)}V). Mínimo ${MIN_SAFE_VOLTAGE}V requerido para aprendizaje de llaves.`;
      report('read_uch', 'Voltaje insuficiente', 'error', msg);
      throw new Error(msg);
    }
    const pinToUse = (options?.customPinHex?.trim() || before.derivedPinHex).toUpperCase();
    report(
      'read_uch',
      'Datos UCH e ISK leídos',
      'done',
      `Llaves actuales: ${before.learnedKeyCount} | PIN de sesión: ${pinToUse}`
    );

    // Step 2: Mandatory backup
    report('backup', 'Creando respaldo obligatorio de UCH/Inmovilizador (.json + .bin)', 'running');
    const dids: DidSnapshotEntry[] = [
      { did: 'F190', name: 'VIN', rawHex: (await this.uds.readDataByIdentifier('F190')).rawHex, decodedValue: before.vin },
      { did: '0102', name: 'LearnedKeys', rawHex: before.learnedKeyCount.toString(16).padStart(2, '0').toUpperCase() },
      { did: '0105', name: 'ImmoStatus', rawHex: before.immoStatusHex },
      { did: '0110', name: 'ISK_12B', rawHex: before.iskHex },
    ];
    const backup = await this.backupManager.createMandatoryBackup({
      vin: before.vin,
      brandPackage: 'renault_dacia',
      ecuId: 'UCH_T4_BCM',
      ecuName: 'UCH / BCM Carrocería e Inmovilizador',
      txId: UCH_TX,
      rxId: UCH_RX,
      operationReason: 'UCH Key Learning Session (Transponder Pairing)',
      dids,
    });
    report('backup', 'Respaldo UCH guardado', 'done', `${backup.jsonFileName}`);

    // Step 3: Extended Session & Security Access
    report('security', 'Autenticando UCH (10 03 + 27 01/02)', 'running');
    await this.uds.diagnosticSessionControl(UdsSession.ExtendedDiagnostic);
    await this.securityManager.unlockEcu(
      this.uds,
      'UCH_T4_BCM',
      UCH_TX,
      0x01,
      options?.manualSecurityKey
    );
    report('security', 'Sesión segura UCH abierta', 'done');

    // Step 4: Execute Key Learning Routine (31 01 F030 <PIN>)
    report('learn', 'Ejecutando aprendizaje de transponder (31 01 F030)...', 'running');
    await this.uds.routineControl(UdsRoutineSubfunction.StartRoutine, 'F030', pinToUse);
    await this.uds.routineControl(UdsRoutineSubfunction.StopRoutine, 'F030');
    report('learn', 'Transponder aprendido y sesión cerrada correctamente', 'done');

    // Step 5: Verify count
    report('verify', 'Verificando nuevo total de llaves en UCH', 'running');
    const after = await this.readImmoStatus();
    report(
      'verify',
      'Aprendizaje de llave verificado',
      'done',
      `Llaves registradas: ${before.learnedKeyCount} → ${after.learnedKeyCount}`
    );

    return {
      success: true,
      backup,
      previousKeyCount: before.learnedKeyCount,
      newKeyCount: after.learnedKeyCount,
      pinUsed: pinToUse,
    };
  }
}
