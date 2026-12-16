/**
 * Guided Wizard: Electric Power Steering (EPS / DAE TRW-JTEKT).
 *
 * Workflow:
 * 1. Safety pre-check: Battery voltage >= 12.2V via AT RV.
 * 2. Connect to EPS ECU (TX 742 / RX 762) and read identification + Immo status (DID 0301/0302/0303).
 * 3. MANDATORY automatic backup (.json + .bin) before any modification.
 * 4. Enter Renault Supplier/Extended Session (10 C0) & Security Access (27 01 / 27 02).
 * 5. Execute Virginize / Clear Immo Code routine (31 01 F010).
 * 6. Verify Immo status transitioned to VIRGIN (0x00) and perform ECU Hard Reset (11 01).
 */

import { UdsEngine, UdsResetType, UdsRoutineSubfunction, UdsSession } from '../../../uds_engine';
import { BackupManager, type DidSnapshotEntry, type EcuBackupRecord } from '../../../backup_manager';
import {
  SecurityAccessManager,
  defaultSecurityAccessManager,
  getEcuDefinition,
} from '../security_access';

export interface WizardStepProgress {
  stepId: string;
  label: string;
  status: 'running' | 'done' | 'error' | 'warning';
  detail?: string;
}

export interface EpsStatusReport {
  vin: string;
  partNumber: string;
  softwareVersion: string;
  immoStateHex: string;
  isVirgin: boolean;
  steeringOffsetHex: string;
  batteryVoltage: number;
  dtcCount: number;
}

export interface EpsVirginizeResult {
  success: boolean;
  backup: EcuBackupRecord;
  before: EpsStatusReport;
  after: EpsStatusReport;
  seedHex: string;
  keyHex: string;
}

const EPS_TX = '742';
const EPS_RX = '762';
const MIN_SAFE_VOLTAGE = 12.2;

export class EpsWizard {
  constructor(
    private readonly uds: UdsEngine,
    private readonly backupManager: BackupManager,
    private readonly securityManager: SecurityAccessManager = defaultSecurityAccessManager
  ) {}

  async readStatus(): Promise<EpsStatusReport> {
    const def = getEcuDefinition('EPS_DAE_TRW_JTEKT');
    await this.uds.selectEcu(def?.txId ?? EPS_TX, def?.rxId ?? EPS_RX, def?.displayName ?? 'EPS / DAE');

    const batteryVoltage = await this.uds.getDriver().readBatteryVoltage();
    const vin = (await this.uds.readDataByIdentifier('F190')).ascii;
    const partNumber = (await this.uds.readDataByIdentifier('F187')).ascii;
    const softwareVersion = (await this.uds.readDataByIdentifier('F195')).ascii;
    const immoStateHex = (await this.uds.readDataByIdentifier('0301')).rawHex;
    const steeringOffsetHex = (await this.uds.readDataByIdentifier('0303')).rawHex;
    const dtcs = await this.uds.readDtcByStatusMask(0xff);

    return {
      vin,
      partNumber,
      softwareVersion,
      immoStateHex,
      isVirgin: immoStateHex === '00',
      steeringOffsetHex,
      batteryVoltage,
      dtcCount: dtcs.length,
    };
  }

