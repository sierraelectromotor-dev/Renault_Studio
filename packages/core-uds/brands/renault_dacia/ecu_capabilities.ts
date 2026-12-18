import capabilitiesJson from './ecu_capabilities.json';
import { inferVehicleFuelType, type ActuatorFuelType, type ActuatorVehicleContext } from '../../actuators';

export type SpecialRoutineId =
  | 'eps'
  | 'airbag'
  | 'uch_keys'
  | 'injectors_dpf'
  | 'edc17_maintenance'
  | 'cluster_uch';

export interface SpecialRoutineCapability {
  id: SpecialRoutineId;
  label: string;
  shortDescription: string;
  txIds: string[];
  fuelTypes?: ActuatorFuelType[];
  requiresBackup: boolean;
  category: string;
}

export interface EcuCapabilitiesDatabase {
  schema: string;
  description: string;
  routines: SpecialRoutineCapability[];
}

export const RENAULT_ECU_CAPABILITIES: EcuCapabilitiesDatabase =
  capabilitiesJson as EcuCapabilitiesDatabase;

/**
 * Returns only the special routines applicable to the selected ECU (TX ID) and vehicle fuel type.
 * For example: ECM (7E0) diesel -> only ['injectors_dpf']; EPS (742) -> only ['eps'];
 * ABS (740) -> [].
 */
export function getSpecialRoutinesForEcu(
  txId: string,
  context?: ActuatorVehicleContext
): SpecialRoutineCapability[] {
  const normTx = txId.trim().toUpperCase().padStart(3, '0');
  const fuel = normTx === '7E0' && context ? inferVehicleFuelType(context) : 'any';

  return RENAULT_ECU_CAPABILITIES.routines.filter((routine) => {
    const matchesTx = routine.txIds.some((id) => id.toUpperCase().padStart(3, '0') === normTx);
    if (!matchesTx) return false;

    if (routine.fuelTypes && routine.fuelTypes.length > 0 && fuel !== 'any') {
      if (!routine.fuelTypes.includes(fuel)) return false;
    }

    return true;
  });
}
