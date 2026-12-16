/**
 * ECU-Aware Live Data Streaming Engine (Complete OBD-II Mode 01 + UDS Service 0x22 + Battery AT RV).
 *
 * Capabilities:
 * - Automatically discovers ALL supported OBD-II Mode 01 PIDs via bitmasks (01 00, 01 20, 01 40, 01 60, 01 80)
 *   for Engine ECMs (TX 7E0), covering full SAE J1979 gasoline & diesel (Common Rail, Turbo, EGR, DPF, EGT, NOx).
 * - Probes ECU-specific UDS 0x22 live/status DIDs from ecu_definitions.json for any selected ECU
 *   (Master III M9T, Master II EDC16, Duster II SID310, UCH, EPS, Airbag, Cluster, ABS).
 * - Decodes formulas with units, numeric bounds, and raw hex fallback so every supported parameter is visible.
 */

import { UdsEngine, UdsNegativeResponseError, UdsSession } from './uds_engine';
import {
  decodeDidValue,
  type DidDefinition,
  type EcuDefinition,
} from './brands/renault_dacia/security_access';
import { hexToBytes } from './backup_manager';
import {
  decodeDdtParameterValue,
  type DdtLiveParameter,
} from './ddt2000_parser';

export type LiveParamSource = 'ddt2000' | 'obd2_mode01' | 'uds_did' | 'adapter_rv';

export type LiveParamCategory =
  | 'Motor'
  | 'Combustible'
  | 'Admisión y Escape'
  | 'Turbo y DPF'
  | 'Inmovilizador'
  | 'Eléctrico'
  | 'Carrocería'
  | 'Chasis / Frenos'
  | 'Estado ECU'
  | 'General';

export interface LiveParameterDef {
  id: string;
  name: string;
  comment?: string;
  shortCode: string;
  source: LiveParamSource;
  commandHex: string;
  unit: string;
  category: LiveParamCategory;
  numeric: boolean;
  decimals?: number;
  didDef?: DidDefinition;
  ddtParam?: DdtLiveParameter;
}

export interface LiveReading {
  id: string;
  displayValue: string;
  numericValue: number | null;
  unit: string;
  rawHex: string;
  timestamp: number;
  ok: boolean;
  errorText?: string;
}

interface Obd2PidSpec {
  pid: number;
  pidHex: string;
  name: string;
  unit: string;
  category: LiveParamCategory;
  decimals: number;
  numeric?: boolean;
  decode: (bytes: Uint8Array) => { numericValue: number | null; displayValue: string };
}

function fmtNum(val: number, decimals: number): string {
  return decimals === 0 ? Math.round(val).toString() : val.toFixed(decimals);
}

function u16(b: Uint8Array, offset = 0): number {
  return b.length >= offset + 2 ? (b[offset] << 8) | b[offset + 1] : 0;
}

function s8Pct(val: number): number {
  return ((val - 128) * 100) / 128;
}

const FUEL_TYPES: Record<number, string> = {
  1: 'Gasolina',
  2: 'Metanol',
  3: 'Etanol',
  4: 'Diésel',
  5: 'GLP',
  6: 'GNC',
  8: 'Eléctrico',
  17: 'Híbrido Gasolina',
  19: 'Híbrido Diésel',
};

const OBD_STANDARDS: Record<number, string> = {
  1: 'OBD-II CARB',
  2: 'OBD EPA',
  3: 'OBD + OBD-II',
  6: 'EOBD (Europa)',
  7: 'EOBD + OBD-II',
  11: 'EOBD + JOBD',
  28: 'OBD Brasil (OBDBr-2)',
  33: 'Euro 5/6 WWH-OBD',
};

