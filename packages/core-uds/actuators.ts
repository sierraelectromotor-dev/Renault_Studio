/**
 * Renault / Dacia Actuator & Output Control Engine (Service 0x30, 0x2F, 0x31/0x32).
 *
 * Combines:
 * 1. Curated OEM Renault actuator definitions verified against real DDT2000 XMLs
 *    (EDC17C42, SID309/SID310, UCH/BCM, Cluster TdB, ABS/ESC, UPC/USM, HVAC)
 * 2. Automatic merging with native actuators parsed from the matched DDT2000 ECU XML
 * 3. Safe execution engine with automatic Renault session (10 C0 / 10 03), TesterPresent
 *    keep-alive, real-time Output Control Status decoding (0x01/0x02/0x11/0x12/0x20),
 *    and explicit Stop / Return-Control-To-ECU commands.
 */

import { UdsEngine, UdsNegativeResponseError, UdsSession } from './uds_engine';

export type ActuatorProtocol = 'kwp_30' | 'uds_2f' | 'routine_31' | 'kwp_3b';

export type ActuatorCategory =
  | 'Inyectores'
  | 'EGR y Turbo'
  | 'Combustible y Arranque'
  | 'Refrigeración y A/C'
  | 'Carrocería y Luces'
  | 'Cuadro e Indicadores'
  | 'Frenos y Chasis'
  | 'Transmisión y Calibración'
  | 'General';

export type ActuatorPrecondition = 'key_on_engine_off' | 'engine_running_idle' | 'key_on_any';

export type ActuatorFuelType = 'diesel' | 'gasoline' | 'any';

export interface ActuatorVehicleContext {
  modelCode?: string | null;
  ecuId?: string;
  ddtTargetName?: string | null;
  /** Optional part number / supplier hint from 21 80 / 21 83 (e.g. "4KM3B", "4KV30", "427", "FT2") */
  hardwareHint?: string | null;
}

export interface ActuatorDefinition {
  id: string;
  /** Display name (Spanish or English translated from DDT2000) */
  name: string;
  description?: string;
  category: ActuatorCategory;
  protocol: ActuatorProtocol;
  /** Local identifier hex (e.g. "12" for EGR flap, "35" for Injector 1) */
  localIdHex: string;
  /** Control mode for Service 0x30 */
  controlMode: 'temporary' | 'permanent';
  /** Full hex payload to start/activate the actuator (e.g. "301200" or "300A2001") */
  startHex: string;
  /** Full hex payload to stop/release control (e.g. "301211" or "320300") */
  stopHex?: string;
  /** Full hex payload to query live test status (e.g. "301201" or "310301") */
  statusHex?: string;
  /** Recommended vehicle/engine state */
  precondition: ActuatorPrecondition;
  /** Detailed step-by-step condition note displayed inside the actuator card */
  conditionNote?: string;
  /** Optional caution/warning shown for reset or workshop-only routines */
  cautionNote?: string;
  /** If true, asks the technician for confirmation before sending the command */
  requiresConfirm?: boolean;
  /** Optional cylinder index (1..4) for dedicated injector cut-out UI */
  cylinderNumber?: number;
  /** Fuel type applicability (filters out diesel-only items on gasoline engines and vice versa) */
  fuelType?: ActuatorFuelType;
  /** Optional list of compatible Renault model codes (e.g. ['X62', 'D23', 'XJD']) */
  models?: string[];
  /** Source tag ('builtin' or 'ddt2000') */
  source: 'builtin' | 'ddt2000';
}

export type ActuatorStatusCode =
  | 'running'
  | 'completed'
  | 'stopped'
  | 'stopped_abnormally'
  | 'conditions_not_met'
  | 'unknown';

export interface ActuatorExecutionResult {
  actuatorId: string;
  action: 'start' | 'status' | 'stop';
  rawResponseHex: string;
  statusByte: number | null;
  statusCode: ActuatorStatusCode;
  statusLabel: string;
}

/** Decodes Renault Output Control Status byte (Service 0x30 -> 0x70 <LID> <Status>) */
export function decodeOutputControlStatus(
  statusByte: number | null,
  protocol: ActuatorProtocol
): { statusCode: ActuatorStatusCode; statusLabel: string } {
  if (protocol === 'kwp_3b') {
    return { statusCode: 'completed', statusLabel: 'Escritura / reinicio completado OK' };
  }
  if (statusByte === null) {
    return { statusCode: 'unknown', statusLabel: 'Comando aceptado' };
  }

  if (protocol === 'routine_31') {
    switch (statusByte) {
      case 0x00:
        return { statusCode: 'conditions_not_met', statusLabel: 'No permitido / condiciones no cumplidas' };
      case 0x01:
        return { statusCode: 'running', statusLabel: 'Rutina en progreso' };
      case 0x02:
        return { statusCode: 'completed', statusLabel: 'Rutina completada OK' };
      case 0x03:
        return { statusCode: 'stopped_abnormally', statusLabel: 'Rutina finalizada con fallo (NOK)' };
      case 0x04:
        return { statusCode: 'stopped_abnormally', statusLabel: 'Rutina completada con fallo (NG)' };
      default:
        return {
          statusCode: 'running',
          statusLabel: `Estado 0x${statusByte.toString(16).toUpperCase().padStart(2, '0')}`,
        };
    }
  }

  switch (statusByte) {
    case 0x01:
      return { statusCode: 'running', statusLabel: 'Actuador en progreso' };
    case 0x02:
      return { statusCode: 'completed', statusLabel: 'Prueba completada OK' };
    case 0x11:
      return { statusCode: 'stopped', statusLabel: 'Detenido manualmente' };
    case 0x12:
      return { statusCode: 'stopped_abnormally', statusLabel: 'Detenido anormalmente por la ECU' };
    case 0x20:
      return { statusCode: 'conditions_not_met', statusLabel: 'Condiciones no cumplidas (contacto/motor)' };
    case 0x22:
      return { statusCode: 'conditions_not_met', statusLabel: 'Solicitud rechazada por condiciones' };
    default:
      return {
        statusCode: 'unknown',
        statusLabel: `Estado 0x${statusByte.toString(16).toUpperCase().padStart(2, '0')}`,
      };
  }
}

export function classifyActuatorCategory(name: string, txId?: string | null): ActuatorCategory {
  const n = name.toLowerCase();
  if (/inject|cylind|spark|bobine|fuel feed inhib|corte.*inyec/.test(n)) return 'Inyectores';
  if (/egr|turbo|boost|wastegate|swirl|throttle|papillon|exhaust|air flap|bypass|urea|adblue|dpf|fap/.test(n)) {
    return 'EGR y Turbo';
  }
  if (/fuel|pump|pompe|glow|preheat|vcv|pcv|rail|heater|thermoplunger|ptc|canister|alternator/.test(n)) {
    return 'Combustible y Arranque';
  }
  if (/fan|vent|coolant|water pump|thermostat|clim|a\/c|air cond|hvac|defrost/.test(n)) {
    return 'Refrigeración y A/C';
  }
  if (/dial|needle|aiguille|buzzer|indicator|lamp|segment|backlight|display|cluster|tdb/.test(n) && txId === '743') {
    return 'Cuadro e Indicadores';
  }
  if (/inlet|outlet|valve|abs|esp|brake|pump.*bleed|wheel|vitesse/.test(n) && txId === '740') {
    return 'Frenos y Chasis';
  }
  if (/door|lock|wiper|window|flasher|head lamp|tail lamp|fog|drl|room lamp|trunk|horn|clignot/.test(n)) {
    return 'Carrocería y Luces';
  }
  if (/tcm|bva|bvr|transmis|clutch|embrag|solenoid|solenoide|atf|g sensor|gear|shift/.test(n) && txId === '7E1') {
    return 'Transmisión y Calibración';
  }
  if (txId === '7E1') return 'Transmisión y Calibración';
  if (txId === '743') return 'Cuadro e Indicadores';
  if (txId === '740') return 'Frenos y Chasis';
  if (txId === '745' || txId === '746') return 'Carrocería y Luces';
  return 'General';
}

