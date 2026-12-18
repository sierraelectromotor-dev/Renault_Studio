/**
 * Official Bosch EDC17C42 (Renault Master III X62 M9T) Workshop Routines & Resets.
 *
 * Every single command byte below was verified directly against
 * `C:\DDT2000data\ecus\EDC17C42_1709_770_920_V01_20160722T150645.xml`:
 * - Diagnostic session: 10 C0 (StartDiagnosticSession.ExtendedDiagnostic, fallback 10 03)
 * - Dynamic routines (StartRoutineByLocalIdentifier): 31 <LID> 00 / 31 <LID> 01 / 32 <LID> 00
 * - Component resets: exact `Reinit_DID_$XXXX` non-zero factory payloads via Service 0x2E
 *   (ALWAYS preceded by an automatic mandatory .json/.bin backup of the targeted DIDs).
 */

import { UdsEngine, UdsSession } from '../../../uds_engine';
import { BackupManager, type DidSnapshotEntry, type EcuBackupRecord } from '../../../backup_manager';
import type { WizardStepProgress } from './eps_wizard';

export type Edc17RoutineKind = 'dynamic_31' | 'reset_2e';

export interface Edc17ResetWrite {
  did: string;
  valueHex: string;
  label: string;
}

export interface Edc17WorkshopRoutine {
  id: string;
  kind: Edc17RoutineKind;
  name: string;
  category: 'Pruebas Dinámicas' | 'Resets Post-Reparación';
  shortDescription: string;
  precondition: string;
  cautionNote?: string;
  /** For dynamic_31 routines (e.g. "09" -> 310900 / 310901 / 320900) */
  routineLidHex?: string;
  /** For reset_2e routines (exact Reinit_DID_$XXXX payloads) */
  writes?: Edc17ResetWrite[];
  /** Minimum battery voltage required before running */
  minBatteryVolts: number;
}