  async runVirginizeAndClearImmo(
    onProgress?: (update: WizardStepProgress) => void,
    options?: { manualSecurityKey?: string }
  ): Promise<EpsVirginizeResult> {
    const report = (stepId: string, label: string, status: WizardStepProgress['status'], detail?: string) =>
      onProgress?.({ stepId, label, status, detail });

    // Step 1: Read initial state & voltage safety check
    report('precheck', 'Verificación de voltaje y lectura de EPS (742/762)', 'running');
    const before = await this.readStatus();
    if (before.batteryVoltage < MIN_SAFE_VOLTAGE) {
      const msg = `Voltaje de batería insuficiente (${before.batteryVoltage.toFixed(1)}V). Se requiere mínimo ${MIN_SAFE_VOLTAGE}V (conecte cargador estabilizado).`;
      report('precheck', 'Verificación de voltaje fallida', 'error', msg);
      throw new Error(msg);
    }
    report(
      'precheck',
      'Pre-chequeo EPS aprobado',
      'done',
      `Voltaje ${before.batteryVoltage.toFixed(1)}V | Parte ${before.partNumber} | Estado: ${before.isVirgin ? 'VIRGEN' : 'CODIFICADO'}`
    );

    // Step 2: Mandatory backup BEFORE any write
    report('backup', 'Generando respaldo obligatorio (.json + .bin) de EPS', 'running');
    const didsToBackup: DidSnapshotEntry[] = [
      { did: 'F190', name: 'VIN', rawHex: (await this.uds.readDataByIdentifier('F190')).rawHex, decodedValue: before.vin },
      { did: 'F187', name: 'PartNumber', rawHex: (await this.uds.readDataByIdentifier('F187')).rawHex, decodedValue: before.partNumber },
      { did: 'F195', name: 'SoftwareVersion', rawHex: (await this.uds.readDataByIdentifier('F195')).rawHex, decodedValue: before.softwareVersion },
      { did: '0301', name: 'ImmoState', rawHex: before.immoStateHex, decodedValue: before.isVirgin ? 'VIRGIN' : 'CODED' },
      { did: '0302', name: 'ImmoLabel', rawHex: (await this.uds.readDataByIdentifier('0302')).rawHex },
      { did: '0303', name: 'SteeringAngleOffset', rawHex: before.steeringOffsetHex },
    ];
    const backup = await this.backupManager.createMandatoryBackup({
      vin: before.vin,
      brandPackage: 'renault_dacia',
      ecuId: 'EPS_DAE_TRW_JTEKT',
      ecuName: 'Dirección Asistida Eléctrica (EPS / DAE)',
      txId: EPS_TX,
      rxId: EPS_RX,
      operationReason: 'EPS Virginization / Clear Immo Code',
      dids: didsToBackup,
    });
    report('backup', 'Respaldo obligatorio guardado', 'done', `${backup.jsonFileName} (CRC32 ${backup.crc32})`);

    // Step 3: Enter Supplier/Extended session & Security Access 27 01 / 27 02
    report('security', 'Abriendo sesión Renault Supplier (10 C0) y Security Access (27 01/02)', 'running');
    await this.uds.diagnosticSessionControl(UdsSession.RenaultSupplier);
    const sec = await this.securityManager.unlockEcu(
      this.uds,
      'EPS_DAE_TRW_JTEKT',
      EPS_TX,
      0x01,
      options?.manualSecurityKey
    );
    report(
      'security',
      'Acceso de seguridad concedido',
      'done',
      sec.alreadyUnlocked ? 'ECU ya desbloqueada' : `Seed ${sec.seedHex} -> Key ${sec.keyHex}`
    );

    // Step 4: Execute Virginize / Clear Immo Code Routine (31 01 F010)
    report('virginize', 'Ejecutando rutina Clear Immo Code / Virginización (31 01 F010)', 'running');
    const routineRes = await this.uds.routineControl(UdsRoutineSubfunction.StartRoutine, 'F010');
    report('virginize', 'Rutina de virginización completada', 'done', `Respuesta rutina: ${routineRes.statusRecordHex}`);

    // Step 5: Reset ECU & verify Virgin state
    report('verify', 'Reiniciando EPS (11 01) y verificando estado VIRGEN', 'running');
    await this.uds.ecuReset(UdsResetType.HardReset);
    const after = await this.readStatus();
    if (!after.isVirgin) {
      report('verify', 'La EPS no reportó estado VIRGEN tras el reinicio', 'error');
      throw new Error('Verificación fallida: DID 0301 no cambió a 00 (VIRGEN).');
    }
    report(
      'verify',
      'EPS virginizada correctamente',
      'done',
      'Estado: VIRGEN (0x00). Al poner contacto, la UCH emparejará automáticamente el código Inmo.'
    );

    return {
      success: true,
      backup,
      before,
      after,
      seedHex: sec.seedHex,
      keyHex: sec.keyHex,
    };
  }
}