export function inferActuatorPrecondition(name: string, lidHex: string): ActuatorPrecondition {
  const n = name.toLowerCase();
  if (/injector\s*[1-4]|inyector\s*(?:cilindro\s*)?[1-4]|idle speed|run-?up/.test(n)) {
    return 'key_on_any';
  }
  if (/egr|glow|fuel pump|vcv|pcv|throttle|turbo|wastegate|5th injector|inlet|outlet/.test(n)) {
    return 'key_on_engine_off';
  }
  if (['35', '36', '37', '38'].includes(lidHex.toUpperCase())) {
    return 'key_on_any';
  }
  return 'key_on_any';
}

function makeKwp30Actuator(
  id: string,
  name: string,
  lidHex: string,
  category: ActuatorCategory,
  opts?: {
    description?: string;
    controlMode?: 'temporary' | 'permanent';
    startHex?: string;
    precondition?: ActuatorPrecondition;
    cylinderNumber?: number;
    fuelType?: ActuatorFuelType;
    models?: string[];
  }
): ActuatorDefinition {
  const lid = lidHex.toUpperCase().padStart(2, '0');
  const mode = opts?.controlMode ?? 'temporary';
  const startCmd = mode === 'permanent' ? '20' : '00';
  return {
    id,
    name,
    description: opts?.description,
    category,
    protocol: 'kwp_30',
    localIdHex: lid,
    controlMode: mode,
    startHex: opts?.startHex ?? `30${lid}${startCmd}`,
    statusHex: `30${lid}01`,
    stopHex: `30${lid}11`,
    precondition: opts?.precondition ?? 'key_on_engine_off',
    cylinderNumber: opts?.cylinderNumber,
    fuelType: opts?.fuelType ?? 'any',
    models: opts?.models,
    source: 'builtin',
  };
}