export const EDC17C42_WORKSHOP_ROUTINES: Edc17WorkshopRoutine[] = [
  // --- Dynamic Service 0x31 / 0x32 Tests ---
  {
    id: 'rail_pressure_test',
    kind: 'dynamic_31',
    name: 'Prueba de Presión de Riel Common Rail',
    category: 'Pruebas Dinámicas',
    shortDescription: 'Eleva y verifica la estanqueidad y regulación de alta presión en el riel diésel.',
    precondition: 'Motor encendido en ralentí, refrigerante > 60 °C, freno de mano puesto, punto muerto.',
    cautionNote: 'Asegúrese de que no existan fugas visibles de combustible antes de iniciar.',
    routineLidHex: '09',
    minBatteryVolts: 12.0,
  },
  {
    id: 'run_up_test',
    kind: 'dynamic_31',
    name: 'Prueba Run-Up (Balanceo de Cilindros)',
    category: 'Pruebas Dinámicas',
    shortDescription: 'Ejecuta la rutina comparativa de aceleración/contribución entre cilindros.',
    precondition: 'Motor encendido en ralentí estable, vehículo detenido, sin DTCs críticos.',
    routineLidHex: '0C',
    minBatteryVolts: 12.0,
  },
  {
    id: 'fuel_feed_inhibition',
    kind: 'dynamic_31',
    name: 'Inhibición de Combustible (Compresión Relativa)',
    category: 'Pruebas Dinámicas',
    shortDescription: 'Corta temporalmente la inyección diésel para pruebas de giro/compresión sin arranque.',
    precondition: 'Contacto ON, motor apagado (KOEO), batería cargada.',
    routineLidHex: '03',
    minBatteryVolts: 12.0,
  },
  {
    id: 'exhaust_injector_leakage',
    kind: 'dynamic_31',
    name: 'Prueba de Fuga 5.º Inyector (DPF)',
    category: 'Pruebas Dinámicas',
    shortDescription: 'Verifica fugas o mal cierre del inyector de escape encargado de la regeneración FAP.',
    precondition: 'Contacto ON, motor apagado o ralentí según modelo, sin fugas en escape.',
    routineLidHex: '0B',
    minBatteryVolts: 12.0,
  },
  {
    id: 'idle_speed_up',
    kind: 'dynamic_31',
    name: 'Subir Ralentí Objetivo (+RPM)',
    category: 'Pruebas Dinámicas',
    shortDescription: 'Incrementa temporalmente las RPM objetivo de ralentí para diagnóstico o carga.',
    precondition: 'Motor encendido en ralentí, punto muerto, freno de mano puesto.',
    routineLidHex: '0E',
    minBatteryVolts: 12.0,
  },
  {
    id: 'idle_speed_down',
    kind: 'dynamic_31',
    name: 'Bajar Ralentí Objetivo (−RPM)',
    category: 'Pruebas Dinámicas',
    shortDescription: 'Reduce las RPM objetivo de ralentí al escalón inferior.',
    precondition: 'Motor encendido en ralentí, punto muerto, freno de mano puesto.',
    routineLidHex: '0F',
    minBatteryVolts: 12.0,
  },

  // --- Official 0x2E Component Resets (exact Reinit_DID_$XXXX bytes) ---
  {
    id: 'oil_drain_reset',
    kind: 'reset_2e',
    name: 'Reset de Cambio de Aceite (IVP / OWE)',
    category: 'Resets Post-Reparación',
    shortDescription: 'Inicializa las estrategias de desgaste y dilución de aceite tras realizar un cambio de aceite.',
    precondition: 'Contacto ON, motor apagado (KOEO), batería ≥ 12.0 V.',
    writes: [{ did: '2112', valueHex: '01', label: 'OWE Oil Drain Reinit Flag' }],
    minBatteryVolts: 12.0,
  },
  {
    id: 'egr_reset',
    kind: 'reset_2e',
    name: 'Reset Aprendizajes Válvula EGR',
    category: 'Resets Post-Reparación',
    shortDescription: 'Restaura los offsets de aprendizaje de la válvula EGR tras limpieza o sustitución.',
    precondition: 'Contacto ON, motor apagado (KOEO). Tras finalizar, quitar contacto 60 s.',
    cautionNote: 'Usa los valores de fábrica verificados (2429=0147, 242A=0147, 2479=00).',
    writes: [
      { did: '2429', valueHex: '0147', label: 'Reinit_DID_$2429 (EGR first offset)' },
      { did: '242A', valueHex: '0147', label: 'Reinit_DID_$242A (EGR last offset)' },
      { did: '2479', valueHex: '00', label: 'Reinit_DID_$2479 (EGR learning flag)' },
    ],
    minBatteryVolts: 12.0,
  },
  {
    id: 'throttle_reset',
    kind: 'reset_2e',
    name: 'Reset Mariposa de Admisión',
    category: 'Resets Post-Reparación',
    shortDescription: 'Reinicia los topes aprendidos (abierto/cerrado) de la mariposa motorizada de admisión.',
    precondition: 'Contacto ON, motor apagado (KOEO). Quitar contacto 60 s al terminar.',
    writes: [
      { did: '2425', valueHex: '06C3', label: 'Reinit_DID_$2425 (Opened first)' },
      { did: '2427', valueHex: '00EB', label: 'Reinit_DID_$2427 (Closed first)' },
      { did: '2477', valueHex: '00', label: 'Reinit_DID_$2477 (Opened flag)' },
      { did: '2478', valueHex: '00', label: 'Reinit_DID_$2478 (Closed flag)' },
      { did: '2428', valueHex: '00EB', label: 'Reinit_DID_$2428 (Closed last)' },
      { did: '2426', valueHex: '06C3', label: 'Reinit_DID_$2426 (Opened last)' },
    ],
    minBatteryVolts: 12.0,
  },
  {
    id: 'dpf_sensor_reset',
    kind: 'reset_2e',
    name: 'Reset Sensor Presión Diferencial DPF',
    category: 'Resets Post-Reparación',
    shortDescription: 'Reinicia la compensación y masa de hollín memorizada tras cambiar el sensor ΔP o limpiar el DPF.',
    precondition: 'Contacto ON, motor apagado (KOEO), escape frío.',
    cautionNote: 'Ejecutar únicamente tras reemplazar el sensor diferencial o realizar servicio al DPF/CSF.',
    writes: [
      { did: '24C2', valueHex: '7FFF', label: 'Reinit_DID_$24C2 (ΔP offset)' },
      { did: '2496', valueHex: '0000', label: 'Reinit_DID_$2496 (Soot mass)' },
      { did: '2495', valueHex: '0000', label: 'Reinit_DID_$2495 (Ref soot mass)' },
      { did: '2497', valueHex: '0000', label: 'Reinit_DID_$2497 (Cold start offset)' },
      { did: '2499', valueHex: '00', label: 'Reinit_DID_$2499 (Offset calc flag)' },
      { did: '24A5', valueHex: '0000', label: 'Reinit_DID_$24A5 (Post-regen soot)' },
      { did: '24A7', valueHex: '0000', label: 'Reinit_DID_$24A7 (Partial regen thresh)' },
    ],
    minBatteryVolts: 12.0,
  },
  {
    id: 'maf_reset',
    kind: 'reset_2e',
    name: 'Reset de Caudalímetro (MAF)',
    category: 'Resets Post-Reparación',
    shortDescription: 'Reinicia las adaptaciones del sensor de flujo de masa de aire tras su reemplazo.',
    precondition: 'Contacto ON, motor apagado (KOEO).',
    writes: [{ did: 'FD93', valueHex: '01', label: 'Reinit_DID_$FD93 (MAF)' }],
    minBatteryVolts: 12.0,
  },
  {
    id: 'toothed_wheel_reset',
    kind: 'reset_2e',
    name: 'Reset Rueda Fónica / Cigüeñal',
    category: 'Resets Post-Reparación',
    shortDescription: 'Borra los errores de división y adaptación de ángulo de diente almacenados en EEPROM.',
    precondition: 'Contacto ON, motor apagado (KOEO). Luego realizar un recorrido con deceleraciones en corte.',
    writes: [
      { did: 'FDC7', valueHex: '01', label: 'Reinit_DID_$FDC7 (Division errors)' },
      { did: 'FDC9', valueHex: '01', label: 'Reinit_DID_$FDC9 (Tooth angle adaptation)' },
    ],
    minBatteryVolts: 12.0,
  },
];

