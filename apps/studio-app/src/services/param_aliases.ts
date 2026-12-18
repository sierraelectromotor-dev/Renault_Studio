import type { LiveParameterDef } from '@renault-studio/core-uds';

const PARAM_ALIASES_STORAGE_KEY = 'renault_studio_param_aliases_v1';

export type CustomAliasMap = Record<string, string>;

export interface BuiltInAliasEntry {
  alias: string;
  hint?: string;
}

/**
 * Strips verbose Nissan/DDT2000 prefixes such as:
 * - "DataRead_$2101_#022_bit0_ATF TEMP 1" -> "ATF TEMP 1"
 * - "DataRead_$01_#022_ATF TEMP 1"       -> "ATF TEMP 1"
 * - "DataRead_ATF_TEMP"                  -> "ATF_TEMP"
 */
export function stripDdtNissanPrefix(rawName: string): string {
  return rawName
    .replace(/^DataRead_\$[0-9A-Fa-f]+_#\d+_bit\d+_/i, '')
    .replace(/^DataRead_\$[0-9A-Fa-f]+_#\d+_/i, '')
    .replace(/^DataRead_/i, '')
    .trim();
}

/**
 * Curated Spanish workshop aliases for JATCO JR710E (RE7R01A) 7-speed AT (Renault Alaskan D23 / Nissan Navara)
 * and common Renault/Nissan DDT2000 parameters. Keys are uppercase stripped names.
 */
const JR710E_ALIASES: Record<string, BuiltInAliasEntry> = {
  'ATF TEMP 1': { alias: 'Temp. Aceite ATF 1' },
  'ATF TEMP 2': { alias: 'Temp. Aceite ATF 2' },
  'ATF TEMP SE 1': { alias: 'Voltaje Sensor Temp. ATF 1' },
  'OUTPUT REV': { alias: 'Vel. Eje Salida OSS (RPM)', hint: 'DTC P0720' },
  'VHCL/S SE-A/T': { alias: 'Vel. Vehículo Sensor A/T (OSS)', hint: 'DTC P0720' },
  'ESTM VSP SIG': { alias: 'Vel. Vehículo Estimada (CAN)' },
  'VEHICLE SPEED': { alias: 'Vel. Vehículo Tablero/ABS (MTR)', hint: 'Comparar con OSS' },
  'INPUT SPEED': { alias: 'Vel. Entrada / Turbina (ISS 1)' },
  'F CARR GR REV': { alias: 'Vel. Portasatélites Del. (ISS 2)' },
  'F SUN GR REV': { alias: 'Vel. Engranaje Solar Del.' },
  'ENGINE SPEED': { alias: 'RPM Motor (CAN ECM)' },
  'TC SLIP SPEED': { alias: 'Deslizamiento Convertidor (TCC)' },
  'SLCT LVR POSI': { alias: 'Palanca Selectora (P/R/N/D)' },
  'SHIFT IND SIGNAL': { alias: 'Indicador Marcha Tablero' },
  'GEAR': { alias: 'Marcha Actual' },
  'NEXT GR POSI': { alias: 'Siguiente Marcha' },
  'GEAR RATIO': { alias: 'Relación de Transmisión', hint: '1ra ≈ 4.886' },
  'BATTERY VOLT': { alias: 'Voltaje Batería (TCM)' },
  'ACCELE POSI': { alias: 'Pedal Acelerador (relativo)' },
  'THROTTLE POSI': { alias: 'Posición Mariposa (relativo)' },
  'ENGINE TORQUE': { alias: 'Torque Motor' },
  'ENG TORQUE D': { alias: 'Torque Motor Demandado' },
  'INPUT TRQ S': { alias: 'Torque Entrada (S)' },
  'INPUT TRQ L/P': { alias: 'Torque Entrada (Línea)' },
  'LINE PRES SOL': { alias: 'Solenoide Presión Línea "A" (Cmd)' },
  'L/P SOL MON': { alias: 'Corriente Real Línea "A"', hint: 'P: 0.2–0.6 A' },
  'TCC SOLENOID': { alias: 'Solenoide Convertidor TCC (Cmd)' },
  'TCC SOL MON': { alias: 'Corriente Real TCC', hint: 'P: 0 A' },
  'L/B SOLENOID': { alias: 'Solenoide Freno Baja "E" L/B (Cmd)' },
  'L/B SOL MON': { alias: 'Corriente Real L/B "E"', hint: 'P: 0–0.05 A' },
  'FR/B SOLENOID': { alias: 'Solenoide Freno Del. "C" FR/B (Cmd)' },
  'FR/B SOL MON': { alias: 'Corriente Real FR/B "C"', hint: 'P: 0.6–0.8 A' },
  'HLR/C SOL': { alias: 'Solenoide Embrague HLR/C "D" (Cmd)' },
  'HLR/C SOL MON': { alias: 'Corriente Real HLR/C "D"', hint: 'P: 0–0.05 A' },
  'I/C SOLENOID': { alias: 'Solenoide Embrague Ent. "B" I/C (Cmd)' },
  'I/C SOL MON': { alias: 'Corriente Real I/C "B"', hint: 'P: 0.6–0.8 A' },
  'D/C SOLENOID': { alias: 'Solenoide Embrague Dir. "G" D/C (Cmd)' },
  'D/C SOL MON': { alias: 'Corriente Real D/C "G"', hint: 'P: 0.6–0.8 A' },
  '2346/B SOL': { alias: 'Solenoide Freno 2346/B "F" (Cmd)' },
  '2346/B SOL MON': { alias: 'Corriente Real 2346/B "F"', hint: 'P: 0–0.05 A' },
  'ON OFF SOL': { alias: 'Solenoide Anti-Interlock On/Off (Cmd)' },
  'ON OFF SOL MON': { alias: 'Monitor Anti-Interlock On/Off' },
  'TRGT PRES L/P': { alias: 'Presión Objetivo Línea' },
  'TRGT PRES TCC': { alias: 'Presión Objetivo TCC' },
  'TRGT PRES L/B': { alias: 'Presión Objetivo L/B "E"' },
  'TRGT PRES FR/B': { alias: 'Presión Objetivo FR/B "C"' },
  'TRG PRE HLR/C': { alias: 'Presión Objetivo HLR/C "D"' },
  'TRGT PRES I/C': { alias: 'Presión Objetivo I/C "B"' },
  'TRGT PRES D/C': { alias: 'Presión Objetivo D/C "G"' },
  'TRG PRE 2346/B': { alias: 'Presión Objetivo 2346/B "F"' },
  'F-SAFE IND/L': { alias: 'Modo Emergencia (Fail-Safe)' },
  'ATF WARN LAMP': { alias: 'Testigo Temp. Alta ATF' },
  'SHIFT MODE': { alias: 'Modo de Cambios' },
  'SHIFT SCHEDULE': { alias: 'Mapa de Cambios' },
  'BRAKESW': { alias: 'Interruptor Pedal Freno' },
  'STARTER RELAY': { alias: 'Relé de Arranque (P/N)' },
  'START RLY MON': { alias: 'Monitor Relé de Arranque' },
  'RANGE SW 1': { alias: 'Switch Rango 1 (PNP)' },
  'RANGE SW 2': { alias: 'Switch Rango 2 (PNP)' },
  'RANGE SW 3': { alias: 'Switch Rango 3 (PNP)' },
  'RANGE SW 4': { alias: 'Switch Rango 4 (PNP)' },
  'MANU MODE SW': { alias: 'Switch Modo Manual (M)' },
  'NON M-MODE SW': { alias: 'Switch Modo No-Manual' },
  'UP SW LEVER': { alias: 'Palanca Subir Cambio (+)' },
  'DOWN SW LEVER': { alias: 'Palanca Bajar Cambio (-)' },
  'TOW MODE SW': { alias: 'Switch Modo Remolque (Tow)' },
  'ABS SIGNAL': { alias: 'Señal ABS Activo' },
  'CLSD THL POS': { alias: 'Mariposa Cerrada (Ralentí)' },
  'W/O THL POS': { alias: 'Acelerador a Fondo (WOT)' },
  'DRV CST JUDGE': { alias: 'Estado Carga / Inercia' },
  'G SEN SLOPE': { alias: 'Sensor Pendiente G' },
  '(TBD)RT_DTC_HIGH MID': { alias: 'DTC Tiempo Real (dec/hex)', hint: '1824 = P0720' },
  '(TBD)7AT14': { alias: 'Voltaje Sensor Temp. ATF 2 (est.)' },
  'LOW/B PARTS': { alias: 'Fallo Mec. Freno Baja L/B' },
  'HC/IC/FRB PARTS': { alias: 'Fallo Mec. HC/IC/FRB' },
  'IC/FRB PARTS': { alias: 'Fallo Mec. IC/FRB' },
  'HLR/C PARTS': { alias: 'Fallo Mec. HLR/C' },
  'D/C PARTS': { alias: 'Fallo Mec. D/C' },
  'FR/B PARTS': { alias: 'Fallo Mec. FR/B' },
  '2346/B PARTS': { alias: 'Fallo Mec. 2346/B' },
  '2346B/DC PARTS': { alias: 'Fallo Mec. 2346B/DC' },
};

export function makeAliasStorageKey(ecuTxId: string, paramId: string): string {
  return `${ecuTxId.trim().toUpperCase()}::${paramId}`;
}

export function loadCustomParamAliases(): CustomAliasMap {
  try {
    const raw = localStorage.getItem(PARAM_ALIASES_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as CustomAliasMap) : {};
  } catch {
    return {};
  }
}

export function persistCustomParamAliases(map: CustomAliasMap): void {
  try {
    localStorage.setItem(PARAM_ALIASES_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

export interface ResolvedParamDisplay {
  displayName: string;
  originalName: string;
  hint?: string;
  isCustom: boolean;
  isBuiltIn: boolean;
}

export function resolveParamDisplay(
  param: Pick<LiveParameterDef, 'id' | 'name'>,
  ecuTxId: string,
  customAliases: CustomAliasMap
): ResolvedParamDisplay {
  const key = makeAliasStorageKey(ecuTxId, param.id);
  const custom = customAliases[key]?.trim();
  const stripped = stripDdtNissanPrefix(param.name);
  const builtIn = JR710E_ALIASES[stripped.toUpperCase()];

  if (custom) {
    return {
      displayName: custom,
      originalName: param.name,
      hint: builtIn?.hint,
      isCustom: true,
      isBuiltIn: false,
    };
  }

  if (builtIn) {
    return {
      displayName: builtIn.alias,
      originalName: param.name,
      hint: builtIn.hint,
      isCustom: false,
      isBuiltIn: true,
    };
  }

  // If the name has a verbose Nissan DDT2000 prefix, show the cleaner core name as display label
  if (stripped && stripped !== param.name) {
    return {
      displayName: stripped,
      originalName: param.name,
      isCustom: false,
      isBuiltIn: false,
    };
  }

  return {
    displayName: param.name,
    originalName: param.name,
    isCustom: false,
    isBuiltIn: false,
  };
}