/** Built-in curated Renault OEM actuator tests grouped by CAN TX ID */
export const BUILTIN_ACTUATORS_BY_TX: Record<string, ActuatorDefinition[]> = {
  // Engine ECM (EDC17C42 / SID309 / SID310 / EMS3125 — Renault OEM LIDs verified from DDT2000)
  '7E0': [
    // Dedicated Cylinder / Injector Cut-Off & Test (1..4)
    makeKwp30Actuator('ecm_inj_1', 'Inyector Cilindro 1 (Corte / Activación)', '35', 'Inyectores', {
      description: 'Desactiva el inyector 1 con motor en ralentí (balance de cilindros) o acciona la bobina con motor apagado.',
      precondition: 'key_on_any',
      cylinderNumber: 1,
    }),
    makeKwp30Actuator('ecm_inj_2', 'Inyector Cilindro 2 (Corte / Activación)', '36', 'Inyectores', {
      description: 'Desactiva el inyector 2 con motor en ralentí (balance de cilindros) o acciona la bobina con motor apagado.',
      precondition: 'key_on_any',
      cylinderNumber: 2,
    }),
    makeKwp30Actuator('ecm_inj_3', 'Inyector Cilindro 3 (Corte / Activación)', '37', 'Inyectores', {
      description: 'Desactiva el inyector 3 con motor en ralentí (balance de cilindros) o acciona la bobina con motor apagado.',
      precondition: 'key_on_any',
      cylinderNumber: 3,
    }),
    makeKwp30Actuator('ecm_inj_4', 'Inyector Cilindro 4 (Corte / Activación)', '38', 'Inyectores', {
      description: 'Desactiva el inyector 4 con motor en ralentí (balance de cilindros) o acciona la bobina con motor apagado.',
      precondition: 'key_on_any',
      cylinderNumber: 4,
    }),
    {
      id: 'ecm_fuel_cut_all',
      name: 'Inhibición de Inyección (Corte total de combustible)',
      description: 'Bloquea el suministro de combustible para prueba de compresión o verificación de arranque.',
      category: 'Inyectores',
      protocol: 'routine_31',
      localIdHex: '03',
      controlMode: 'temporary',
      startHex: '310300',
      statusHex: '310301',
      stopHex: '320300',
      precondition: 'key_on_engine_off',
      source: 'builtin',
    },

    // EGR, Intake Throttle & Turbo (Diesel)
    makeKwp30Actuator('ecm_egr_flap', 'Válvula EGR (Apertura / Cierre)', '12', 'EGR y Turbo', {
      description: 'Cicla la válvula EGR alta presión para verificar movimiento mecánico y respuesta del sensor de posición.',
      precondition: 'key_on_engine_off',
      fuelType: 'diesel',
    }),
    makeKwp30Actuator('ecm_egr_lp', 'Válvula EGR Baja Presión', '51', 'EGR y Turbo', {
      description: 'Acciona la válvula EGR de baja presión (motores Euro 6 dCi).',
      precondition: 'key_on_engine_off',
      fuelType: 'diesel',
      models: ['X62', 'D23', 'X82', 'XJD'],
    }),
    makeKwp30Actuator('ecm_egr_bypass', 'Solenoide Bypass Enfriador EGR', '14', 'EGR y Turbo', {
      description: 'Activa la electroválvula de derivación del enfriador de gases EGR.',
      precondition: 'key_on_engine_off',
      fuelType: 'diesel',
      models: ['X62', 'D23', 'X82', 'XJD'],
    }),
    makeKwp30Actuator('ecm_intake_throttle', 'Mariposa de Admisión Diésel (Anti-Shudder)', '13', 'EGR y Turbo', {
      description: 'Cicla el cuerpo de mariposa de admisión para verificar apertura y cierre sin atascamientos.',
      precondition: 'key_on_engine_off',
      fuelType: 'diesel',
    }),
    makeKwp30Actuator('ecm_turbo_vgt', 'Electroválvula Control Turbo (VGT)', '26', 'EGR y Turbo', {
      description: 'Acciona la electroválvula PWM de geometría variable / descarga del turbocompresor.',
      precondition: 'key_on_engine_off',
      fuelType: 'diesel',
    }),
    makeKwp30Actuator('ecm_exhaust_flap', 'Mariposa de Escape (Exhaust Throttle)', '52', 'EGR y Turbo', {
      description: 'Acciona la válvula mariposa en línea de escape (motores con EGR LP / DPF).',
      precondition: 'key_on_engine_off',
      fuelType: 'diesel',
      models: ['X62', 'D23', 'X82', 'XJD'],
    }),

    // Gasoline-specific actuators (Duster H4M/K4M/F4R, Logan/Sandero X52, Megane, Alaskan QR25)
    makeKwp30Actuator('ecm_gas_throttle', 'Cuerpo de Mariposa Electrónica (Gasolina)', '01', 'EGR y Turbo', {
      description: 'Cicla la mariposa motorizada de admisión en motores a gasolina.',
      precondition: 'key_on_engine_off',
      fuelType: 'gasoline',
    }),
    makeKwp30Actuator('ecm_gas_vvt', 'Solenoide VVT (Distribución Variable)', '07', 'EGR y Turbo', {
      description: 'Activa la electroválvula de avance variable de levas (admisión).',
      precondition: 'key_on_engine_off',
      fuelType: 'gasoline',
    }),
    makeKwp30Actuator('ecm_gas_canister', 'Válvula de Purga Canister (EVAP)', '20', 'Combustible y Arranque', {
      description: 'Prueba la electroválvula de purga de vapores de combustible.',
      precondition: 'key_on_engine_off',
      fuelType: 'gasoline',
    }),
    makeKwp30Actuator('ecm_gas_o2_up', 'Calentador Sonda Lambda Anterior (O2)', '09', 'EGR y Turbo', {
      description: 'Activa la resistencia de calentamiento de la sonda de oxígeno pre-catalizador.',
      precondition: 'key_on_engine_off',
      fuelType: 'gasoline',
    }),
    makeKwp30Actuator('ecm_gas_coil_1', 'Bobina de Encendido Cilindro 1', '29', 'Inyectores', {
      description: 'Pulso de prueba eléctrico para la bobina de encendido del cilindro 1.',
      precondition: 'key_on_engine_off',
      fuelType: 'gasoline',
    }),
    makeKwp30Actuator('ecm_gas_coil_2', 'Bobina de Encendido Cilindro 2', '30', 'Inyectores', {
      description: 'Pulso de prueba eléctrico para la bobina de encendido del cilindro 2.',
      precondition: 'key_on_engine_off',
      fuelType: 'gasoline',
    }),
    makeKwp30Actuator('ecm_gas_coil_3', 'Bobina de Encendido Cilindro 3', '31', 'Inyectores', {
      description: 'Pulso de prueba eléctrico para la bobina de encendido del cilindro 3.',
      precondition: 'key_on_engine_off',
      fuelType: 'gasoline',
    }),
    makeKwp30Actuator('ecm_gas_coil_4', 'Bobina de Encendido Cilindro 4', '32', 'Inyectores', {
      description: 'Pulso de prueba eléctrico para la bobina de encendido del cilindro 4.',
      precondition: 'key_on_engine_off',
      fuelType: 'gasoline',
    }),

    // Fuel, Rail & Glow Plugs
    makeKwp30Actuator('ecm_fuel_pump', 'Bomba / Relé de Combustible', '02', 'Combustible y Arranque', {
      description: 'Activa el relé de la bomba de baja presión / cebado del circuito de combustible.',
      precondition: 'key_on_engine_off',
    }),
    makeKwp30Actuator('ecm_vcv', 'Regulador de Caudal Bomba HP (VCV / IMV)', '22', 'Combustible y Arranque', {
      description: 'Envía pulsos de prueba a la válvula dosificadora de caudal de la bomba de alta presión.',
      precondition: 'key_on_engine_off',
      fuelType: 'diesel',
    }),
    makeKwp30Actuator('ecm_pcv', 'Regulador de Presión de Riel (PCV / DRV)', '23', 'Combustible y Arranque', {
      description: 'Activa la válvula reguladora de presión en el riel común.',
      precondition: 'key_on_engine_off',
      fuelType: 'diesel',
    }),
    makeKwp30Actuator('ecm_glow_relay', 'Relé Bujías de Precalentamiento', '11', 'Combustible y Arranque', {
      description: 'Activa temporalmente la caja/relé de precalentamiento para verificar consumo eléctrico.',
      precondition: 'key_on_engine_off',
      fuelType: 'diesel',
    }),
    makeKwp30Actuator('ecm_5th_injector', '5to Inyector de Escape (DPF)', '18', 'Combustible y Arranque', {
      description: 'Prueba eléctrica del 5to inyector dosificador de regeneración DPF.',
      precondition: 'key_on_engine_off',
      fuelType: 'diesel',
      models: ['X62', 'X82', 'XJD'],
    }),

    // Cooling & A/C
    makeKwp30Actuator('ecm_fan1', 'Electroventilador Velocidad 1 (Baja)', '03', 'Refrigeración y A/C', {
      description: 'Activa el relé de baja velocidad del electroventilador del radiador.',
      precondition: 'key_on_any',
    }),
    makeKwp30Actuator('ecm_fan2', 'Electroventilador Velocidad 2 (Alta)', '04', 'Refrigeración y A/C', {
      description: 'Activa el relé de alta velocidad del electroventilador del radiador.',
      precondition: 'key_on_any',
    }),
    makeKwp30Actuator('ecm_ac_relay', 'Relé Compresor A/C', '27', 'Refrigeración y A/C', {
      description: 'Activa la salida de autorización / embrague del compresor de aire acondicionado.',
      precondition: 'key_on_any',
    }),
    makeKwp30Actuator('ecm_turbo_water_pump', 'Bomba de Agua Eléctrica Turbo', '05', 'Refrigeración y A/C', {
      description: 'Activa la bomba eléctrica auxiliar de refrigeración del turbo.',
      precondition: 'key_on_any',
      fuelType: 'diesel',
      models: ['X62', 'D23', 'X82'],
    }),
  ],

  // UCH / BCM (745/765)
  '745': [
    makeKwp30Actuator('uch_door_lock', 'Cierre Centralizado (Bloqueo Puertas)', '01', 'Carrocería y Luces', {
      description: 'Acciona los motores de bloqueo/desbloqueo de puertas.',
      controlMode: 'temporary',
      precondition: 'key_on_any',
    }),
    makeKwp30Actuator('uch_flashers', 'Luces Intermitentes / Direccionales', '2F', 'Carrocería y Luces', {
      description: 'Activa el destello de las luces direccionales / emergencia.',
      controlMode: 'temporary',
      precondition: 'key_on_any',
    }),
    makeKwp30Actuator('uch_head_lamp', 'Faros Principales (Luces Bajas)', '3B', 'Carrocería y Luces', {
      description: 'Enciende las luces de cruce controladas por la UCH.',
      controlMode: 'permanent',
      precondition: 'key_on_any',
    }),
    makeKwp30Actuator('uch_tail_lamp', 'Luces de Posición', '3A', 'Carrocería y Luces', {
      description: 'Enciende las luces de posición delanteras y traseras.',
      controlMode: 'permanent',
      precondition: 'key_on_any',
    }),
    makeKwp30Actuator('uch_front_fog', 'Luces Antiniebla Delanteras', '3D', 'Carrocería y Luces', {
      controlMode: 'permanent',
      precondition: 'key_on_any',
    }),
    makeKwp30Actuator('uch_rear_fog', 'Luz Antiniebla Trasera', '3E', 'Carrocería y Luces', {
      controlMode: 'temporary',
      precondition: 'key_on_any',
    }),
    makeKwp30Actuator('uch_front_wiper', 'Limpiaparabrisas Delantero', '45', 'Carrocería y Luces', {
      controlMode: 'permanent',
      precondition: 'key_on_any',
    }),
    makeKwp30Actuator('uch_rear_wiper', 'Limpiaparabrisas Trasero', '48', 'Carrocería y Luces', {
      controlMode: 'temporary',
      precondition: 'key_on_any',
    }),
    makeKwp30Actuator('uch_room_lamp', 'Luz Interior / Plafón', '27', 'Carrocería y Luces', {
      controlMode: 'permanent',
      precondition: 'key_on_any',
    }),
    makeKwp30Actuator('uch_rear_defrost', 'Desempañador Luneta Trasera', '0B', 'Carrocería y Luces', {
      controlMode: 'temporary',
      precondition: 'key_on_any',
    }),
    makeKwp30Actuator('uch_back_door', 'Apertura Baúl / Puerta Trasera', '6F', 'Carrocería y Luces', {
      controlMode: 'temporary',
      precondition: 'key_on_any',
    }),
  ],

  // Cluster / TdB (743/763)
  '743': [
    makeKwp30Actuator('tdb_all_dials', 'Barrido de Todas las Agujas', '0A', 'Cuadro e Indicadores', {
      description: 'Mueve simultáneamente velocímetro, tacómetro, combustible y temperatura.',
      controlMode: 'permanent',
      startHex: '300A2001',
      precondition: 'key_on_engine_off',
    }),
    makeKwp30Actuator('tdb_all_lamps', 'Encender Todos los Testigos del Cuadro', '0D', 'Cuadro e Indicadores', {
      description: 'Ilumina todos los LEDs/testigos internos del cuadro de instrumentos.',
      controlMode: 'permanent',
      startHex: '300D2001',
      precondition: 'key_on_any',
    }),
    makeKwp30Actuator('tdb_buzzer', 'Prueba de Zumbador (Buzzer)', '09', 'Cuadro e Indicadores', {
      description: 'Activa la alerta sonora interna del tablero.',
      controlMode: 'permanent',
      startHex: '30092001',
      precondition: 'key_on_any',
    }),
    makeKwp30Actuator('tdb_backlight', 'Retroiluminación y Display', '08', 'Cuadro e Indicadores', {
      controlMode: 'permanent',
      precondition: 'key_on_any',
    }),
    makeKwp30Actuator('tdb_speedo', 'Aguja Velocímetro', '04', 'Cuadro e Indicadores', {
      controlMode: 'permanent',
      precondition: 'key_on_engine_off',
    }),
    makeKwp30Actuator('tdb_tacho', 'Aguja Tacómetro (RPM)', '05', 'Cuadro e Indicadores', {
      controlMode: 'permanent',
      precondition: 'key_on_engine_off',
    }),
    makeKwp30Actuator('tdb_fuel', 'Aguja Nivel de Combustible', '06', 'Cuadro e Indicadores', {
      controlMode: 'permanent',
      precondition: 'key_on_engine_off',
    }),
    makeKwp30Actuator('tdb_temp', 'Aguja Temperatura Motor', '07', 'Cuadro e Indicadores', {
      controlMode: 'permanent',
      precondition: 'key_on_engine_off',
    }),
  ],

  // ABS / ESC (740/760)
  '740': [
    makeKwp30Actuator('abs_inlet_fl', 'Válvula Admisión Delantera Izquierda (FL)', '08', 'Frenos y Chasis', {
      controlMode: 'temporary',
      precondition: 'key_on_engine_off',
    }),
    makeKwp30Actuator('abs_outlet_fl', 'Válvula Escape Delantera Izquierda (FL)', '07', 'Frenos y Chasis', {
      controlMode: 'temporary',
      precondition: 'key_on_engine_off',
    }),
    makeKwp30Actuator('abs_inlet_fr', 'Válvula Admisión Delantera Derecha (FR)', '06', 'Frenos y Chasis', {
      controlMode: 'temporary',
      precondition: 'key_on_engine_off',
    }),
    makeKwp30Actuator('abs_outlet_fr', 'Válvula Escape Delantera Derecha (FR)', '05', 'Frenos y Chasis', {
      controlMode: 'temporary',
      precondition: 'key_on_engine_off',
    }),
    makeKwp30Actuator('abs_inlet_rl', 'Válvula Admisión Trasera Izquierda (RL)', '04', 'Frenos y Chasis', {
      controlMode: 'temporary',
      precondition: 'key_on_engine_off',
    }),
    makeKwp30Actuator('abs_outlet_rl', 'Válvula Escape Trasera Izquierda (RL)', '03', 'Frenos y Chasis', {
      controlMode: 'temporary',
      precondition: 'key_on_engine_off',
    }),
    makeKwp30Actuator('abs_inlet_rr', 'Válvula Admisión Trasera Derecha (RR)', '02', 'Frenos y Chasis', {
      controlMode: 'temporary',
      precondition: 'key_on_engine_off',
    }),
    makeKwp30Actuator('abs_outlet_rr', 'Válvula Escape Trasera Derecha (RR)', '01', 'Frenos y Chasis', {
      controlMode: 'temporary',
      precondition: 'key_on_engine_off',
    }),
    makeKwp30Actuator('abs_pump_fl', 'Purga Bomba ABS + Circuito FL', '0F', 'Frenos y Chasis', {
      description: 'Activa bomba hidráulica y electroválvulas de rueda delantera izquierda.',
      controlMode: 'permanent',
      precondition: 'key_on_engine_off',
    }),
    makeKwp30Actuator('abs_pump_fr', 'Purga Bomba ABS + Circuito FR', '11', 'Frenos y Chasis', {
      description: 'Activa bomba hidráulica y electroválvulas de rueda delantera derecha.',
      controlMode: 'permanent',
      precondition: 'key_on_engine_off',
    }),
    makeKwp30Actuator('abs_pump_rl', 'Purga Bomba ABS + Circuito RL', '10', 'Frenos y Chasis', {
      description: 'Activa bomba hidráulica y electroválvulas de rueda trasera izquierda.',
      controlMode: 'permanent',
      precondition: 'key_on_engine_off',
    }),
    makeKwp30Actuator('abs_pump_rr', 'Purga Bomba ABS + Circuito RR', '0E', 'Frenos y Chasis', {
      description: 'Activa bomba hidráulica y electroválvulas de rueda trasera derecha.',
      controlMode: 'permanent',
      precondition: 'key_on_engine_off',
    }),
  ],
};