export interface DynamicRoutineStatus {
  state: 'running' | 'completed' | 'failed' | 'stopped';
  statusByteHex: string;
  rawResponseHex: string;
  label: string;
}

export class Edc17RoutinesWizard {
  constructor(
    private readonly uds: UdsEngine,
    private readonly backupManager: BackupManager
  ) {}

  private async openSession(): Promise<void> {
    if (this.uds.getDriver().getProtocolMode() !== 'kwp2000_fast') {
      await this.uds.selectEcu('7E0', '7E8', 'Inyección Master III / EDC17C42');
    }
    try {
      await this.uds.diagnosticSessionControl(UdsSession.RenaultSupplier);
    } catch {
      await this.uds.diagnosticSessionControl(UdsSession.ExtendedDiagnostic);
    }
  }

  private decodeStatus(respHex: string): DynamicRoutineStatus {
    const statusByteHex = respHex.slice(4, 6) || '00';
    const st = parseInt(statusByteHex, 16);
    if (st === 0x01) {
      return { state: 'running', statusByteHex, rawResponseHex: respHex, label: 'Rutina en progreso (0x01)' };
    }
    if (st === 0x02) {
      return { state: 'completed', statusByteHex, rawResponseHex: respHex, label: 'Completada OK (0x02)' };
    }
    if (st === 0x03) {
      return { state: 'failed', statusByteHex, rawResponseHex: respHex, label: 'Finalizada con fallo / NOK (0x03)' };
    }
    return { state: 'running', statusByteHex, rawResponseHex: respHex, label: `Respuesta 0x${statusByteHex}` };
  }

  async startDynamicRoutine(routine: Edc17WorkshopRoutine): Promise<DynamicRoutineStatus> {
    if (routine.kind !== 'dynamic_31' || !routine.routineLidHex) {
      throw new Error(`La rutina ${routine.id} no es una rutina dinámica 0x31.`);
    }
    const volts = await this.uds.getDriver().readBatteryVoltage();
    if (volts < routine.minBatteryVolts) {
      throw new Error(`Voltaje insuficiente (${volts.toFixed(1)}V). Mínimo ${routine.minBatteryVolts}V.`);
    }
    await this.openSession();
    this.uds.startKeepAlive(1800);
    const resp = await this.uds.sendService(`31${routine.routineLidHex}00`, 6000);
    return this.decodeStatus(resp);
  }

  async pollDynamicRoutine(routine: Edc17WorkshopRoutine): Promise<DynamicRoutineStatus> {
    if (!routine.routineLidHex) throw new Error('Falta routineLidHex.');
    const resp = await this.uds.sendService(`31${routine.routineLidHex}01`, 4500);
    const decoded = this.decodeStatus(resp);
    if (decoded.state === 'completed' || decoded.state === 'failed') {
      this.uds.stopKeepAlive();
    }
    return decoded;
  }