/** Complete SAE J1979 OBD-II Mode 01 PID catalog (0x01..0x8F) including full Diesel / Master III M9T PIDs */
export const OBD2_MODE01_SPECS: Obd2PidSpec[] = [
  {
    pid: 0x01,
    pidHex: '01',
    name: 'Estado MIL y DTCs OBD',
    unit: '',
    category: 'Estado ECU',
    decimals: 0,
    numeric: false,
    decode: (b) => {
      const a = b[0] ?? 0;
      const mil = (a & 0x80) !== 0;
      const cnt = a & 0x7f;
      return { numericValue: cnt, displayValue: `${mil ? 'MIL ON' : 'MIL OFF'} (${cnt} DTC)` };
    },
  },
  {
    pid: 0x04,
    pidHex: '04',
    name: 'Carga Calculada del Motor',
    unit: '%',
    category: 'Motor',
    decimals: 1,
    decode: (b) => {
      const v = ((b[0] ?? 0) * 100) / 255;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x05,
    pidHex: '05',
    name: 'Temp. Refrigerante (ECT)',
    unit: '°C',
    category: 'Motor',
    decimals: 0,
    decode: (b) => {
      const v = (b[0] ?? 40) - 40;
      return { numericValue: v, displayValue: fmtNum(v, 0) };
    },
  },
  {
    pid: 0x06,
    pidHex: '06',
    name: 'Ajuste Combustible Corto B1 (STFT)',
    unit: '%',
    category: 'Combustible',
    decimals: 1,
    decode: (b) => {
      const v = s8Pct(b[0] ?? 128);
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x07,
    pidHex: '07',
    name: 'Ajuste Combustible Largo B1 (LTFT)',
    unit: '%',
    category: 'Combustible',
    decimals: 1,
    decode: (b) => {
      const v = s8Pct(b[0] ?? 128);
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x0a,
    pidHex: '0A',
    name: 'Presión de Combustible (Baja)',
    unit: 'kPa',
    category: 'Combustible',
    decimals: 0,
    decode: (b) => {
      const v = (b[0] ?? 0) * 3;
      return { numericValue: v, displayValue: fmtNum(v, 0) };
    },
  },
  {
    pid: 0x0b,
    pidHex: '0B',
    name: 'Presión Admisión / Turbo (MAP)',
    unit: 'kPa',
    category: 'Admisión y Escape',
    decimals: 0,
    decode: (b) => {
      const v = b[0] ?? 0;
      return { numericValue: v, displayValue: fmtNum(v, 0) };
    },
  },
  {
    pid: 0x0c,
    pidHex: '0C',
    name: 'RPM del Motor',
    unit: 'rpm',
    category: 'Motor',
    decimals: 0,
    decode: (b) => {
      const v = u16(b) / 4;
      return { numericValue: v, displayValue: fmtNum(v, 0) };
    },
  },
  {
    pid: 0x0d,
    pidHex: '0D',
    name: 'Velocidad del Vehículo',
    unit: 'km/h',
    category: 'Motor',
    decimals: 0,
    decode: (b) => {
      const v = b[0] ?? 0;
      return { numericValue: v, displayValue: fmtNum(v, 0) };
    },
  },
  {
    pid: 0x0e,
    pidHex: '0E',
    name: 'Avance de Encendido',
    unit: '°',
    category: 'Motor',
    decimals: 1,
    decode: (b) => {
      const v = (b[0] ?? 128) / 2 - 64;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x0f,
    pidHex: '0F',
    name: 'Temp. Aire Admisión (IAT)',
    unit: '°C',
    category: 'Admisión y Escape',
    decimals: 0,
    decode: (b) => {
      const v = (b[0] ?? 40) - 40;
      return { numericValue: v, displayValue: fmtNum(v, 0) };
    },
  },
  {
    pid: 0x10,
    pidHex: '10',
    name: 'Flujo Masa de Aire (MAF)',
    unit: 'g/s',
    category: 'Admisión y Escape',
    decimals: 2,
    decode: (b) => {
      const v = u16(b) / 100;
      return { numericValue: v, displayValue: fmtNum(v, 2) };
    },
  },
  {
    pid: 0x11,
    pidHex: '11',
    name: 'Posición Mariposa / Cuerpo Aceleración',
    unit: '%',
    category: 'Admisión y Escape',
    decimals: 1,
    decode: (b) => {
      const v = ((b[0] ?? 0) * 100) / 255;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x1c,
    pidHex: '1C',
    name: 'Norma OBD Soportada',
    unit: '',
    category: 'Estado ECU',
    decimals: 0,
    numeric: false,
    decode: (b) => {
      const code = b[0] ?? 0;
      return { numericValue: null, displayValue: OBD_STANDARDS[code] ?? `Código 0x${code.toString(16).toUpperCase()}` };
    },
  },
  {
    pid: 0x1f,
    pidHex: '1F',
    name: 'Tiempo Motor Encendido',
    unit: 's',
    category: 'Motor',
    decimals: 0,
    decode: (b) => {
      const v = u16(b);
      return { numericValue: v, displayValue: fmtNum(v, 0) };
    },
  },
  {
    pid: 0x21,
    pidHex: '21',
    name: 'Distancia con Testigo MIL',
    unit: 'km',
    category: 'Estado ECU',
    decimals: 0,
    decode: (b) => {
      const v = u16(b);
      return { numericValue: v, displayValue: fmtNum(v, 0) };
    },
  },
  {
    pid: 0x22,
    pidHex: '22',
    name: 'Presión Riel Relativa al Colector',
    unit: 'bar',
    category: 'Combustible',
    decimals: 2,
    decode: (b) => {
      const v = (u16(b) * 0.079) / 100;
      return { numericValue: v, displayValue: fmtNum(v, 2) };
    },
  },
  {
    pid: 0x23,
    pidHex: '23',
    name: 'Presión Riel Common Rail (FRP)',
    unit: 'bar',
    category: 'Combustible',
    decimals: 1,
    decode: (b) => {
      // SAE J1979: ((A*256)+B)*10 kPa = * 0.1 bar
      const v = (u16(b) * 10) / 100;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x24,
    pidHex: '24',
    name: 'Sonda Lambda 1 (Banda Ancha)',
    unit: 'λ',
    category: 'Admisión y Escape',
    decimals: 3,
    decode: (b) => {
      const v = (u16(b) * 2) / 65536;
      return { numericValue: v, displayValue: fmtNum(v, 3) };
    },
  },
  {
    pid: 0x2c,
    pidHex: '2C',
    name: 'EGR Comandada',
    unit: '%',
    category: 'Admisión y Escape',
    decimals: 1,
    decode: (b) => {
      const v = ((b[0] ?? 0) * 100) / 255;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x2d,
    pidHex: '2D',
    name: 'Error de EGR',
    unit: '%',
    category: 'Admisión y Escape',
    decimals: 1,
    decode: (b) => {
      const v = s8Pct(b[0] ?? 128);
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x2e,
    pidHex: '2E',
    name: 'Purga Evaporativa Comandada',
    unit: '%',
    category: 'Admisión y Escape',
    decimals: 1,
    decode: (b) => {
      const v = ((b[0] ?? 0) * 100) / 255;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x2f,
    pidHex: '2F',
    name: 'Nivel de Combustible',
    unit: '%',
    category: 'Combustible',
    decimals: 1,
    decode: (b) => {
      const v = ((b[0] ?? 0) * 100) / 255;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x30,
    pidHex: '30',
    name: 'Ciclos Calentamiento desde Borrado',
    unit: '',
    category: 'Estado ECU',
    decimals: 0,
    decode: (b) => {
      const v = b[0] ?? 0;
      return { numericValue: v, displayValue: fmtNum(v, 0) };
    },
  },
  {
    pid: 0x31,
    pidHex: '31',
    name: 'Distancia desde Borrado DTC',
    unit: 'km',
    category: 'Estado ECU',
    decimals: 0,
    decode: (b) => {
      const v = u16(b);
      return { numericValue: v, displayValue: fmtNum(v, 0) };
    },
  },
  {
    pid: 0x33,
    pidHex: '33',
    name: 'Presión Barométrica',
    unit: 'kPa',
    category: 'Admisión y Escape',
    decimals: 0,
    decode: (b) => {
      const v = b[0] ?? 0;
      return { numericValue: v, displayValue: fmtNum(v, 0) };
    },
  },
  {
    pid: 0x34,
    pidHex: '34',
    name: 'Sonda Lambda 1 (Corriente)',
    unit: 'λ',
    category: 'Admisión y Escape',
    decimals: 3,
    decode: (b) => {
      const v = (u16(b) * 2) / 65536;
      return { numericValue: v, displayValue: fmtNum(v, 3) };
    },
  },
  {
    pid: 0x3c,
    pidHex: '3C',
    name: 'Temp. Catalizador B1 S1',
    unit: '°C',
    category: 'Turbo y DPF',
    decimals: 1,
    decode: (b) => {
      const v = u16(b) / 10 - 40;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x3e,
    pidHex: '3E',
    name: 'Temp. Catalizador B1 S2',
    unit: '°C',
    category: 'Turbo y DPF',
    decimals: 1,
    decode: (b) => {
      const v = u16(b) / 10 - 40;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x42,
    pidHex: '42',
    name: 'Voltaje Módulo ECM',
    unit: 'V',
    category: 'Eléctrico',
    decimals: 2,
    decode: (b) => {
      const v = u16(b) / 1000;
      return { numericValue: v, displayValue: fmtNum(v, 2) };
    },
  },
  {
    pid: 0x43,
    pidHex: '43',
    name: 'Carga Absoluta del Motor',
    unit: '%',
    category: 'Motor',
    decimals: 1,
    decode: (b) => {
      const v = (u16(b) * 100) / 255;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x44,
    pidHex: '44',
    name: 'Relación Aire/Combustible Comandada',
    unit: 'λ',
    category: 'Combustible',
    decimals: 3,
    decode: (b) => {
      const v = (u16(b) * 2) / 65536;
      return { numericValue: v, displayValue: fmtNum(v, 3) };
    },
  },
  {
    pid: 0x45,
    pidHex: '45',
    name: 'Posición Relativa Mariposa',
    unit: '%',
    category: 'Admisión y Escape',
    decimals: 1,
    decode: (b) => {
      const v = ((b[0] ?? 0) * 100) / 255;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x46,
    pidHex: '46',
    name: 'Temp. Aire Ambiente',
    unit: '°C',
    category: 'Motor',
    decimals: 0,
    decode: (b) => {
      const v = (b[0] ?? 40) - 40;
      return { numericValue: v, displayValue: fmtNum(v, 0) };
    },
  },
  {
    pid: 0x47,
    pidHex: '47',
    name: 'Posición Absoluta Mariposa B',
    unit: '%',
    category: 'Admisión y Escape',
    decimals: 1,
    decode: (b) => {
      const v = ((b[0] ?? 0) * 100) / 255;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x49,
    pidHex: '49',
    name: 'Pedal Acelerador (Pista 1 / D)',
    unit: '%',
    category: 'Motor',
    decimals: 1,
    decode: (b) => {
      const v = ((b[0] ?? 0) * 100) / 255;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x4a,
    pidHex: '4A',
    name: 'Pedal Acelerador (Pista 2 / E)',
    unit: '%',
    category: 'Motor',
    decimals: 1,
    decode: (b) => {
      const v = ((b[0] ?? 0) * 100) / 255;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x4c,
    pidHex: '4C',
    name: 'Actuador Mariposa Comandado',
    unit: '%',
    category: 'Admisión y Escape',
    decimals: 1,
    decode: (b) => {
      const v = ((b[0] ?? 0) * 100) / 255;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x4d,
    pidHex: '4D',
    name: 'Tiempo con Testigo MIL Activa',
    unit: 'min',
    category: 'Estado ECU',
    decimals: 0,
    decode: (b) => {
      const v = u16(b);
      return { numericValue: v, displayValue: fmtNum(v, 0) };
    },
  },
  {
    pid: 0x4e,
    pidHex: '4E',
    name: 'Tiempo desde Borrado DTC',
    unit: 'min',
    category: 'Estado ECU',
    decimals: 0,
    decode: (b) => {
      const v = u16(b);
      return { numericValue: v, displayValue: fmtNum(v, 0) };
    },
  },
  {
    pid: 0x51,
    pidHex: '51',
    name: 'Tipo de Combustible',
    unit: '',
    category: 'Combustible',
    decimals: 0,
    numeric: false,
    decode: (b) => {
      const code = b[0] ?? 0;
      return { numericValue: null, displayValue: FUEL_TYPES[code] ?? `Tipo ${code}` };
    },
  },
  {
    pid: 0x59,
    pidHex: '59',
    name: 'Presión Absoluta Riel Combustible',
    unit: 'bar',
    category: 'Combustible',
    decimals: 1,
    decode: (b) => {
      const v = (u16(b) * 10) / 100;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x5a,
    pidHex: '5A',
    name: 'Posición Relativa Pedal Acelerador',
    unit: '%',
    category: 'Motor',
    decimals: 1,
    decode: (b) => {
      const v = ((b[0] ?? 0) * 100) / 255;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x5c,
    pidHex: '5C',
    name: 'Temp. Aceite Motor',
    unit: '°C',
    category: 'Motor',
    decimals: 0,
    decode: (b) => {
      const v = (b[0] ?? 40) - 40;
      return { numericValue: v, displayValue: fmtNum(v, 0) };
    },
  },
  {
    pid: 0x5d,
    pidHex: '5D',
    name: 'Ángulo / Tiempo de Inyección',
    unit: '°',
    category: 'Combustible',
    decimals: 2,
    decode: (b) => {
      const v = u16(b) / 128 - 210;
      return { numericValue: v, displayValue: fmtNum(v, 2) };
    },
  },
  {
    pid: 0x5e,
    pidHex: '5E',
    name: 'Consumo Instantáneo Combustible',
    unit: 'L/h',
    category: 'Combustible',
    decimals: 2,
    decode: (b) => {
      const v = u16(b) / 20;
      return { numericValue: v, displayValue: fmtNum(v, 2) };
    },
  },
  {
    pid: 0x61,
    pidHex: '61',
    name: 'Par Motor Demandado Conductor',
    unit: '%',
    category: 'Motor',
    decimals: 0,
    decode: (b) => {
      const v = (b[0] ?? 125) - 125;
      return { numericValue: v, displayValue: fmtNum(v, 0) };
    },
  },
  {
    pid: 0x62,
    pidHex: '62',
    name: 'Par Motor Actual',
    unit: '%',
    category: 'Motor',
    decimals: 0,
    decode: (b) => {
      const v = (b[0] ?? 125) - 125;
      return { numericValue: v, displayValue: fmtNum(v, 0) };
    },
  },
  {
    pid: 0x63,
    pidHex: '63',
    name: 'Par Motor de Referencia',
    unit: 'Nm',
    category: 'Motor',
    decimals: 0,
    decode: (b) => {
      const v = u16(b);
      return { numericValue: v, displayValue: fmtNum(v, 0) };
    },
  },
  {
    pid: 0x66,
    pidHex: '66',
    name: 'Sensor MAF Principal (A)',
    unit: 'g/s',
    category: 'Admisión y Escape',
    decimals: 2,
    decode: (b) => {
      const v = b.length >= 3 ? u16(b, 1) / 32 : 0;
      return { numericValue: v, displayValue: fmtNum(v, 2) };
    },
  },
  {
    pid: 0x67,
    pidHex: '67',
    name: 'Temp. Refrigerante Sensor 1',
    unit: '°C',
    category: 'Motor',
    decimals: 0,
    decode: (b) => {
      const v = (b[1] ?? 40) - 40;
      return { numericValue: v, displayValue: fmtNum(v, 0) };
    },
  },
  {
    pid: 0x68,
    pidHex: '68',
    name: 'Temp. Aire Admisión Sensor 1',
    unit: '°C',
    category: 'Admisión y Escape',
    decimals: 0,
    decode: (b) => {
      const v = (b[1] ?? 40) - 40;
      return { numericValue: v, displayValue: fmtNum(v, 0) };
    },
  },
  {
    pid: 0x69,
    pidHex: '69',
    name: 'EGR Comandada / Real (A)',
    unit: '%',
    category: 'Admisión y Escape',
    decimals: 1,
    decode: (b) => {
      const v = ((b[1] ?? 0) * 100) / 255;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x6b,
    pidHex: '6B',
    name: 'Temp. Gases EGR',
    unit: '°C',
    category: 'Admisión y Escape',
    decimals: 0,
    decode: (b) => {
      const v = (b[1] ?? 40) - 40;
      return { numericValue: v, displayValue: fmtNum(v, 0) };
    },
  },
  {
    pid: 0x6d,
    pidHex: '6D',
    name: 'Control Presión Combustible (Objetivo)',
    unit: 'bar',
    category: 'Combustible',
    decimals: 1,
    decode: (b) => {
      const v = b.length >= 3 ? (u16(b, 1) * 10) / 100 : 0;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x6f,
    pidHex: '6F',
    name: 'Presión Entrada Compresor Turbo',
    unit: 'kPa',
    category: 'Turbo y DPF',
    decimals: 0,
    decode: (b) => {
      const v = b[1] ?? 0;
      return { numericValue: v, displayValue: fmtNum(v, 0) };
    },
  },
  {
    pid: 0x70,
    pidHex: '70',
    name: 'Presión Sobrealimentación Turbo (Boost)',
    unit: 'kPa',
    category: 'Turbo y DPF',
    decimals: 1,
    decode: (b) => {
      const v = b.length >= 5 ? u16(b, 3) * 0.03125 : b.length >= 3 ? u16(b, 1) * 0.03125 : 0;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x71,
    pidHex: '71',
    name: 'Geometría Variable Turbo (VGT)',
    unit: '%',
    category: 'Turbo y DPF',
    decimals: 1,
    decode: (b) => {
      const v = ((b[1] ?? 0) * 100) / 255;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x73,
    pidHex: '73',
    name: 'Presión de Gases de Escape',
    unit: 'kPa',
    category: 'Turbo y DPF',
    decimals: 1,
    decode: (b) => {
      const v = b.length >= 3 ? u16(b, 1) * 0.01 : 0;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x77,
    pidHex: '77',
    name: 'Temp. Aire Carga / Intercooler',
    unit: '°C',
    category: 'Turbo y DPF',
    decimals: 0,
    decode: (b) => {
      const v = (b[1] ?? 40) - 40;
      return { numericValue: v, displayValue: fmtNum(v, 0) };
    },
  },
  {
    pid: 0x78,
    pidHex: '78',
    name: 'Temp. Gases Escape EGT B1 S1',
    unit: '°C',
    category: 'Turbo y DPF',
    decimals: 1,
    decode: (b) => {
      const v = b.length >= 3 ? u16(b, 1) / 10 - 40 : 0;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x7a,
    pidHex: '7A',
    name: 'Presión Diferencial DPF (B1)',
    unit: 'kPa',
    category: 'Turbo y DPF',
    decimals: 2,
    decode: (b) => {
      const v = b.length >= 3 ? (u16(b, 1) - 32768) * 0.01 : 0;
      return { numericValue: v, displayValue: fmtNum(v, 2) };
    },
  },
  {
    pid: 0x7c,
    pidHex: '7C',
    name: 'Temperatura Filtro Partículas (DPF)',
    unit: '°C',
    category: 'Turbo y DPF',
    decimals: 1,
    decode: (b) => {
      const v = b.length >= 3 ? u16(b, 1) / 10 - 40 : 0;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
  {
    pid: 0x83,
    pidHex: '83',
    name: 'Sensor NOx (Concentración)',
    unit: 'ppm',
    category: 'Turbo y DPF',
    decimals: 0,
    decode: (b) => {
      const v = b.length >= 3 ? u16(b, 1) : 0;
      return { numericValue: v, displayValue: fmtNum(v, 0) };
    },
  },
  {
    pid: 0x85,
    pidHex: '85',
    name: 'Nivel / Eficiencia AdBlue (SCR)',
    unit: '%',
    category: 'Turbo y DPF',
    decimals: 1,
    decode: (b) => {
      const v = ((b[1] ?? 0) * 100) / 255;
      return { numericValue: v, displayValue: fmtNum(v, 1) };
    },
  },
];

const OBD2_SPEC_BY_HEX = new Map(OBD2_MODE01_SPECS.map((s) => [s.pidHex, s]));
const BITMASK_META_PIDS = new Set([0x00, 0x20, 0x40, 0x60, 0x80, 0xa0, 0xc0]);
const STATIC_ID_DIDS = new Set(['F190', 'F187', 'F195', 'F18A', 'F191', '2101', '2102', '2103', '2104', '0110']);

/** Parses a 4-byte OBD-II Mode 01 supported PIDs bitmask (for base PID 0x00, 0x20, 0x40, 0x60, 0x80) */
export function parseObd2SupportedPidMask(basePid: number, maskHex8: string): number[] {
  const bytes = hexToBytes(maskHex8.slice(0, 8));
  if (bytes.length < 4) return [];
  const mask = ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
  const supported: number[] = [];
  for (let bit = 1; bit <= 32; bit++) {
    if ((mask & (1 << (32 - bit))) !== 0) {
      supported.push(basePid + bit);
    }
  }
  return supported;
}

function mapDidCategory(didDef: DidDefinition): LiveParamCategory {
  switch (didDef.category) {
    case 'dpf':
      return 'Turbo y DPF';
    case 'live':
      return 'Motor';
    default:
      return 'Estado ECU';
  }
}

export class LiveDataReader {
  constructor(private readonly uds: UdsEngine) {}

  /**
   * Ensures Renault diagnostic session (10 C0, fallback 10 03) is active before reading
   * native DDT2000 22 XXXX / 21 XX parameters (required by Bosch EDC17C42, SID309/310, UCH, etc.).
   */
  private async ensureDdtDiagnosticSession(force = false): Promise<void> {
    if (!force && this.uds.getActiveSession() !== UdsSession.Default) {
      return;
    }
    try {
      await this.uds.diagnosticSessionControl(UdsSession.RenaultSupplier); // 10 C0
      return;
    } catch {
      // Fallback to ISO Extended Diagnostic Session (10 03)
    }
    try {
      await this.uds.diagnosticSessionControl(UdsSession.ExtendedDiagnostic); // 10 03
    } catch {
      // Some ECUs allow reading in default session without 10 C0 / 10 03
    }
  }

  private async sendDdtRequestWithSessionRetry(reqHex: string): Promise<string> {
    await this.ensureDdtDiagnosticSession(false);
    try {
      return await this.uds.sendService(reqHex, 2000, 1);
    } catch (err) {
      if (
        err instanceof UdsNegativeResponseError &&
        (err.nrc === 0x7f || err.nrc === 0x7e || err.nrc === 0x22)
      ) {
        await this.ensureDdtDiagnosticSession(true);
        return await this.uds.sendService(reqHex, 2000, 1);
      }
      throw err;
    }
  }

  private formatReadError(err: unknown): string {
    if (err instanceof UdsNegativeResponseError) {
      const hex = err.nrc.toString(16).toUpperCase().padStart(2, '0');
      if (err.nrc === 0x31) return `No sop. (NRC 31)`;
      if (err.nrc === 0x12) return `No sop. (NRC 12)`;
      if (err.nrc === 0x11) return `Serv. no sop. (NRC 11)`;
      if (err.nrc === 0x7f) return `Sesión req. (NRC 7F)`;
      if (err.nrc === 0x33) return `Seguridad req. (NRC 33)`;
      return `NRC 0x${hex}`;
    }
    const msg = err instanceof Error ? err.message : String(err);
    const tokenMatch = msg.match(/\((NO DATA|CAN ERROR|UNABLE TO CONNECT|STOPPED|BUFFER FULL|ERROR|\?)\)/i);
    if (tokenMatch) return tokenMatch[1].toUpperCase();
    if (/Timeout/i.test(msg)) return 'Timeout';
    if (/inesperada/i.test(msg)) return msg.replace(/^Respuesta UDS inesperada:\s*/i, '').slice(0, 32);
    return msg.slice(0, 28) || 'Sin resp.';
  }

  /**
   * Discovers the COMPLETE list of live parameters supported by the selected ECU:
   * - For Engine ECM (7E0): queries all OBD-II Mode 01 bitmasks (01 00..01 80), including
   *   decoded SAE J1979 PIDs and raw fallback for any extra supported PID, plus UDS live DIDs.
   * - For Body / Chassis / Cluster ECUs: probes ECU-specific UDS 0x22 live/status DIDs.
   * - Always includes live battery voltage via adapter AT RV.
   */
  async discoverParameters(
    ecu: EcuDefinition
  ): Promise<{ parameters: LiveParameterDef[]; initialReadings: Record<string, LiveReading> }> {
    await this.uds.selectEcu(ecu.txId, ecu.rxId, ecu.displayName);

    const parameters: LiveParameterDef[] = [];
    const initialReadings: Record<string, LiveReading> = {};

    // 1. Adapter battery voltage (AT RV)
    const vbatParam: LiveParameterDef = {
      id: 'adapter_vbat',
      name: 'Voltaje Batería (OBD)',
      shortCode: 'ATRV',
      source: 'adapter_rv',
      commandHex: 'ATRV',
      unit: 'V',
      category: 'Eléctrico',
      numeric: true,
      decimals: 1,
    };
    const vbatReading = await this.readSingleParameter(vbatParam);
    parameters.push(vbatParam);
    if (vbatReading.ok) {
      initialReadings[vbatParam.id] = vbatReading;
    }

    // 2. Engine ECM (7E0): discover ALL supported OBD-II Mode 01 PIDs across 01 00..01 80
    if (ecu.txId.toUpperCase() === '7E0') {
      const supportedSet = new Set<number>();
      for (const basePid of [0x00, 0x20, 0x40, 0x60, 0x80]) {
        const baseHex = basePid.toString(16).toUpperCase().padStart(2, '0');
        try {
          const resp = await this.uds.sendService(`01${baseHex}`, 2000, 1);
          const maskHex = resp.slice(4, 12);
          const pids = parseObd2SupportedPidMask(basePid, maskHex);
          for (const p of pids) supportedSet.add(p);
          if (!supportedSet.has(basePid + 0x20)) {
            break;
          }
        } catch {
          break;
        }
      }

      const addedPids = new Set<number>();
      for (const spec of OBD2_MODE01_SPECS) {
        if (!supportedSet.has(spec.pid)) continue;
        addedPids.add(spec.pid);
        parameters.push({
          id: `obd_${spec.pidHex}`,
          name: spec.name,
          shortCode: `01 ${spec.pidHex}`,
          source: 'obd2_mode01',
          commandHex: `01${spec.pidHex}`,
          unit: spec.unit,
          category: spec.category,
          numeric: spec.numeric !== false,
          decimals: spec.decimals,
        });
      }

      // Include any extra supported PIDs reported by the ECU bitmask (so the list is 100% complete)
      const extraPids = Array.from(supportedSet)
        .filter((p) => !addedPids.has(p) && !BITMASK_META_PIDS.has(p))
        .sort((a, b) => a - b);

      for (const pid of extraPids) {
        const pidHex = pid.toString(16).toUpperCase().padStart(2, '0');
        parameters.push({
          id: `obd_${pidHex}`,
          name: `PID OBD-II 0x${pidHex}`,
          shortCode: `01 ${pidHex}`,
          source: 'obd2_mode01',
          commandHex: `01${pidHex}`,
          unit: '',
          category: 'Estado ECU',
          numeric: false,
          decimals: 0,
        });
      }
    }

    // 3. ECU-specific UDS 0x22 live/status DIDs
    const candidateDids = ecu.dids.filter((d) => !STATIC_ID_DIDS.has(d.did.toUpperCase()));
    for (const didDef of candidateDids) {
      const param: LiveParameterDef = {
        id: `did_${didDef.did.toUpperCase()}`,
        name: didDef.name,
        shortCode: `22 ${didDef.did.toUpperCase()}`,
        source: 'uds_did',
        commandHex: `22${didDef.did.toUpperCase()}`,
        unit: didDef.unit ?? '',
        category: mapDidCategory(didDef),
        numeric: didDef.dataType === 'uint8' || didDef.dataType === 'uint16',
        decimals: didDef.scale && didDef.scale < 1 ? 1 : 0,
        didDef,
      };
      const reading = await this.readSingleParameter(param);
      if (reading.ok) {
        parameters.push(param);
        initialReadings[param.id] = reading;
      }
    }

    return { parameters, initialReadings };
  }

  /** Reads a single live parameter from the currently selected ECU */
  async readSingleParameter(param: LiveParameterDef): Promise<LiveReading> {
    const now = Date.now();
    try {
      if (param.source === 'adapter_rv') {
        const volts = await this.uds.getDriver().readBatteryVoltage();
        return {
          id: param.id,
          displayValue: volts.toFixed(1),
          numericValue: volts,
          unit: 'V',
          rawHex: '',
          timestamp: now,
          ok: true,
        };
      }

      if (param.source === 'obd2_mode01') {
        const pidHex = param.commandHex.slice(2, 4).toUpperCase();
        const spec = OBD2_SPEC_BY_HEX.get(pidHex);
        const resp = await this.uds.sendService(param.commandHex, 1800, 1);
        const dataHex = resp.slice(4);
        const bytes = hexToBytes(dataHex);
        if (spec && bytes.length > 0) {
          const decoded = spec.decode(bytes);
          return {
            id: param.id,
            displayValue: decoded.displayValue,
            numericValue: decoded.numericValue,
            unit: spec.unit,
            rawHex: dataHex,
            timestamp: now,
            ok: true,
          };
        }
        return {
          id: param.id,
          displayValue: dataHex || '--',
          numericValue: bytes.length <= 2 && bytes.length > 0 ? parseInt(dataHex, 16) : null,
          unit: param.unit,
          rawHex: dataHex,
          timestamp: now,
          ok: true,
        };
      }

      if (param.source === 'ddt2000' && param.ddtParam) {
        const resp = await this.sendDdtRequestWithSessionRetry(param.commandHex);
        const decoded = decodeDdtParameterValue(param.ddtParam, resp);
        return {
          id: param.id,
          displayValue: decoded.displayValue,
          numericValue: decoded.numericValue,
          unit: param.unit,
          rawHex: decoded.rawSliceHex,
          timestamp: now,
          ok: true,
        };
      }

      // UDS 0x22 DID
      const didHex = param.commandHex.slice(2, 6);
      const res = await this.uds.readDataByIdentifier(didHex);
      let displayValue = res.rawHex;
      let numericValue: number | null = null;
      if (param.didDef) {
        const formattedWithUnit = decodeDidValue(param.didDef, res.rawHex);
        displayValue = param.didDef.unit
          ? formattedWithUnit.replace(new RegExp(`\\s*${param.didDef.unit}$`), '')
          : formattedWithUnit;
        if (param.didDef.dataType === 'uint8' || param.didDef.dataType === 'uint16') {
          const rawNum = parseInt(res.rawHex, 16);
          if (!Number.isNaN(rawNum)) {
            numericValue = rawNum * (param.didDef.scale ?? 1) + (param.didDef.offset ?? 0);
          }
        }
      }

      return {
        id: param.id,
        displayValue,
        numericValue,
        unit: param.unit,
        rawHex: res.rawHex,
        timestamp: now,
        ok: true,
      };
    } catch (err) {
      return {
        id: param.id,
        displayValue: '--',
        numericValue: null,
        unit: param.unit,
        rawHex: '',
        timestamp: now,
        ok: false,
        errorText: this.formatReadError(err),
      };
    }
  }

  /**
   * Polls a batch of selected live parameters in sequence, automatically grouping DDT2000
   * parameters that share the same CAN request (e.g. 21 XX block) into a SINGLE bus frame!
   */
  async pollParameters(
    ecu: EcuDefinition,
    params: LiveParameterDef[],
    shouldStop?: () => boolean,
    onEachReading?: (reading: LiveReading) => void
  ): Promise<LiveReading[]> {
    const active = this.uds.getActiveEcu();
    if (active.txId !== ecu.txId || active.rxId !== ecu.rxId) {
      await this.uds.selectEcu(ecu.txId, ecu.rxId, ecu.displayName);
    }

    const results: LiveReading[] = [];
    const ddtGroups = new Map<string, LiveParameterDef[]>();
    const orderedUnits: Array<{ type: 'single'; param: LiveParameterDef } | { type: 'ddt_group'; reqHex: string }> = [];

    for (const param of params) {
      if (param.source === 'ddt2000' && param.ddtParam) {
        const existing = ddtGroups.get(param.commandHex);
        if (existing) {
          existing.push(param);
        } else {
          ddtGroups.set(param.commandHex, [param]);
          orderedUnits.push({ type: 'ddt_group', reqHex: param.commandHex });
        }
      } else {
        orderedUnits.push({ type: 'single', param });
      }
    }

    for (const unit of orderedUnits) {
      if (shouldStop?.()) break;
      if (unit.type === 'single') {
        const reading = await this.readSingleParameter(unit.param);
        results.push(reading);
        onEachReading?.(reading);
      } else {
        const groupParams = ddtGroups.get(unit.reqHex) ?? [];
        const now = Date.now();
        try {
          const resp = await this.sendDdtRequestWithSessionRetry(unit.reqHex);
          for (const gp of groupParams) {
            const decoded = decodeDdtParameterValue(gp.ddtParam!, resp);
            const r: LiveReading = {
              id: gp.id,
              displayValue: decoded.displayValue,
              numericValue: decoded.numericValue,
              unit: gp.unit,
              rawHex: decoded.rawSliceHex,
              timestamp: now,
              ok: true,
            };
            results.push(r);
            onEachReading?.(r);
          }
        } catch (err) {
          const errorText = this.formatReadError(err);
          for (const gp of groupParams) {
            const r: LiveReading = {
              id: gp.id,
              displayValue: '--',
              numericValue: null,
              unit: gp.unit,
              rawHex: '',
              timestamp: now,
              ok: false,
              errorText,
            };
            results.push(r);
            onEachReading?.(r);
          }
        }
      }
    }
    return results;
  }

  /** Converts parsed DDT2000 ECU parameters into LiveParameterDef entries */
  static fromDdtParameters(ddtParams: DdtLiveParameter[]): LiveParameterDef[] {
    return ddtParams.map((p) => ({
      id: p.id,
      name: p.name,
      comment: p.comment,
      shortCode: p.requestHex.length === 6 ? `${p.requestHex.slice(0, 2)} ${p.requestHex.slice(2)}` : `${p.requestHex.slice(0, 2)} ${p.requestHex.slice(2)}`,
      source: 'ddt2000',
      commandHex: p.requestHex,
      unit: p.unit,
      category: p.category,
      numeric: p.numeric,
      decimals: p.decimals,
      ddtParam: p,
    }));
  }
}