/** Infers engine fuel profile from matched DDT2000 target, ECU ID, and vehicle model code */
export function inferVehicleFuelType(context?: ActuatorVehicleContext): ActuatorFuelType {
  const target = (context?.ddtTargetName ?? '').toUpperCase();
  const ecuId = (context?.ecuId ?? '').toUpperCase();
  const model = (context?.modelCode ?? '').toUpperCase();

  // Explicit ECU / DDT target wins
  if (/EDC17|EDC16|EDC15|SID309|SID310|SID321|SID305|SID307|DCM|DDCR|M9T|M9R|K9K|YS23|G9U|DCI/.test(target)) {
    return 'diesel';
  }
  if (/EMS31|EMS32|S3000|VALEO_V4|ME17|H4M|H4D|H5H|K4M|F4R|K7M|QR20|QR25|HR16|TC[E]/.test(target)) {
    return 'gasoline';
  }
  if (ecuId === 'INJECTION_MASTER3_M9T' || ecuId === 'INJECTION_EDC16C36_MASTER2') {
    return 'diesel';
  }

  // Model-level defaults
  if (model === 'X62' || model === 'X70' || model === 'D23' || model === 'X82') return 'diesel';
  if (model === 'X52') return 'gasoline';
  if (model === 'H79' || model === 'XJD' || model === 'X95') {
    // Duster / Megane exist in both gasoline & diesel (if no specific DDT XML matched, show gasoline-safe unless SID/dCi detected)
    return 'any';
  }
  return 'any';
}