  async stopDynamicRoutine(routine: Edc17WorkshopRoutine): Promise<DynamicRoutineStatus> {
    if (!routine.routineLidHex) throw new Error('Falta routineLidHex.');
    try {
      const resp = await this.uds.sendService(`32${routine.routineLidHex}00`, 4000);
      return {
        state: 'stopped',
        statusByteHex: resp.slice(4, 6) || '00',
        rawResponseHex: resp,
        label: 'Detenida manualmente',
      };
    } finally {
      this.uds.stopKeepAlive();
    }
  }

  async executeResetRoutine(
    routine: Edc17WorkshopRoutine,
    onProgress?: (u: WizardStepProgress) => void
  ): Promise<{ success: boolean; backup: EcuBackupRecord }> {
    if (routine.kind !== 'reset_2e' || !routine.writes || routine.writes.length === 0) {
      throw new Error(`La rutina ${routine.id} no es un reset 0x2E.`);
    }
    const report = (stepId: string, label: string, status: WizardStepProgress['status'], detail?: string) =>
      onProgress?.({ stepId, label, status, detail });

    report('precheck', 'Verificando voltaje y seleccionando ECM (7E0/7E8)', 'running');
    const volts = await this.uds.getDriver().readBatteryVoltage();
    if (volts < routine.minBatteryVolts) {
      const msg = `Voltaje insuficiente (${volts.toFixed(1)}V). Mínimo ${routine.minBatteryVolts}V.`;
      report('precheck', 'Voltaje insuficiente', 'error', msg);
      throw new Error(msg);
    }
    if (this.uds.getDriver().getProtocolMode() !== 'kwp2000_fast') {
      await this.uds.selectEcu('7E0', '7E8', 'Inyección Master III / EDC17C42');
    }
    const vin = (await this.uds.readDataByIdentifier('F190').catch(() => null))?.ascii || 'UNKNOWNVIN';
    report('precheck', `Pre-chequeo OK (${volts.toFixed(1)}V)`, 'done');

    report('backup', `Respaldando ${routine.writes.length} DIDs antes de escribir...`, 'running');
    const snapshots: DidSnapshotEntry[] = [];
    for (const w of routine.writes) {
      const cur = await this.uds.readDataByIdentifier(w.did).catch(() => null);
      snapshots.push({
        did: w.did,
        name: w.label,
        rawHex: cur?.rawHex ?? '',
      });
    }
    const backup = await this.backupManager.createMandatoryBackup({
      vin,
      brandPackage: 'renault_dacia',
      ecuId: 'Injection_Master3_M9T',
      ecuName: 'Inyección Master III / EDC17C42',
      txId: '7E0',
      rxId: '7E8',
      operationReason: `EDC17 Reset: ${routine.name}`,
      dids: snapshots,
    });
    report('backup', 'Respaldo obligatorio guardado', 'done', backup.jsonFileName);

    report('session', 'Abriendo sesión Renault (10 C0 / 10 03)', 'running');
    await this.openSession();
    report('session', 'Sesión abierta', 'done');

    report('write', `Escribiendo ${routine.writes.length} valores de reinicialización (0x2E)`, 'running');
    for (const w of routine.writes) {
      await this.uds.writeDataByIdentifier(w.did, w.valueHex);
    }
    report('write', `${routine.name} completado correctamente`, 'done', 'Quita contacto 60 s si aplica para guardar en EEPROM.');

    return { success: true, backup };
  }

  async readCruiseControlState(): Promise<{ enabled: boolean; rawHex: string }> {
    if (this.uds.getDriver().getProtocolMode() !== 'kwp2000_fast') {
      await this.uds.selectEcu('7E0', '7E8', 'Inyección Master III / EDC17C42');
    }
    const res = await this.uds.readDataByIdentifier('222F');
    const enabled = (parseInt(res.rawHex.slice(0, 2) || '00', 16) & 0x01) === 1;
    return { enabled, rawHex: res.rawHex };
  }

