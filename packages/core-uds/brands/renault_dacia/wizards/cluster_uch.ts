/**
 * Guided Wizard: Visual ON/OFF Configuration for Instrument Cluster (TdB) and UCH / BCM.
 *
 * Reads all boolean coding DIDs defined in ecu_definitions.json for Cluster (743/763)
 * and UCH (745/765), lets the user toggle options visually, creates a MANDATORY backup
 * (.json + .bin) of every modified ECU before writing via UDS 0x2E, and performs
 * ECU Reset (11 01) so changes take effect immediately.
 */

import { UdsEngine, UdsResetType, UdsSession } from '../../../uds_engine';
import { BackupManager, type DidSnapshotEntry, type EcuBackupRecord } from '../../../backup_manager';
import { getEcuDefinition } from '../security_access';
import type { WizardStepProgress } from './eps_wizard';

export type CodingTargetEcu = 'Cluster_TdB_X52_XJD' | 'UCH_T4_BCM';

export interface CodingFeatureState {
  ecuId: CodingTargetEcu;
  ecuLabel: string;
  did: string;
  name: string;
  enabled: boolean;
  rawHex: string;
}

export interface CodingChangeRequest {
  ecuId: CodingTargetEcu;
  did: string;
  enabled: boolean;
}

export interface ApplyCodingResult {
  success: boolean;
  backups: EcuBackupRecord[];
  appliedCount: number;
  updatedFeatures: CodingFeatureState[];
}

export class ClusterUchWizard {
  constructor(
    private readonly uds: UdsEngine,
    private readonly backupManager: BackupManager
  ) {}

  async readAllCodingFeatures(): Promise<CodingFeatureState[]> {
    const targets: CodingTargetEcu[] = ['Cluster_TdB_X52_XJD', 'UCH_T4_BCM'];
    const features: CodingFeatureState[] = [];

    for (const ecuId of targets) {
      const def = getEcuDefinition(ecuId);
      if (!def) continue;

      await this.uds.selectEcu(def.txId, def.rxId, def.displayName);
      const codingDids = def.dids.filter((d) => d.category === 'coding' && d.dataType === 'boolean');

      for (const didDef of codingDids) {
        const res = await this.uds.readDataByIdentifier(didDef.did);
        const val = parseInt(res.rawHex.slice(0, 2) || '00', 16);
        features.push({
          ecuId,
          ecuLabel: ecuId === 'Cluster_TdB_X52_XJD' ? 'Cuadro (TdB)' : 'UCH / BCM',
          did: didDef.did,
          name: didDef.name,
          enabled: val !== 0,
          rawHex: res.rawHex,
        });
      }
    }

    return features;
  }

  async applyCodingChanges(
    changes: CodingChangeRequest[],
    onProgress?: (update: WizardStepProgress) => void
  ): Promise<ApplyCodingResult> {
    const report = (stepId: string, label: string, status: WizardStepProgress['status'], detail?: string) =>
      onProgress?.({ stepId, label, status, detail });

    if (changes.length === 0) {
      const current = await this.readAllCodingFeatures();
      return { success: true, backups: [], appliedCount: 0, updatedFeatures: current };
    }

    const volts = await this.uds.getDriver().readBatteryVoltage();
    if (volts < 11.8) {
      const msg = `Voltaje bajo (${volts.toFixed(1)}V). Mínimo 11.8V requerido para codificación.`;
      report('precheck', 'Voltaje insuficiente', 'error', msg);
      throw new Error(msg);
    }

    // Group changes by ECU so we backup, open session, write, and reset per ECU cleanly
    const grouped = new Map<CodingTargetEcu, CodingChangeRequest[]>();
    for (const ch of changes) {
      const list = grouped.get(ch.ecuId) ?? [];
      list.push(ch);
      grouped.set(ch.ecuId, list);
    }

    const backups: EcuBackupRecord[] = [];
    let appliedCount = 0;

    for (const [ecuId, ecuChanges] of grouped.entries()) {
      const def = getEcuDefinition(ecuId);
      if (!def) continue;

      report(`select_${ecuId}`, `Conectando con ${def.displayName} (${def.txId}/${def.rxId})`, 'running');
      await this.uds.selectEcu(def.txId, def.rxId, def.displayName);
      const vin = (await this.uds.readDataByIdentifier('F190')).ascii;

      // Capture full snapshot of all coding DIDs for this ECU before writing
      const codingDids = def.dids.filter((d) => d.category === 'coding');
      const snapshotDids: DidSnapshotEntry[] = [];
      for (const didDef of codingDids) {
        const cur = await this.uds.readDataByIdentifier(didDef.did);
        snapshotDids.push({
          did: didDef.did,
          name: didDef.name,
          rawHex: cur.rawHex,
          decodedValue: cur.rawHex !== '00',
        });
      }

      report(`backup_${ecuId}`, `Creando respaldo obligatorio de ${def.displayName}`, 'running');
      const bkp = await this.backupManager.createMandatoryBackup({
        vin,
        brandPackage: 'renault_dacia',
        ecuId: def.id,
        ecuName: def.displayName,
        txId: def.txId,
        rxId: def.rxId,
        operationReason: `Visual ON/OFF Coding (${ecuChanges.length} parámetros)`,
        dids: snapshotDids,
      });
      backups.push(bkp);
      report(`backup_${ecuId}`, `Respaldo ${bkp.jsonFileName} guardado`, 'done');

      report(`write_${ecuId}`, `Escribiendo ${ecuChanges.length} parámetros en ${def.displayName}`, 'running');
      await this.uds.diagnosticSessionControl(UdsSession.ExtendedDiagnostic);
      for (const ch of ecuChanges) {
        const byteHex = ch.enabled ? '01' : '00';
        await this.uds.writeDataByIdentifier(ch.did, byteHex);
        appliedCount++;
      }
      await this.uds.ecuReset(UdsResetType.HardReset);
      report(`write_${ecuId}`, `${def.displayName} codificada y reiniciada (11 01)`, 'done');
    }

    const updatedFeatures = await this.readAllCodingFeatures();
    return {
      success: true,
      backups,
      appliedCount,
      updatedFeatures,
    };
  }
}