function inferActuatorFuelFromName(name: string): ActuatorFuelType {
  const n = name.toLowerCase();
  if (/gazoline|gasoline|spark plug|canister|vvt|bobine|buj[ií]a de encendido/.test(n)) {
    return 'gasoline';
  }
  if (/diesel|di[ée]sel|glow plug|preheat|pr[ée]chauff|vcv|pcv|5th injector|urea|adblue|dpf|fap|thermoplunger|low pressure egr|swirl|exhaust throttle/.test(n)) {
    return 'diesel';
  }
  return 'any';
}

/**
 * Nissan / Renault Alaskan D23 (H60A — YD25DDTi / Denso 427 / Hitachi FT2) 4-byte Output Control actuators.
 * Verified directly from N_H60A_ECM_COMM_20170612.xml:
 *   Start:  30 <IOLID:1B> 20 <Param:1B>   (Start Permanent + parameter byte)
 *   Status: 30 <IOLID:1B> 01
 *   Stop:   30 <IOLID:1B> 11
 */
export const NISSAN_ALASKAN_ECM_ACTUATORS: ActuatorDefinition[] = [
  makeKwp30Actuator('nissan_pb_cyl1', 'Power Balance — Cilindro 1 (Corte Inyector)', '0C', 'Inyectores', {
    description: 'Desactiva el inyector del cilindro 1 (IOLID 0x0C, bitmask 0x01) en ralentí.',
    controlMode: 'permanent',
    startHex: '300C2001',
    precondition: 'engine_running_idle',
    cylinderNumber: 1,
  }),
  makeKwp30Actuator('nissan_pb_cyl2', 'Power Balance — Cilindro 2 (Corte Inyector)', '0C', 'Inyectores', {
    description: 'Desactiva el inyector del cilindro 2 (IOLID 0x0C, bitmask 0x02) en ralentí.',
    controlMode: 'permanent',
    startHex: '300C2002',
    precondition: 'engine_running_idle',
    cylinderNumber: 2,
  }),
  makeKwp30Actuator('nissan_pb_cyl3', 'Power Balance — Cilindro 3 (Corte Inyector)', '0C', 'Inyectores', {
    description: 'Desactiva el inyector del cilindro 3 (IOLID 0x0C, bitmask 0x04) en ralentí.',
    controlMode: 'permanent',
    startHex: '300C2004',
    precondition: 'engine_running_idle',
    cylinderNumber: 3,
  }),
  makeKwp30Actuator('nissan_pb_cyl4', 'Power Balance — Cilindro 4 (Corte Inyector)', '0C', 'Inyectores', {
    description: 'Desactiva el inyector del cilindro 4 (IOLID 0x0C, bitmask 0x08) en ralentí.',
    controlMode: 'permanent',
    startHex: '300C2008',
    precondition: 'engine_running_idle',
    cylinderNumber: 4,
  }),
  makeKwp30Actuator('nissan_egr', 'Válvula EGR Principal (IOLID 2FH)', '2F', 'EGR y Turbo', {
    description: 'Activa la válvula EGR (ON = 0x01) para comprobar movimiento/respuesta.',
    controlMode: 'permanent',
    startHex: '302F2001',
    precondition: 'key_on_engine_off',
  }),
  makeKwp30Actuator('nissan_egr2', 'Válvula EGR Secundaria (IOLID 21H)', '21', 'EGR y Turbo', {
    description: 'Activa el segundo solenoide/válvula EGR (ON = 0x01).',
    controlMode: 'permanent',
    startHex: '30212001',
    precondition: 'key_on_engine_off',
  }),
  makeKwp30Actuator('nissan_egstpd', 'Control Paso a Paso EGR (EGSTPD)', '0B', 'EGR y Turbo', {
    description: 'Envía comando de apertura de prueba a la válvula EGR paso a paso (IOLID 0x0B).',
    controlMode: 'permanent',
    startHex: '300B2010',
    precondition: 'key_on_engine_off',
  }),
  makeKwp30Actuator('nissan_scv', 'Válvula Control Succión / Swirl (SCV)', '30', 'Combustible y Arranque', {
    description: 'Activa la válvula de control SCV (ON = 0x01).',
    controlMode: 'permanent',
    startHex: '30302001',
    precondition: 'key_on_engine_off',
  }),
  makeKwp30Actuator('nissan_fpr', 'Relé Bomba de Combustible (FPR)', '2D', 'Combustible y Arranque', {
    description: 'Activa el relé de la bomba de combustible (ON = 0x01).',
    controlMode: 'permanent',
    startHex: '302D2001',
    precondition: 'key_on_engine_off',
  }),
  makeKwp30Actuator('nissan_fan_low', 'Electroventilador Velocidad Baja (RFRL)', '33', 'Refrigeración y A/C', {
    description: 'Activa el relé de velocidad baja del ventilador del radiador (ON = 0x01).',
    controlMode: 'permanent',
    startHex: '30332001',
    precondition: 'key_on_any',
  }),
  makeKwp30Actuator('nissan_fan_high', 'Electroventilador Velocidad Alta (RFRH)', '34', 'Refrigeración y A/C', {
    description: 'Activa el relé de velocidad alta del ventilador del radiador (ON = 0x01).',
    controlMode: 'permanent',
    startHex: '30342001',
    precondition: 'key_on_any',
  }),
  makeKwp30Actuator('nissan_ac_relay', 'Relé Compresor A/C (DOMACR)', '45', 'Refrigeración y A/C', {
    description: 'Activa el relé del embrague del compresor de aire acondicionado (ON = 0x01).',
    controlMode: 'permanent',
    startHex: '30452001',
    precondition: 'key_on_any',
  }),
];

/** Returns true when the connected ECM uses Nissan 4-byte Output Control (Alaskan D23 / H60A / Denso 427 / 4KM / 4KV) */
export function isNissanPlatformEcm(context?: ActuatorVehicleContext): boolean {
  const target = (context?.ddtTargetName ?? '').toUpperCase();
  const hint = (context?.hardwareHint ?? '').toUpperCase();
  const model = (context?.modelCode ?? '').toUpperCase();

  if (/^N_H60|H60A_ECM|H60B_ECM/.test(target)) return true;
  if (/\b4K[A-Z0-9]{2,3}\b|\b5J[A-Z0-9]{2,3}\b|\b427\b|DENSO|FT2|HITACHI|YD25|NISSAN/.test(hint)) {
    return true;
  }
  // If model is Alaskan D23 and NOT identified as Renault Bosch/Continental (037/069/213/EDC17/SID)
  if (model === 'D23' && !/037|069|213|BOSCH|CONTINENTAL|EDC17|SID3/.test(`${target} ${hint}`)) {
    return true;
  }
  return false;
}

/**
 * Verified Nissan / Renault Alaskan D23 JATCO JR710E (RE7R01A) 7AT TCM Work Support routines (TX 7E1 / RX 7E9).
 * Source: N_H60B_TCM_20160331_20170127T130720.xml & N_H60A_19MY_CVT_CAN3_sharp1_20170825.xml.
 * Note: The official DDT2000 definition exposes Service 0x31 routines (status byte: 1=in progress, 2=OK, 4=NG)
 * and does NOT publish individual solenoid 0x30 Output Control LIDs.
 */