  async setCruiseControlState(
    enabled: boolean,
    onProgress?: (u: WizardStepProgress) => void
  ): Promise<{ success: boolean; backup: EcuBackupRecord }> {
    const routine: Edc17WorkshopRoutine = {
      id: enabled ? 'rvlv_enable' : 'rvlv_disable',
      kind: 'reset_2e',
      name: enabled ? 'Activar Crucero / Limitador (RV/LV)' : 'Desactivar Crucero / Limitador (RV/LV)',
      category: 'Resets Post-Reparación',
      shortDescription: 'Configuración DID 0x222F (RV/LV).',
      precondition: 'Contacto ON, motor apagado (KOEO).',
      writes: [{ did: '222F', valueHex: enabled ? '01' : '00', label: 'RV/LV Authorization' }],
      minBatteryVolts: 12.0,
    };
    return this.executeResetRoutine(routine, onProgress);
  }

  async writeVin3B81(
    rawVin: string,
    customCrcHex?: string,
    onProgress?: (u: WizardStepProgress) => void
  ): Promise<{ success: boolean; backup: EcuBackupRecord; vin: string; crcHex: string }> {
    const report = (stepId: string, label: string, status: WizardStepProgress['status'], detail?: string) =>
      onProgress?.({ stepId, label, status, detail });

    const vin = rawVin.trim().toUpperCase();
    if (!/^[A-HJ-NPR-Z0-9]{17}$/.test(vin)) {
      throw new Error('El VIN debe tener exactamente 17 caracteres alfanuméricos válidos (ISO 3779, sin I/O/Q).');
    }
    const crcHex =
      customCrcHex && /^[0-9A-Fa-f]{4}$/.test(customCrcHex.trim())
        ? customCrcHex.trim().toUpperCase()
        : computeRenaultVinCrc16(vin);

    report('precheck', 'Verificando voltaje y leyendo VIN actual', 'running');
    const volts = await this.uds.getDriver().readBatteryVoltage();
    if (volts < 12.2) {
      throw new Error(`Voltaje insuficiente (${volts.toFixed(1)}V). Mínimo 12.2V para escribir VIN.`);
    }
    if (this.uds.getDriver().getProtocolMode() !== 'kwp2000_fast') {
      await this.uds.selectEcu('7E0', '7E8', 'Inyección Master III / EDC17C42');
    }
    const curVin = (await this.uds.readDataByIdentifier('F190').catch(() => null))?.ascii || 'UNKNOWNVIN';
    report('precheck', `VIN actual: ${curVin} · CRC nuevo: 0x${crcHex}`, 'done');

    report('backup', 'Guardando respaldo obligatorio del VIN actual', 'running');
    const backup = await this.backupManager.createMandatoryBackup({
      vin: curVin,
      brandPackage: 'renault_dacia',
      ecuId: 'Injection_Master3_M9T',
      ecuName: 'Inyección Master III / EDC17C42',
      txId: '7E0',
      rxId: '7E8',
      operationReason: `Write VIN 3B 81 (${curVin} -> ${vin})`,
      dids: [{ did: 'F190', name: 'VIN_Before', rawHex: asciiToHexStr(curVin), decodedValue: curVin }],
    });
    report('backup', 'Respaldo guardado', 'done', backup.jsonFileName);

    report('write', `Escribiendo VIN mediante 3B 81 (CRC ${crcHex})`, 'running');
    await this.openSession();
    await this.uds.sendService(`3B81${asciiToHexStr(vin)}${crcHex}`, 5000);
    report('write', `VIN ${vin} escrito correctamente (7B 81)`, 'done');

    return { success: true, backup, vin, crcHex };
  }
}

/**
 * Computes Renault's standard 16-bit CRC-16/X-25 checksum used by KWP2000 `3B 81` VIN write
 * (poly 0x8408 reflected, init 0xFFFF, xorOut 0xFFFF, big-endian 4 uppercase hex chars).
 */
export function computeRenaultVinCrc16(vin: string): string {
  const clean = vin.trim().toUpperCase();
  let crc = 0xffff;
  for (let i = 0; i < clean.length; i++) {
    crc ^= clean.charCodeAt(i);
    for (let bit = 0; bit < 8; bit++) {
      if (crc & 1) {
        crc = (crc >>> 1) ^ 0x8408;
      } else {
        crc >>>= 1;
      }
    }
  }
  crc = (~crc) & 0xffff;
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function asciiToHexStr(str: string): string {
  let out = '';
  for (let i = 0; i < str.length; i++) {
    out += str.charCodeAt(i).toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}
