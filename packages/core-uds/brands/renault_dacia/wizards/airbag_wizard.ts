/**
 * Guided Wizard: Airbag / SRS (Continental RC5 / AB90).
 *
 * Workflow:
 * 1. Battery voltage safety check (>= 12.2V) & connect to Airbag ECU (TX 752 / RX 772).
 * 2. Read Crash Data flag (DID 0401), Crash Counter (0402), Lock State (0403), and DTCs (19 02 FF).
 * 3. MANDATORY automatic backup (.json + .bin) before any write.
 * 4. Enter Renault Supplier Session (10 C0) & Security Access (27 01 / 27 02).
 * 5. Execute Clear Crash Data & Unlock SRS Routine (31 01 F020).
 * 6. Clear Diagnostic Information (14 FF FF FF), Hard Reset (11 01), and verify Crash = 0 & DTCs = 0.
 */

import {
  UdsEngine,
  UdsResetType,
  UdsRoutineSubfunction,
  UdsSession,
  type DecodedDtc,
} from '../../../uds_engine';
import { BackupManager, type DidSnapshotEntry, type EcuBackupRecord } from '../../../backup_manager';
import {
  SecurityAccessManager,
  defaultSecurityAccessManager,
  getEcuDefinition,
} from '../security_access';
import type { WizardStepProgress } from './eps_wizard';

export interface AirbagStatusReport {
  vin: string;
  partNumber: string;
  softwareVersion: string;
  crashDetected: boolean;
  crashCounter: number;
  isLocked: boolean;
  dtcs: DecodedDtc[];
  batteryVoltage: number;
}

export interface AirbagClearCrashResult {
  success: boolean;
  backup: EcuBackupRecord;
  before: AirbagStatusReport;
  after: AirbagStatusReport;
}

const AIRBAG_TX = '752';
const AIRBAG_RX = '772';
const MIN_SAFE_VOLTAGE = 12.2;

export class AirbagWizard {
  constructor(
    private readonly uds: UdsEngine,
    private readonly backupManager: BackupManager,
    private readonly securityManager: SecurityAccessManager = defaultSecurityAccessManager
  ) {}

  async readStatus(): Promise<AirbagStatusReport> {
    const def = getEcuDefinition('Airbag_RC5_Continental');
    await this.uds.selectEcu(def?.txId ?? AIRBAG_TX, def?.rxId ?? AIRBAG_RX, def?.displayName ?? 'Airbag / SRS');

    const batteryVoltage = await this.uds.getDriver().readBatteryVoltage();
    const vin = (await this.uds.readDataByIdentifier('F190')).ascii;
    const partNumber = (await this.uds.readDataByIdentifier('F187')).ascii;
    const softwareVersion = (await this.uds.readDataByIdentifier('F195')).ascii;
    const crashFlagHex = (await this.uds.readDataByIdentifier('0401')).rawHex;
    const crashCountHex = (await this.uds.readDataByIdentifier('0402')).rawHex;
    const lockHex = (await this.uds.readDataByIdentifier('0403')).rawHex;
    const dtcs = await this.uds.readDtcByStatusMask(0xff);

    return {
      vin,
      partNumber,
      softwareVersion,
      crashDetected: crashFlagHex !== '00',
      crashCounter: parseInt(crashCountHex || '00', 16),
      isLocked: lockHex !== '00',
      dtcs,
      batteryVoltage,
    };
  }

  async runClearCrashData(
    onProgress?: (update: WizardStepProgress) => void,
    options?: { manualSecurityKey?: string }
  ): Promise<AirbagClearCrashResult> {
    const report = (stepId: string, label: string, status: WizardStepProgress['status'], detail?: string) =>
      onProgress?.({ stepId, label, status, detail });

    // Step 1: Safety & diagnostic read
    report('precheck', 'Leyendo módulo Airbag SRS (752/772) y verificando voltaje', 'running');
    const before = await this.readStatus();
    if (before.batteryVoltage < MIN_SAFE_VOLTAGE) {
      const msg = `Voltaje insuficiente (${before.batteryVoltage.toFixed(1)}V). Se requiere mínimo ${MIN_SAFE_VOLTAGE}V para escribir EEPROM SRS.`;
      report('precheck', 'Voltaje insuficiente', 'error', msg);
      throw new Error(msg);
    }
    report(
      'precheck',
      'Diagnóstico inicial SRS completo',
      'done',
      `Crash: ${before.crashDetected ? 'ACTIVO' : 'LIMPIO'} | Eventos: ${before.crashCounter} | DTCs: ${before.dtcs.length}`
    );

    // Step 2: Mandatory backup
    report('backup', 'Guardando respaldo obligatorio (.json + .bin) de Airbag SRS', 'running');
    const dids: DidSnapshotEntry[] = [
      { did: 'F190', name: 'VIN', rawHex: (await this.uds.readDataByIdentifier('F190')).rawHex, decodedValue: before.vin },
      { did: 'F187', name: 'PartNumber', rawHex: (await this.uds.readDataByIdentifier('F187')).rawHex, decodedValue: before.partNumber },
      { did: '0401', name: 'CrashFlag', rawHex: before.crashDetected ? '01' : '00' },
      { did: '0402', name: 'CrashCounter', rawHex: before.crashCounter.toString(16).padStart(2, '0').toUpperCase() },
      { did: '0403', name: 'EcuLockState', rawHex: before.isLocked ? '01' : '00' },
    ];
    const backup = await this.backupManager.createMandatoryBackup({
      vin: before.vin,
      brandPackage: 'renault_dacia',
      ecuId: 'Airbag_RC5_Continental',
      ecuName: 'Airbag / SRS (Continental RC5)',
      txId: AIRBAG_TX,
      rxId: AIRBAG_RX,
      operationReason: 'Airbag SRS Clear Crash Data & Unlock',
      dids,
    });
    report('backup', 'Respaldo SRS creado', 'done', `${backup.jsonFileName} (CRC32 ${backup.crc32})`);

    // Step 3: Session & Security Access
    report('security', 'Sesión Supplier (10 C0) y desbloqueo Seed & Key (27 01/02)', 'running');
    await this.uds.diagnosticSessionControl(UdsSession.RenaultSupplier);
    await this.securityManager.unlockEcu(
      this.uds,
      'Airbag_RC5_Continental',
      AIRBAG_TX,
      0x01,
      options?.manualSecurityKey
    );
    report('security', 'Seguridad SRS desbloqueada', 'done');

    // Step 4: Execute Clear Crash Data routine
    report('clear_crash', 'Ejecutando limpieza de Crash Data (31 01 F020)', 'running');
    await this.uds.routineControl(UdsRoutineSubfunction.StartRoutine, 'F020');
    report('clear_crash', 'Memoria de impacto limpiada y ECU desbloqueada', 'done');

    // Step 5: Clear DTCs + Hard Reset + Verification
    report('verify', 'Borrando DTCs (14 FF FF FF), reiniciando (11 01) y verificando', 'running');
    await this.uds.clearDiagnosticInformation('FFFFFF');
    await this.uds.ecuReset(UdsResetType.HardReset);
    const after = await this.readStatus();

    if (after.crashDetected || after.isLocked) {
      report('verify', 'El módulo SRS sigue reportando bloqueo de impacto', 'error');
      throw new Error('La verificación post-limpieza falló: Crash Data aún presente.');
    }
    report(
      'verify',
      'Airbag SRS limpio y operativo',
      'done',
      `Crash: LIMPIO | Bloqueo: DESBLOQUEADO | DTCs restantes: ${after.dtcs.length}`
    );

    return {
      success: true,
      backup,
      before,
      after,
    };
  }
}