export const NISSAN_JR710E_TCM_ACTUATORS: ActuatorDefinition[] = [
  {
    id: 'tcm_jr710e_g_sensor_cal',
    name: 'Calibración de Sensor G (Pendiente TCM)',
    description:
      'Ejecuta la calibración de punto cero del sensor longitudinal G/pendiente del TCM (Routine $01).',
    category: 'Transmisión y Calibración',
    protocol: 'routine_31',
    localIdHex: '01',
    controlMode: 'temporary',
    startHex: '310100',
    statusHex: '310101',
    precondition: 'key_on_engine_off',
    conditionNote:
      'Contacto ON, motor APAGADO (KOEO). Vehículo totalmente inmóvil sobre superficie 100% plana y nivelada (sin vibraciones). Palanca en P, freno de mano puesto, presión de llantas pareja, batería > 12 V y sin DTCs activos en TCM ni ABS/VDC.',
    models: ['D23'],
    source: 'builtin',
  },
  {
    id: 'tcm_jr710e_erase_learning',
    name: 'Borrado de Valores Aprendidos (Erase Learning · $03)',
    description:
      'Reinicia los valores adaptativos de presión y llenado de embragues almacenados en el TCM (Nissan Work Support Routine $03).',
    category: 'Transmisión y Calibración',
    protocol: 'routine_31',
    localIdHex: '03',
    controlMode: 'temporary',
    startHex: '310300',
    statusHex: '310301',
    precondition: 'key_on_engine_off',
    conditionNote:
      'Contacto ON, motor APAGADO (KOEO). Vehículo detenido (0 km/h), palanca en P, freno de mano puesto, batería > 12 V y sin DTCs activos en TCM. Al finalizar, apaga el contacto 10 s y realiza recorrido suave en D (1ª–7ª).',
    cautionNote:
      'Reinicia adaptaciones de cambio del TCM (no borra calibraciones de fábrica del cuerpo de válvulas). Recomendado tras cambio de ATF si había golpes o cambios bruscos.',
    requiresConfirm: true,
    models: ['D23'],
    source: 'builtin',
  },
  {
    id: 'tcm_jr710e_erase_memory',
    name: 'Borrado de Memoria de Trabajo (Erase Memory · $04)',
    description:
      'Ejecuta la rutina Nissan/JATCO de borrado de memoria de trabajo del TCM (Routine $04).',
    category: 'Transmisión y Calibración',
    protocol: 'routine_31',
    localIdHex: '04',
    controlMode: 'temporary',
    startHex: '310400',
    statusHex: '310401',
    precondition: 'key_on_engine_off',
    conditionNote:
      'Contacto ON, motor APAGADO (KOEO). Palanca en P, freno de mano puesto y batería > 12 V. Usa primero "Detectar Rutinas 0x31 / 0x3B" para confirmar qué LIDs soporta tu TCM.',
    cautionNote:
      'Borra memoria adaptativa del TCM. Después del reinicio, deja contacto OFF 10 s y realiza ciclo de reaprendizaje suave.',
    requiresConfirm: true,
    models: ['D23'],
    source: 'builtin',
  },
  {
    id: 'tcm_jr710e_atf_data_clear',
    name: 'Reinicio Contador Degradación ATF (3B 02)',
    description:
      'Pone a cero el contador de degradación/deterioro del fluido (DataWrite.ATF_DATA_CLEAR · 3B 02 00 00 00 00) en TCMs Nissan que implementen este contador.',
    category: 'Transmisión y Calibración',
    protocol: 'kwp_3b',
    localIdHex: '02',
    controlMode: 'temporary',
    startHex: '3B0200000000',
    precondition: 'key_on_engine_off',
    conditionNote:
      'Contacto ON, motor APAGADO (KOEO), palanca en P y batería > 12 V. Nota: la JR710E 7AT (a diferencia de las CVT Nissan) en muchas calibraciones NO lleva contador de degradación ATF; si devuelve NRC 0x12/0x31 significa que este TCM no tiene contador ATF que reiniciar.',
    cautionNote:
      'Ejecutar únicamente tras sustituir el ATF (Nissan Matic S). Verifique primero con "Detectar Rutinas 0x31 / 0x3B" si el TCM soporta 21 03 / 3B 02.',
    requiresConfirm: true,
    models: ['D23'],
    source: 'builtin',
  },
  {
    id: 'tcm_jr710e_cd_operation',
    name: 'Modo Operación C/D (Banco / Rodillos)',
    description:
      'Activa/cambia la rutina de operación C/D de fábrica para pruebas en dinamómetro de 1 eje (Work Support $FB).',
    category: 'Transmisión y Calibración',
    protocol: 'routine_31',
    localIdHex: 'FB',
    controlMode: 'temporary',
    startHex: '31FB00',
    precondition: 'key_on_engine_off',
    conditionNote:
      'Contacto ON, motor APAGADO (KOEO). Vehículo detenido en P con freno de estacionamiento puesto sobre banco/dinamómetro.',
    cautionNote:
      'Rutina de soporte de fábrica (Work Support). Úsala únicamente para pruebas en banco de rodillos / 1 eje.',
    requiresConfirm: true,
    models: ['D23'],
    source: 'builtin',
  },
];

/** Returns true when the connected TCM is a Nissan/JATCO JR710E (Alaskan D23 / N_H60B_TCM / X681C) */
export function isNissanPlatformTcm(context?: ActuatorVehicleContext): boolean {
  const target = (context?.ddtTargetName ?? '').toUpperCase();
  const hint = (context?.hardwareHint ?? '').toUpperCase();
  const model = (context?.modelCode ?? '').toUpperCase();

  if (/VGS4NAG2|NAG2|470_VGS/.test(`${target} ${hint}`)) return false;
  if (/N_H60B_TCM|N_H60A_19MY|JR710|RE7R01|ETC94/.test(`${target} ${hint}`)) return true;
  if (/\bX68[A-Z0-9]{2}\b|\bA64\b/.test(hint)) return true;
  if (model === 'D23') return true;
  return false;
}

export interface Kwp30RangeProbeResult {
  requestHex: string;
  rangeLabel: string;
  supported: boolean;
  rawHex: string;
  supportedLids: string[];
  note: string;
}

export interface GetActuatorsOptions {
  /**
   * When true and the matched DDT2000 XML provides actuators, return ONLY actuators
   * published by that exact ECU XML (enriched with curated Spanish descriptions when LIDs match),
   * excluding generic built-ins that are not declared by the identified ECU.
   */
  strictDdtOnly?: boolean;
}

/**
 * Returns vehicle- and fuel-filtered actuators for an ECU.
 */
export function getActuatorsForEcu(
  txId: string,
  ddtActuators?: ActuatorDefinition[],
  context?: ActuatorVehicleContext,
  options?: GetActuatorsOptions
): ActuatorDefinition[] {
  const normTx = txId.trim().toUpperCase();
  const model = (context?.modelCode ?? '').trim().toUpperCase();
  const hasSpecificModel = Boolean(model && model !== 'ALL');
  const vehicleFuel = normTx === '7E0' ? inferVehicleFuelType(context) : 'any';

  if (normTx === '7E0' && isNissanPlatformEcm(context)) {
    return NISSAN_ALASKAN_ECM_ACTUATORS;
  }

  if (normTx === '7E1' && isNissanPlatformTcm(context)) {
    const base = [...NISSAN_JR710E_TCM_ACTUATORS];
    if (!ddtActuators || ddtActuators.length === 0) return base;
    const seen = new Set(base.map((a) => `${a.protocol}:${a.localIdHex.toUpperCase()}`));
    for (const ddtAct of ddtActuators) {
      // Skip invalid N_H60B_TCM XML template placeholder `310000` (LID 0x00 is the read-only supported-LID bitmask query `31 00`, not a clear routine)
      if (ddtAct.protocol === 'routine_31' && ddtAct.localIdHex.toUpperCase() === '00') {
        continue;
      }
      const key = `${ddtAct.protocol}:${ddtAct.localIdHex.toUpperCase()}`;
      if (!seen.has(key)) {
        seen.add(key);
        base.push(ddtAct);
      }
    }
    return base;
  }

  const matchesVehicle = (act: ActuatorDefinition): boolean => {
    if (hasSpecificModel && act.models && act.models.length > 0 && !act.models.includes(model)) {
      return false;
    }
    if (normTx === '7E0' && vehicleFuel !== 'any') {
      const actFuel =
        act.fuelType && act.fuelType !== 'any' ? act.fuelType : inferActuatorFuelFromName(act.name);
      if (actFuel !== 'any' && actFuel !== vehicleFuel) {
        return false;
      }
    }
    return true;
  };

  const builtins = (BUILTIN_ACTUATORS_BY_TX[normTx] ?? []).filter(matchesVehicle);
  if (!ddtActuators || ddtActuators.length === 0) {
    return builtins;
  }

  // Strict exact-ECU mode: only expose actuators explicitly declared in the matched DDT2000 XML,
  // enriching matching LIDs with curated Spanish names/descriptions/preconditions.
  if (options?.strictDdtOnly) {
    const builtinByKey = new Map(
      builtins.map((b) => [`${b.protocol}:${b.localIdHex.toUpperCase()}`, b])
    );
    const seen = new Set<string>();
    const exact: ActuatorDefinition[] = [];
    for (const ddtAct of ddtActuators) {
      if (!matchesVehicle(ddtAct)) continue;
      const key = `${ddtAct.protocol}:${ddtAct.localIdHex.toUpperCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const curated = builtinByKey.get(key);
      exact.push(
        curated
          ? {
              ...ddtAct,
              name: curated.name,
              description: curated.description ?? ddtAct.description,
              conditionNote: curated.conditionNote ?? ddtAct.conditionNote,
              cautionNote: curated.cautionNote ?? ddtAct.cautionNote,
              precondition: curated.precondition,
              cylinderNumber: curated.cylinderNumber ?? ddtAct.cylinderNumber,
              source: 'ddt2000',
            }
          : ddtAct
      );
    }
    return exact;
  }

  const seenKey = new Set(builtins.map((a) => `${a.protocol}:${a.localIdHex.toUpperCase()}`));
  const merged = [...builtins];

  for (const ddtAct of ddtActuators) {
    if (!matchesVehicle(ddtAct)) continue;
    const key = `${ddtAct.protocol}:${ddtAct.localIdHex.toUpperCase()}`;
    if (!seenKey.has(key)) {
      seenKey.add(key);
      merged.push(ddtAct);
    }
  }

  return merged;
}

/**
 * Executes Actuator / Output Control commands on the currently selected ECU.
 * Automatically manages Diagnostic Session (10 C0 -> 10 03) and TesterPresent keep-alive.
 */
export class ActuatorController {
  constructor(private readonly uds: UdsEngine) {}

  private async ensureActuatorSession(): Promise<void> {
    const current = this.uds.getActiveSession();
    if (current === UdsSession.RenaultSupplier || current === UdsSession.ExtendedDiagnostic) {
      return;
    }
    try {
      await this.uds.diagnosticSessionControl(UdsSession.RenaultSupplier);
    } catch {
      try {
        await this.uds.diagnosticSessionControl(UdsSession.ExtendedDiagnostic);
      } catch {
        // Proceed in active session if module accepts 0x30 in default session
      }
    }
  }

  private extractStatusByte(respHex: string, protocol: ActuatorProtocol): number | null {
    // 70 <LID:1B> <Status:1B> or 71 <RID:1B> <Status:1B> or 72 <RID:1B> <Status:1B>
    if (respHex.length >= 6) {
      return parseInt(respHex.slice(4, 6), 16);
    }
    if (protocol === 'uds_2f' && respHex.length >= 8) {
      return parseInt(respHex.slice(6, 8), 16);
    }
    return null;
  }

  async startActuator(actuator: ActuatorDefinition): Promise<ActuatorExecutionResult> {
    await this.ensureActuatorSession();
    this.uds.startKeepAlive(1800);

    let respHex: string;
    try {
      respHex = await this.uds.sendService(actuator.startHex, 4500);
    } catch (err) {
      // Fallback: if 30 <LID> 00 (temporary) rejected with NRC 0x12/0x31, try 30 <LID> 20 (permanent) or vice versa
      if (
        actuator.protocol === 'kwp_30' &&
        actuator.startHex.length === 6 &&
        err instanceof UdsNegativeResponseError &&
        (err.nrc === 0x12 || err.nrc === 0x31)
      ) {
        const altCmd = actuator.startHex.endsWith('00') ? '20' : '00';
        const altHex = `30${actuator.localIdHex}${altCmd}`;
        respHex = await this.uds.sendService(altHex, 4500);
      } else {
        this.uds.stopKeepAlive();
        throw err;
      }
    }

    const statusByte = this.extractStatusByte(respHex, actuator.protocol);
    const decoded = decodeOutputControlStatus(statusByte, actuator.protocol);
    if (decoded.statusCode !== 'running') {
      this.uds.stopKeepAlive();
    }

    return {
      actuatorId: actuator.id,
      action: 'start',
      rawResponseHex: respHex,
      statusByte,
      statusCode: decoded.statusCode,
      statusLabel: decoded.statusLabel,
    };
  }

  async pollActuatorStatus(actuator: ActuatorDefinition): Promise<ActuatorExecutionResult> {
    if (!actuator.statusHex) {
      return {
        actuatorId: actuator.id,
        action: 'status',
        rawResponseHex: '',
        statusByte: null,
        statusCode: 'unknown',
        statusLabel: 'Estado no soportado por este actuador',
      };
    }
    const respHex = await this.uds.sendService(actuator.statusHex, 3000);
    const statusByte = this.extractStatusByte(respHex, actuator.protocol);
    const decoded = decodeOutputControlStatus(statusByte, actuator.protocol);
    if (decoded.statusCode !== 'running') {
      this.uds.stopKeepAlive();
    }
    return {
      actuatorId: actuator.id,
      action: 'status',
      rawResponseHex: respHex,
      statusByte,
      statusCode: decoded.statusCode,
      statusLabel: decoded.statusLabel,
    };
  }

  async stopActuator(actuator: ActuatorDefinition): Promise<ActuatorExecutionResult> {
    try {
      if (!actuator.stopHex) {
        return {
          actuatorId: actuator.id,
          action: 'stop',
          rawResponseHex: '',
          statusByte: 0x11,
          statusCode: 'stopped',
          statusLabel: 'Control devuelto a la ECU',
        };
      }
      const respHex = await this.uds.sendService(actuator.stopHex, 3500);
      const statusByte = this.extractStatusByte(respHex, actuator.protocol);
      const decoded = decodeOutputControlStatus(statusByte ?? 0x11, actuator.protocol);
      return {
        actuatorId: actuator.id,
        action: 'stop',
        rawResponseHex: respHex,
        statusByte,
        statusCode: decoded.statusCode === 'running' ? 'stopped' : decoded.statusCode,
        statusLabel: decoded.statusCode === 'running' ? 'Detenido manualmente' : decoded.statusLabel,
      };
    } finally {
      this.uds.stopKeepAlive();
    }
  }

  /**
   * Safe READ-ONLY KWP2000 0x30 bitmask probe (30 00, 30 20, 30 40, 30 60).
   * Does NOT actuate any output; simply asks the ECU which IOLIDs (if any) are supported.
   */
  async probeSupportedKwp30Ranges(): Promise<Kwp30RangeProbeResult[]> {
    await this.ensureActuatorSession();
    const ranges = [
      { base: 0x00, req: '3000', label: '0x01–0x20' },
      { base: 0x20, req: '3020', label: '0x21–0x40' },
      { base: 0x40, req: '3040', label: '0x41–0x60' },
      { base: 0x60, req: '3060', label: '0x61–0x80' },
    ];
    const results: Kwp30RangeProbeResult[] = [];
    for (const r of ranges) {
      try {
        const resp = await this.uds.sendService(r.req, 2000, 0);
        // Positive response: 70 <base> <4-byte bitmask>
        const maskHex = resp.slice(4, 12);
        const lids: string[] = [];
        if (maskHex.length >= 8) {
          const mask = parseInt(maskHex, 16) >>> 0;
          for (let bit = 0; bit < 32; bit++) {
            if ((mask & (1 << (31 - bit))) !== 0) {
              const lid = r.base + bit + 1;
              if (lid !== 0x20 && lid !== 0x40 && lid !== 0x60 && lid !== 0x80) {
                lids.push(`0x${lid.toString(16).toUpperCase().padStart(2, '0')}`);
              }
            }
          }
        }
        results.push({
          requestHex: r.req,
          rangeLabel: r.label,
          supported: true,
          rawHex: resp,
          supportedLids: lids,
          note: lids.length > 0 ? `${lids.length} LID(s): ${lids.join(', ')}` : `Respondido (${resp})`,
        });
      } catch (err) {
        if (err instanceof UdsNegativeResponseError) {
          const nrcHex = `0x${err.nrc.toString(16).toUpperCase().padStart(2, '0')}`;
          const hint =
            err.nrc === 0x11
              ? 'Servicio 0x30 no soportado por el TCM'
              : err.nrc === 0x12
              ? 'Rango/subfunción no soportada'
              : err.nrc === 0x22
              ? 'Condiciones no cumplidas (ponga motor apagado en P)'
              : err.nrcDescription;
          results.push({
            requestHex: r.req,
            rangeLabel: r.label,
            supported: false,
            rawHex: err.rawPayload,
            supportedLids: [],
            note: `NRC ${nrcHex}: ${hint}`,
          });
          // If the entire 0x30 service is unsupported, no need to query further ranges
          if (err.nrc === 0x11) break;
        } else {
          results.push({
            requestHex: r.req,
            rangeLabel: r.label,
            supported: false,
            rawHex: '',
            supportedLids: [],
            note: err instanceof Error ? err.message : 'Sin respuesta',
          });
        }
      }
    }
    return results;
  }

  /**
   * Safe READ-ONLY Nissan/JATCO TCM Work Support discovery probe:
   * - `31 00` / `31 E0`: KWP2000 bitmask of supported Routine LIDs (0x01–0x20, 0xE1–0xFF)
   * - `3B 00`: KWP2000 bitmask of supported WriteDataByLocalIdentifier LIDs (e.g. 0x02 = ATF_DATA_CLEAR)
   * - `21 03`: Reads ATF Deterioration / Damage counter if present on this TCM calibration
   * Does NOT execute any routine or write any byte.
   */
  async probeSupportedKwpTcmWorkSupport(): Promise<Kwp30RangeProbeResult[]> {
    await this.ensureActuatorSession();

    const KNOWN_31_LABELS: Record<number, string> = {
      0x01: '0x01 (G-Sensor Cal)',
      0x02: '0x02 (Erase Cal Data)',
      0x03: '0x03 (Erase Learning)',
      0x04: '0x04 (Erase Memory)',
      0x05: '0x05 (Clutch Point Learn)',
      0x08: '0x08 (Oil Pump Bleed)',
      0xfa: '0xFA (Erase All Mem)',
      0xfb: '0xFB (C/D Operation)',
    };
    const KNOWN_3B_LABELS: Record<number, string> = {
      0x01: '0x01 (AEB Level)',
      0x02: '0x02 (ATF_DATA_CLEAR)',
      0x03: '0x03 (ECO_RESET)',
    };

    const probes = [
      { req: '3100', base: 0x00, kind: '31' as const, label: 'Rutinas 0x31 (0x01–0x20)' },
      { req: '31E0', base: 0xe0, kind: '31' as const, label: 'Rutinas 0x31 (0xE1–0xFF)' },
      { req: '3B00', base: 0x00, kind: '3B' as const, label: 'Escrituras 0x3B (0x01–0x20)' },
      { req: '2103', base: 0x03, kind: 'atf' as const, label: 'Contador Degradación ATF (21 03)' },
    ];

    const results: Kwp30RangeProbeResult[] = [];
    for (const p of probes) {
      try {
        const resp = await this.uds.sendService(p.req, 2000, 0);
        if (p.kind === 'atf') {
          const dataHex = resp.slice(4);
          const countVal = dataHex.length >= 8 ? parseInt(dataHex.slice(0, 8), 16) : parseInt(dataHex || '0', 16);
          results.push({
            requestHex: p.req,
            rangeLabel: p.label,
            supported: true,
            rawHex: resp,
            supportedLids: ['0x03'],
            note: `Contador ATF presente: ${Number.isFinite(countVal) ? countVal : dataHex} (raw ${resp})`,
          });
          continue;
        }

        const maskHex = resp.slice(4, 12);
        const lids: string[] = [];
        if (maskHex.length >= 8) {
          const mask = parseInt(maskHex, 16) >>> 0;
          const dict = p.kind === '31' ? KNOWN_31_LABELS : KNOWN_3B_LABELS;
          for (let bit = 0; bit < 32; bit++) {
            if ((mask & (1 << (31 - bit))) !== 0) {
              const lid = p.base + bit + 1;
              if (lid === 0x20 || lid === 0x40 || lid === 0x60 || lid === 0x80 || lid === 0x100) continue;
              lids.push(dict[lid] ?? `0x${lid.toString(16).toUpperCase().padStart(2, '0')}`);
            }
          }
        }
        results.push({
          requestHex: p.req,
          rangeLabel: p.label,
          supported: true,
          rawHex: resp,
          supportedLids: lids,
          note: lids.length > 0 ? `Soportados: ${lids.join(', ')}` : `Respondido sin LIDs activos (${resp})`,
        });
      } catch (err) {
        if (err instanceof UdsNegativeResponseError) {
          const nrcHex = `0x${err.nrc.toString(16).toUpperCase().padStart(2, '0')}`;
          const hint =
            p.kind === 'atf' && (err.nrc === 0x12 || err.nrc === 0x31)
              ? 'Este TCM JR710E NO tiene contador de degradación ATF (normal en 7AT vs CVT)'
              : err.nrc === 0x11
              ? 'Servicio no soportado por el TCM'
              : err.nrc === 0x12
              ? 'Subfunción / mapa de bits no soportado'
              : err.nrc === 0x31
              ? 'Fuera de rango (no existe en este TCM)'
              : err.nrcDescription;
          results.push({
            requestHex: p.req,
            rangeLabel: p.label,
            supported: false,
            rawHex: err.rawPayload,
            supportedLids: [],
            note: `NRC ${nrcHex}: ${hint}`,
          });
        } else {
          results.push({
            requestHex: p.req,
            rangeLabel: p.label,
            supported: false,
            rawHex: '',
            supportedLids: [],
            note: err instanceof Error ? err.message : 'Sin respuesta',
          });
        }
      }
    }
    return results;
  }
}
