/**
 * JATCO JR710E (RE7R01A) 7-Speed Automatic Transmission — Road Test Reference & Live Evaluator
 *
 * Official specifications derived from ATSG Technical Service Information (JATCO JR710E / RE7R01A):
 * - Page 5, Figure 4: Component Application Chart (B1, C1, C2 Front/Rear, C3, B2 Inner/Outer, B3, B4, F1, F2)
 * - Page 5, Figure 5: Gear Ratios (plus verified Renault Alaskan / Nissan Navara D23 ratios)
 * - Page 6, Figure 6: Solenoid Location, Identification, and Application Chart (9 solenoids)
 * - Page 8–10, Figures 9–12: Solenoid DTCs, Normally Vented / Normally Applied / Normally Closed & coil Ω
 * - Page 12, Figures 14–15: Output Shaft Speed Sensor (OSS) vs Vehicle Speed MTR (P0720 fallback behavior)
 *
 * Live telemetry layout verified directly against Renault Alaskan D23 TCM (7E1/7E9, ref X681C,
 * DDT2000 XML `N_H60B_TCM_20160331`) using single-frame KWP2000 `21 01` in session `10 C0`.
 */

export type Jr710eRangeId =
  | 'Park'
  | 'Reverse'
  | 'Neutral'
  | 'D-1st'
  | 'D-2nd'
  | 'D-3rd'
  | 'D-4th'
  | 'D-5th'
  | 'D-6th'
  | 'D-7th'
  | 'M-1st';

export type Jr710eSolenoidKey =
  | 'line_pressure'
  | 'tcc'
  | 'direct_clutch'
  | 'front_brake'
  | 'input_clutch'
  | 'hlr_clutch'
  | 'low_brake'
  | 'brake_2346'
  | 'anti_interlock';

export type Jr710eComponentKey =
  | 'front_brake_b1'
  | 'input_clutch_c1'
  | 'direct_c2_front'
  | 'direct_c2_rear'
  | 'hlr_clutch_c3'
  | 'low_brake_b2_inner'
  | 'low_brake_b2_outer'
  | 'brake_2346_b3'
  | 'reverse_brake_b4'
  | 'roller_f1'
  | 'sprag_f2';

export type Jr710eRatioSetId = 'alaskan_d23' | 'atsg_1' | 'atsg_2' | 'atsg_3';

export interface Jr710eSolenoidMeta {
  key: Jr710eSolenoidKey;
  shortLabel: string;
  atsgTitle: string;
  solLetter: string;
  controlType: 'PWM (N.V.)' | 'PWM (N.A.)' | 'On/Off (N.C.)';
  /** True when low current (0–0.05A) = clutch applied (Normally Applied) */
  normallyApplied: boolean;
  isOnOff: boolean;
  dtcCode: string;
  resistanceSpec: string;
  pidMonName: string;
  pidCmdName: string;
  componentRef: string;
  behaviorNote: string;
}

export interface Jr710eSolenoidExpectedCell {
  /** Exact text shown in ATSG Page 6 Figure 6 */
  label: string;
  kind: 'pwm' | 'onoff';
  /** Nominal ATSG lower bound in Amps (for PWM) */
  minA?: number;
  /** Nominal ATSG upper bound in Amps (for PWM) */
  maxA?: number;
  /** Practical tolerance lower bound in Amps accounting for sensor/dither offset */
  tolMinA?: number;
  /** Practical tolerance upper bound in Amps */
  tolMaxA?: number;
  /** Expected logical state for On/Off solenoid */
  expectedOn?: boolean;
  /** Whether the controlled clutch/brake is hydraulically APPLIED in this range */
  clutchApplied?: boolean;
  /** Footnote marker from ATSG Page 6 */
  footnote?: '*' | '**' | '***';
}

export interface Jr710eComponentMeta {
  key: Jr710eComponentKey;
  group: string;
  shortLabel: string;
  subLabel?: string;
  code: string;
  solenoidKey?: Jr710eSolenoidKey;
}

export interface Jr710eRatioSet {
  id: Jr710eRatioSetId;
  label: string;
  subtitle: string;
  ratios: Partial<Record<Jr710eRangeId, number>>;
}

export type Jr710eSolenoidEvalStatus = 'ok' | 'modulating' | 'out_of_spec' | 'na';

export interface Jr710eSolenoidEvaluation {
  key: Jr710eSolenoidKey;
  liveDisplay: string;
  liveAmps: number | null;
  liveOn: boolean | null;
  cmdAmps: number | null;
  cmdOn: boolean | null;
  targetPressKpa: number | null;
  expectedLabel: string;
  status: Jr710eSolenoidEvalStatus;
  reason?: string;
}

export interface Jr710eMechanicalPartFlags {
  hlrClutchFail: boolean;
  icFrbFail: boolean;
  hcIcFrbFail: boolean;
  lowBrakeFail: boolean;
  b2346DcFail: boolean;
  b2346Fail: boolean;
  frontBrakeFail: boolean;
  directClutchFail: boolean;
}

export interface Jr710eLiveTelemetry {
  timestampMs: number;
  rawHex: string;
  /** Cluster/ABS CAN Vehicle Speed (Byte 89: VEHICLE SPEED) in km/h */
  vehicleSpeedMtrKmh: number;
  /** Transmission OSS Vehicle Speed (Byte 6: VHCL/S SE-A/T) in km/h */
  vehicleSpeedAtKmh: number;
  /** Estimated VSP Signal (Byte 7: ESTM VSP SIG) in km/h */
  estimatedSpeedKmh: number;
  /** Output Shaft Speed sensor (Byte 8–9: OUTPUT REV) in rpm */
  outputShaftRpm: number;
  /** Input Speed Sensor 1 / Turbine (Byte 10–11: INPUT SPEED) in rpm */
  inputSpeed1Rpm: number;
  /** Front Sun Gear Speed (Byte 12–13: F SUN GR REV) in rpm */
  frontSunGearRpm: number;
  /** Input Speed Sensor 2 / Front Carrier (Byte 14–15: F CARR GR REV) in rpm */
  inputSpeed2Rpm: number;
  /** Engine Speed via CAN (Byte 16–17: ENGINE SPEED) in rpm */
  engineRpm: number;
  /** Torque Converter Slip Speed (Byte 18–19 signed: TC SLIP SPEED) in rpm */
  tcSlipRpm: number;
  /** Accelerator Pedal Position (0–8 scale from Byte 20, converted to %) */
  accelPedalPct: number;
  /** Throttle Position (0–8 scale from Byte 21, converted to %) */
  throttlePct: number;
  /** ATF Temperature Sensor 1 (Byte 22, offset -55) in °C */
  atfTemp1C: number;
  /** ATF Temperature Sensor 2 (Byte 23, offset -55) in °C */
  atfTemp2C: number;
  /** TCM Supply Voltage (Byte 26–27 / 1000) in V */
  batteryVolt: number;
  /** Actual Measured Gear Ratio (Byte 60–61 / 1000) */
  gearRatio: number;
  /** Selector Lever Position (Byte 97 enum) */
  selectorLever: string;
  /** Shift Indicator Signal (Byte 95 enum) */
  shiftIndicator: string;
  /** Current Commanded Gear 1..7 (Byte 98) */
  gearNumber: number;
  /** Next Gear Position 1..7 (Byte 99) */
  nextGearNumber: number;
  /** Shift Mode (Byte 100 enum: NOMAL, FAIL, MANU, ECO, etc.) */
  shiftMode: string;
  /** Manual Mode Switch (Byte 91 bit0) */
  manualMode: boolean;
  /** Brake Pedal Switch (Byte 92 bit3) */
  brakePressed: boolean;
  /** Drive vs Coast judgment (Byte 94 bit0) */
  coastMode: boolean;
  /** Fail-Safe Indicator Lamp (Byte 96 bit5) */
  failSafeActive: boolean;
  /** ATF Overtemp Warning Lamp (Byte 96 bit4) */
  atfWarnActive: boolean;
  /** Real-time DTC active inside 21 01 (Byte 3–4) */
  activeDtcCode: string | null;
  /** Active ATSG Table Row ID resolved from selector + gear + manual mode */
  activeRangeId: Jr710eRangeId;
  /** Monitored actual currents in Amps (Bytes 44–59) */
  solMonAmps: Record<Exclude<Jr710eSolenoidKey, 'anti_interlock'>, number>;
  /** Commanded target currents in Amps (Bytes 28–43) */
  solCmdAmps: Record<Exclude<Jr710eSolenoidKey, 'anti_interlock'>, number>;
  /** Target hydraulic pressures in kPa (Bytes 72–87) */
  targetPressKpa: Record<Exclude<Jr710eSolenoidKey, 'anti_interlock'>, number>;
  /** Anti-Interlock On/Off Solenoid Monitor (Byte 96 bit2) */
  antiInterlockMonOn: boolean;
  /** Anti-Interlock On/Off Solenoid Command (Byte 96 bit0) */
  antiInterlockCmdOn: boolean;
  /** TCM internal mechanical clutch/brake fault judgment bits (Bytes 94 & 105) */
  mechanicalFlags: Jr710eMechanicalPartFlags;
}

export interface Jr710eRoadTestAlert {
  id: string;
  severity: 'danger' | 'warning' | 'info';
  title: string;
  detail: string;
}

export interface Jr710eEvaluationReport {
  activeRangeId: Jr710eRangeId;
  solenoids: Record<Jr710eSolenoidKey, Jr710eSolenoidEvaluation>;
  okCount: number;
  modulatingCount: number;
  outOfSpecCount: number;
  expectedRatio: number | null;
  ratioErrorPct: number | null;
  ratioInSpec: boolean | null;
  speedDeltaKmh: number;
  alerts: Jr710eRoadTestAlert[];
}

// ============================================================================
// OFFICIAL ATSG PAGE 6 SOLENOID METADATA (EXACT COLUMN ORDER)
// ============================================================================

export const JR710E_SOLENOIDS: Jr710eSolenoidMeta[] = [
  {
    key: 'line_pressure',
    shortLabel: 'Presión Línea "A"',
    atsgTitle: 'Line Pressure Sol "A"',
    solLetter: 'A (PWM)',
    controlType: 'PWM (N.V.)',
    normallyApplied: false,
    isOnOff: false,
    dtcCode: 'P0745',
    resistanceSpec: '5.0–7.5 Ω',
    pidMonName: 'L/P SOL MON',
    pidCmdName: 'LINE PRES SOL',
    componentRef: 'Bomba / Presión principal',
    behaviorNote: 'Modula según carga motor: baja corriente = alta presión de línea; alta corriente = baja presión.',
  },
  {
    key: 'tcc',
    shortLabel: 'TCC Convertidor',
    atsgTitle: 'TCC Clutch',
    solLetter: 'TCC',
    controlType: 'PWM (N.V.)',
    normallyApplied: false,
    isOnOff: false,
    dtcCode: 'P0740',
    resistanceSpec: '5.0–7.5 Ω',
    pidMonName: 'TCC SOL MON',
    pidCmdName: 'TCC SOLENOID',
    componentRef: 'Embrague convertidor (TCC)',
    behaviorNote: '0 A = liberado · 0.2–0.6 A = Slip Lock-Up · ~0.8 A = bloqueo total (inhibido en ATF frío).',
  },
  {
    key: 'direct_clutch',
    shortLabel: 'Direct Clutch "G"',
    atsgTitle: 'Direct Clutch Sol "G"',
    solLetter: 'G',
    controlType: 'PWM (N.A.)',
    normallyApplied: true,
    isOnOff: false,
    dtcCode: 'P2807',
    resistanceSpec: '5.0–7.5 Ω',
    pidMonName: 'D/C SOL MON',
    pidCmdName: 'D/C SOLENOID',
    componentRef: 'Direct Clutch (C2)',
    behaviorNote: 'Normalmente Aplicado (N.A.): 0–0.05 A = C2 APLICADO (3ª, 4ª, 5ª) · 0.6–0.8 A = C2 LIBERADO.',
  },
  {
    key: 'front_brake',
    shortLabel: 'Front Brake "C"',
    atsgTitle: 'Front Brake Sol "C"',
    solLetter: 'C',
    controlType: 'PWM (N.V.)',
    normallyApplied: false,
    isOnOff: false,
    dtcCode: 'P0795',
    resistanceSpec: '5.0–7.5 Ω',
    pidMonName: 'FR/B SOL MON',
    pidCmdName: 'FR/B SOLENOID',
    componentRef: 'Front Brake (B1)',
    behaviorNote: 'Normalmente Venteado (N.V.): 0.6–0.8 A = B1 APLICADO (P, R, N, 1ª, 7ª) · 0–0.05 A = LIBERADO.',
  },
  {
    key: 'input_clutch',
    shortLabel: 'Input Clutch "B"',
    atsgTitle: 'Input Clutch Sol "B"',
    solLetter: 'B',
    controlType: 'PWM (N.A.)',
    normallyApplied: true,
    isOnOff: false,
    dtcCode: 'P0775 / P0755',
    resistanceSpec: '5.0–7.5 Ω',
    pidMonName: 'I/C SOL MON',
    pidCmdName: 'I/C SOLENOID',
    componentRef: 'Input Clutch (C1)',
    behaviorNote: 'Normalmente Aplicado (N.A.): 0–0.05 A = C1 APLICADO (5ª, 6ª, 7ª) · 0.6–0.8 A = C1 LIBERADO.',
  },
  {
    key: 'hlr_clutch',
    shortLabel: 'High/LR "D"',
    atsgTitle: 'High/LR Clutch Sol "D"',
    solLetter: 'D',
    controlType: 'PWM (N.A.)',
    normallyApplied: true,
    isOnOff: false,
    dtcCode: 'P2713',
    resistanceSpec: '5.0–7.5 Ω',
    pidMonName: 'HLR/C SOL MON',
    pidCmdName: 'HLR/C SOL',
    componentRef: 'Hi & LR Clutch (C3)',
    behaviorNote: 'Normalmente Aplicado (N.A.): 0–0.05 A = C3 APLICADO (P, R, N, 1ª, 4ª–7ª) · 0.6–0.8 A = LIBERADO (2ª, 3ª).',
  },
  {
    key: 'low_brake',
    shortLabel: 'Low Brake "E"',
    atsgTitle: 'Low Brake Sol "E"',
    solLetter: 'E',
    controlType: 'PWM (N.V.)',
    normallyApplied: false,
    isOnOff: false,
    dtcCode: 'P2722',
    resistanceSpec: '5.0–7.5 Ω',
    pidMonName: 'L/B SOL MON',
    pidCmdName: 'L/B SOLENOID',
    componentRef: 'Low Brake (B2)',
    behaviorNote: 'Normalmente Venteado (N.V.): 0.6–0.8 A = B2 APLICADO (1ª, 2ª, 3ª) · 0–0.05 A = LIBERADO.',
  },
  {
    key: 'brake_2346',
    shortLabel: '2346 Brake "F"',
    atsgTitle: '2346 Brake Sol "F"',
    solLetter: 'F',
    controlType: 'PWM (N.V.)',
    normallyApplied: false,
    isOnOff: false,
    dtcCode: 'P2731',
    resistanceSpec: '5.0–7.5 Ω',
    pidMonName: '2346/B SOL MON',
    pidCmdName: '2346/B SOL',
    componentRef: '2,3,4,6 Brake (B3)',
    behaviorNote: 'Normalmente Venteado (N.V.): 0.6–0.8 A = B3 APLICADO (2ª, 3ª, 4ª, 6ª) · 0–0.05 A = LIBERADO.',
  },
  {
    key: 'anti_interlock',
    shortLabel: 'Anti-Interlock "A"',
    atsgTitle: 'Anti-Interlock Sol "A"',
    solLetter: 'A (On/Off)',
    controlType: 'On/Off (N.C.)',
    normallyApplied: false,
    isOnOff: true,
    dtcCode: 'P0750',
    resistanceSpec: '24–30 Ω',
    pidMonName: 'ON OFF SOL MON',
    pidCmdName: 'ON OFF SOL',
    componentRef: 'Válvula Anti-Interlock / Inhib. R',
    behaviorNote: 'Normalmente Cerrado (On/Off): ON en D-1ª/2ª/3ª (habilita Low Brake), OFF en D-4ª..7ª (habilita Input Clutch). En P/N puede activarse como inhibidor de reversa.',
  },
];

// Helpers to build ATSG Page 6 cells concisely
const LP_MOD: Jr710eSolenoidExpectedCell = {
  label: '0.2–0.6A*',
  kind: 'pwm',
  minA: 0.2,
  maxA: 0.6,
  tolMinA: 0.08,
  tolMaxA: 0.88,
  footnote: '*',
};
const TCC_OFF: Jr710eSolenoidExpectedCell = {
  label: '0A',
  kind: 'pwm',
  minA: 0,
  maxA: 0.05,
  tolMinA: 0,
  tolMaxA: 0.12,
  clutchApplied: false,
};
const TCC_SLIP: Jr710eSolenoidExpectedCell = {
  label: '0.2–0.6A**',
  kind: 'pwm',
  minA: 0.2,
  maxA: 0.6,
  tolMinA: 0, // 0A is valid whenever TCC slip is not currently engaged
  tolMaxA: 0.85,
  footnote: '**',
};
const TCC_LOCK: Jr710eSolenoidExpectedCell = {
  label: '0.8A***',
  kind: 'pwm',
  minA: 0.6,
  maxA: 0.85,
  tolMinA: 0, // May be 0A or slip depending on load/temp/speed (ATSG ***)
  tolMaxA: 0.95,
  footnote: '***',
};
const LOW_A = (clutchApplied: boolean): Jr710eSolenoidExpectedCell => ({
  label: '0–0.05A',
  kind: 'pwm',
  minA: 0,
  maxA: 0.05,
  tolMinA: 0,
  tolMaxA: 0.14,
  clutchApplied,
});
const HIGH_A = (clutchApplied: boolean): Jr710eSolenoidExpectedCell => ({
  label: '0.6–0.8A',
  kind: 'pwm',
  minA: 0.6,
  maxA: 0.8,
  tolMinA: 0.48,
  tolMaxA: 0.94,
  clutchApplied,
});
const ONOFF = (expectedOn: boolean): Jr710eSolenoidExpectedCell => ({
  label: expectedOn ? 'ON' : 'Off',
  kind: 'onoff',
  expectedOn,
  clutchApplied: expectedOn,
});

export interface Jr710eSolenoidChartRow {
  rangeId: Jr710eRangeId;
  displayLabel: string;
  /** Whether row appears explicitly in ATSG Page 6 solenoid table */
  inAtsgPage6Table: boolean;
  cells: Record<Jr710eSolenoidKey, Jr710eSolenoidExpectedCell>;
}

/** Exact ATSG Page 6 Figure 6 Solenoid Application Chart (+ Neutral & M-1st mappings) */
export const JR710E_SOLENOID_CHART: Jr710eSolenoidChartRow[] = [
  {
    rangeId: 'Park',
    displayLabel: 'Park',
    inAtsgPage6Table: true,
    cells: {
      line_pressure: LP_MOD,
      tcc: TCC_OFF,
      direct_clutch: HIGH_A(false),
      front_brake: HIGH_A(true),
      input_clutch: HIGH_A(false),
      hlr_clutch: LOW_A(true),
      low_brake: LOW_A(false),
      brake_2346: LOW_A(false),
      anti_interlock: ONOFF(false),
    },
  },
  {
    rangeId: 'Reverse',
    displayLabel: 'Reverse',
    inAtsgPage6Table: true,
    cells: {
      line_pressure: LP_MOD,
      tcc: TCC_OFF,
      direct_clutch: HIGH_A(false),
      front_brake: HIGH_A(true),
      input_clutch: HIGH_A(false),
      hlr_clutch: LOW_A(true),
      low_brake: LOW_A(false),
      brake_2346: LOW_A(false),
      anti_interlock: ONOFF(false),
    },
  },
  {
    rangeId: 'Neutral',
    displayLabel: 'Neutral',
    inAtsgPage6Table: false,
    cells: {
      line_pressure: LP_MOD,
      tcc: TCC_OFF,
      direct_clutch: HIGH_A(false),
      front_brake: HIGH_A(true),
      input_clutch: HIGH_A(false),
      hlr_clutch: LOW_A(true),
      low_brake: LOW_A(false),
      brake_2346: LOW_A(false),
      anti_interlock: ONOFF(false),
    },
  },
  {
    rangeId: 'D-1st',
    displayLabel: 'D-1st',
    inAtsgPage6Table: true,
    cells: {
      line_pressure: LP_MOD,
      tcc: TCC_OFF,
      direct_clutch: HIGH_A(false),
      front_brake: HIGH_A(true),
      input_clutch: HIGH_A(false),
      hlr_clutch: LOW_A(true),
      low_brake: HIGH_A(true),
      brake_2346: LOW_A(false),
      anti_interlock: ONOFF(true),
    },
  },
  {
    rangeId: 'D-2nd',
    displayLabel: 'D-2nd',
    inAtsgPage6Table: true,
    cells: {
      line_pressure: LP_MOD,
      tcc: TCC_SLIP,
      direct_clutch: HIGH_A(false),
      front_brake: LOW_A(false),
      input_clutch: HIGH_A(false),
      hlr_clutch: HIGH_A(false),
      low_brake: HIGH_A(true),
      brake_2346: HIGH_A(true),
      anti_interlock: ONOFF(true),
    },
  },
  {
    rangeId: 'D-3rd',
    displayLabel: 'D-3rd',
    inAtsgPage6Table: true,
    cells: {
      line_pressure: LP_MOD,
      tcc: TCC_SLIP,
      direct_clutch: LOW_A(true),
      front_brake: LOW_A(false),
      input_clutch: HIGH_A(false),
      hlr_clutch: HIGH_A(false),
      low_brake: HIGH_A(true),
      brake_2346: HIGH_A(true),
      anti_interlock: ONOFF(true),
    },
  },
  {
    rangeId: 'D-4th',
    displayLabel: 'D-4th',
    inAtsgPage6Table: true,
    cells: {
      line_pressure: LP_MOD,
      tcc: TCC_SLIP,
      direct_clutch: LOW_A(true),
      front_brake: LOW_A(false),
      input_clutch: HIGH_A(false),
      hlr_clutch: LOW_A(true),
      low_brake: LOW_A(false),
      brake_2346: HIGH_A(true),
      anti_interlock: ONOFF(false),
    },
  },
  {
    rangeId: 'D-5th',
    displayLabel: 'D-5th',
    inAtsgPage6Table: true,
    cells: {
      line_pressure: LP_MOD,
      tcc: TCC_SLIP,
      direct_clutch: LOW_A(true),
      front_brake: LOW_A(false),
      input_clutch: LOW_A(true),
      hlr_clutch: LOW_A(true),
      low_brake: LOW_A(false),
      brake_2346: LOW_A(false),
      anti_interlock: ONOFF(false),
    },
  },
  {
    rangeId: 'D-6th',
    displayLabel: 'D-6th',
    inAtsgPage6Table: true,
    cells: {
      line_pressure: LP_MOD,
      tcc: TCC_LOCK,
      direct_clutch: HIGH_A(false),
      front_brake: LOW_A(false),
      input_clutch: LOW_A(true),
      hlr_clutch: LOW_A(true),
      low_brake: LOW_A(false),
      brake_2346: HIGH_A(true),
      anti_interlock: ONOFF(false),
    },
  },
  {
    rangeId: 'D-7th',
    displayLabel: 'D-7th',
    inAtsgPage6Table: true,
    cells: {
      line_pressure: LP_MOD,
      tcc: TCC_LOCK,
      direct_clutch: HIGH_A(false),
      front_brake: HIGH_A(true),
      input_clutch: LOW_A(true),
      hlr_clutch: LOW_A(true),
      low_brake: LOW_A(false),
      brake_2346: LOW_A(false),
      anti_interlock: ONOFF(false),
    },
  },
  {
    rangeId: 'M-1st',
    displayLabel: '"M"-1st',
    inAtsgPage6Table: false,
    cells: {
      line_pressure: LP_MOD,
      tcc: TCC_OFF,
      direct_clutch: HIGH_A(false),
      front_brake: HIGH_A(true),
      input_clutch: HIGH_A(false),
      hlr_clutch: LOW_A(true),
      low_brake: HIGH_A(true),
      brake_2346: LOW_A(false),
      anti_interlock: ONOFF(true),
    },
  },
];

// ============================================================================
// OFFICIAL ATSG PAGE 5 & 6 COMPONENT APPLICATION CHART (FIGURES 4 & 6)
// ============================================================================

export const JR710E_COMPONENTS: Jr710eComponentMeta[] = [
  { key: 'front_brake_b1', group: 'Front Brake', shortLabel: 'Front Brake', code: 'B1', solenoidKey: 'front_brake' },
  { key: 'input_clutch_c1', group: 'Input Clutch', shortLabel: 'Input Clutch', code: 'C1', solenoidKey: 'input_clutch' },
  { key: 'direct_c2_front', group: 'Direct Clutch (C2)', shortLabel: 'Direct C2', subLabel: 'Front', code: 'C2-F', solenoidKey: 'direct_clutch' },
  { key: 'direct_c2_rear', group: 'Direct Clutch (C2)', shortLabel: 'Direct C2', subLabel: 'Rear', code: 'C2-R', solenoidKey: 'direct_clutch' },
  { key: 'hlr_clutch_c3', group: 'Hi & LR Clutch', shortLabel: 'Hi & LR', code: 'C3', solenoidKey: 'hlr_clutch' },
  { key: 'low_brake_b2_inner', group: 'Low Brake (B2)', shortLabel: 'Low B2', subLabel: 'Inner', code: 'B2-I', solenoidKey: 'low_brake' },
  { key: 'low_brake_b2_outer', group: 'Low Brake (B2)', shortLabel: 'Low B2', subLabel: 'Outer', code: 'B2-O', solenoidKey: 'low_brake' },
  { key: 'brake_2346_b3', group: '2,3,4,6 Brake', shortLabel: '2346 Brake', code: 'B3', solenoidKey: 'brake_2346' },
  { key: 'reverse_brake_b4', group: 'Reverse Brake', shortLabel: 'Rev Brake', code: 'B4' },
  { key: 'roller_f1', group: 'Roller Clutch', shortLabel: 'Roller', code: 'F1' },
  { key: 'sprag_f2', group: 'Sprag Clutch', shortLabel: 'Sprag', code: 'F2' },
];

export type Jr710eComponentState = 'On' | 'On*' | 'Hold' | '';

export interface Jr710eComponentChartRow {
  rangeId: Jr710eRangeId;
  displayLabel: string;
  states: Record<Jr710eComponentKey, Jr710eComponentState>;
}

export const JR710E_COMPONENT_CHART: Jr710eComponentChartRow[] = [
  {
    rangeId: 'Park',
    displayLabel: 'Park',
    states: {
      front_brake_b1: 'On*',
      input_clutch_c1: '',
      direct_c2_front: '',
      direct_c2_rear: '',
      hlr_clutch_c3: 'On*',
      low_brake_b2_inner: '',
      low_brake_b2_outer: '',
      brake_2346_b3: '',
      reverse_brake_b4: '',
      roller_f1: '',
      sprag_f2: '',
    },
  },
  {
    rangeId: 'Reverse',
    displayLabel: 'Reverse',
    states: {
      front_brake_b1: 'On',
      input_clutch_c1: '',
      direct_c2_front: '',
      direct_c2_rear: '',
      hlr_clutch_c3: 'On',
      low_brake_b2_inner: '',
      low_brake_b2_outer: '',
      brake_2346_b3: '',
      reverse_brake_b4: 'On',
      roller_f1: 'Hold',
      sprag_f2: 'Hold',
    },
  },
  {
    rangeId: 'Neutral',
    displayLabel: 'Neutral',
    states: {
      front_brake_b1: 'On*',
      input_clutch_c1: '',
      direct_c2_front: '',
      direct_c2_rear: '',
      hlr_clutch_c3: 'On*',
      low_brake_b2_inner: '',
      low_brake_b2_outer: '',
      brake_2346_b3: '',
      reverse_brake_b4: '',
      roller_f1: '',
      sprag_f2: '',
    },
  },
  {
    rangeId: 'D-1st',
    displayLabel: 'D-1st',
    states: {
      front_brake_b1: 'On',
      input_clutch_c1: '',
      direct_c2_front: '',
      direct_c2_rear: '',
      hlr_clutch_c3: 'On',
      low_brake_b2_inner: 'On',
      low_brake_b2_outer: 'On',
      brake_2346_b3: '',
      reverse_brake_b4: '',
      roller_f1: 'Hold',
      sprag_f2: 'Hold',
    },
  },
  {
    rangeId: 'D-2nd',
    displayLabel: 'D-2nd',
    states: {
      front_brake_b1: '',
      input_clutch_c1: '',
      direct_c2_front: '',
      direct_c2_rear: '',
      hlr_clutch_c3: '',
      low_brake_b2_inner: 'On',
      low_brake_b2_outer: 'On',
      brake_2346_b3: 'On',
      reverse_brake_b4: '',
      roller_f1: '',
      sprag_f2: 'Hold',
    },
  },
  {
    rangeId: 'D-3rd',
    displayLabel: 'D-3rd',
    states: {
      front_brake_b1: '',
      input_clutch_c1: '',
      direct_c2_front: 'On',
      direct_c2_rear: 'On',
      hlr_clutch_c3: '',
      low_brake_b2_inner: 'On',
      low_brake_b2_outer: '',
      brake_2346_b3: 'On',
      reverse_brake_b4: '',
      roller_f1: '',
      sprag_f2: '',
    },
  },
  {
    rangeId: 'D-4th',
    displayLabel: 'D-4th',
    states: {
      front_brake_b1: '',
      input_clutch_c1: '',
      direct_c2_front: 'On',
      direct_c2_rear: 'On',
      hlr_clutch_c3: 'On',
      low_brake_b2_inner: '',
      low_brake_b2_outer: '',
      brake_2346_b3: 'On',
      reverse_brake_b4: '',
      roller_f1: '',
      sprag_f2: '',
    },
  },
  {
    rangeId: 'D-5th',
    displayLabel: 'D-5th',
    states: {
      front_brake_b1: '',
      input_clutch_c1: 'On',
      direct_c2_front: '',
      direct_c2_rear: 'On',
      hlr_clutch_c3: 'On',
      low_brake_b2_inner: '',
      low_brake_b2_outer: '',
      brake_2346_b3: '',
      reverse_brake_b4: '',
      roller_f1: '',
      sprag_f2: '',
    },
  },
  {
    rangeId: 'D-6th',
    displayLabel: 'D-6th',
    states: {
      front_brake_b1: '',
      input_clutch_c1: 'On',
      direct_c2_front: '',
      direct_c2_rear: '',
      hlr_clutch_c3: 'On',
      low_brake_b2_inner: '',
      low_brake_b2_outer: '',
      brake_2346_b3: 'On',
      reverse_brake_b4: '',
      roller_f1: '',
      sprag_f2: '',
    },
  },
  {
    rangeId: 'D-7th',
    displayLabel: 'D-7th',
    states: {
      front_brake_b1: 'On',
      input_clutch_c1: 'On',
      direct_c2_front: '',
      direct_c2_rear: '',
      hlr_clutch_c3: 'On',
      low_brake_b2_inner: '',
      low_brake_b2_outer: '',
      brake_2346_b3: '',
      reverse_brake_b4: '',
      roller_f1: '',
      sprag_f2: '',
    },
  },
  {
    rangeId: 'M-1st',
    displayLabel: '"M"-1st',
    states: {
      front_brake_b1: 'On',
      input_clutch_c1: '',
      direct_c2_front: '',
      direct_c2_rear: '',
      hlr_clutch_c3: 'On',
      low_brake_b2_inner: 'On',
      low_brake_b2_outer: 'On',
      brake_2346_b3: '',
      reverse_brake_b4: '',
      roller_f1: 'Hold',
      sprag_f2: 'Hold',
    },
  },
];

// ============================================================================
// GEAR RATIO TABLES (ALASKAN D23 VERIFIED + ATSG PAGE 5 FIGURE 5)
// ============================================================================

export const JR710E_RATIO_SETS: Record<Jr710eRatioSetId, Jr710eRatioSet> = {
  alaskan_d23: {
    id: 'alaskan_d23',
    label: 'Alaskan / Navara D23 (JR710E)',
    subtitle: 'Verificado en TCM X681C (1ª 4.886)',
    ratios: {
      Reverse: 4.041,
      'D-1st': 4.886,
      'M-1st': 4.886,
      'D-2nd': 3.169,
      'D-3rd': 2.027,
      'D-4th': 1.411,
      'D-5th': 1.0,
      'D-6th': 0.864,
      'D-7th': 0.775,
    },
  },
  atsg_1: {
    id: 'atsg_1',
    label: 'ATSG Pág. 5 — Tabla 1',
    subtitle: '1ª 4.6837 · 5ª 1.0000 · 7ª 0.7588',
    ratios: {
      Reverse: 3.5384,
      'D-1st': 4.6837,
      'M-1st': 4.6837,
      'D-2nd': 3.0602,
      'D-3rd': 2.0161,
      'D-4th': 1.3889,
      'D-5th': 1.0,
      'D-6th': 0.856,
      'D-7th': 0.7588,
    },
  },
  atsg_2: {
    id: 'atsg_2',
    label: 'ATSG Pág. 5 — Tabla 2',
    subtitle: '1ª 5.6813 · 5ª 1.0000 · 7ª 0.7363',
    ratios: {
      Reverse: 3.8028,
      'D-1st': 5.6813,
      'M-1st': 5.6813,
      'D-2nd': 3.5403,
      'D-3rd': 2.2642,
      'D-4th': 1.4717,
      'D-5th': 1.0,
      'D-6th': 0.834,
      'D-7th': 0.7363,
    },
  },
  atsg_3: {
    id: 'atsg_3',
    label: 'ATSG Pág. 5 — Tabla 3',
    subtitle: '1ª 6.3508 · 5ª 1.0000 · 7ª 0.7494',
    ratios: {
      Reverse: 4.5702,
      'D-1st': 6.3508,
      'M-1st': 6.3508,
      'D-2nd': 3.8417,
      'D-3rd': 2.353,
      'D-4th': 1.5294,
      'D-5th': 1.0,
      'D-6th': 0.8393,
      'D-7th': 0.7494,
    },
  },
};

// ============================================================================
// SINGLE-FRAME KWP2000 `21 01` DECODER (`N_H60B_TCM_20160331`)
// ============================================================================

const SLCT_LVR_ENUM: Record<number, string> = {
  0: 'P',
  1: 'R',
  2: 'N',
  3: 'D',
  4: '6',
  5: '5',
  6: '4',
  7: '3',
  8: '2',
  9: '1',
};

const SHIFT_IND_ENUM: Record<number, string> = {
  0: 'OFF',
  1: 'P',
  2: 'R',
  3: 'N',
  4: 'D',
  5: 'DS',
  8: '1',
  9: '2',
  10: '3',
  11: '4',
  12: '5',
  13: '6',
  16: 'M1',
  17: 'M2',
  18: 'M3',
  19: 'M4',
  20: 'M5',
  21: 'M6',
  22: 'M7',
};

const SHIFT_MODE_ENUM: Record<number, string> = {
  0: 'NORMAL',
  1: '5AT',
  2: 'Option1',
  3: 'FAIL-SAFE',
  4: 'MANUAL',
  5: 'OutPower',
  6: 'Option2',
  7: 'TOW',
  8: 'MANU_FAIL',
  9: 'ECO',
};

function hexToByteArray(rawHex: string): Uint8Array {
  const clean = rawHex.replace(/\s+/g, '').toUpperCase();
  const len = Math.floor(clean.length / 2);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

/** 1-indexed unsigned byte reader (matching DDT2000 FirstByte) */
function u8(bytes: Uint8Array, firstByte: number): number {
  const idx = firstByte - 1;
  return idx >= 0 && idx < bytes.length ? bytes[idx] : 0;
}

/** 1-indexed big-endian uint16 reader */
function u16(bytes: Uint8Array, firstByte: number): number {
  const idx = firstByte - 1;
  if (idx < 0 || idx + 1 >= bytes.length) return 0;
  return (bytes[idx] << 8) | bytes[idx + 1];
}

/** 1-indexed big-endian int16 reader */
function s16(bytes: Uint8Array, firstByte: number): number {
  const v = u16(bytes, firstByte);
  return v >= 0x8000 ? v - 0x10000 : v;
}

/**
 * Extracts a 1-bit flag using DDT2000 MSB-first BitOffset convention
 * (verified against `decodeDdtParameterValue`: rightShift = 8 - bitOffset - 1).
 */
function ddtBit(bytes: Uint8Array, firstByte: number, ddtBitOffset: number): boolean {
  const b = u8(bytes, firstByte);
  const shift = 7 - ddtBitOffset;
  return ((b >> shift) & 1) === 1;
}

function decodeDtcWord(word: number): string | null {
  if (word === 0 || word === 0xffff) return null;
  const prefixes = ['P', 'C', 'B', 'U'];
  const prefix = prefixes[(word >> 14) & 0x03];
  const d1 = (word >> 12) & 0x03;
  const d2 = (word >> 8) & 0x0f;
  const d3 = (word >> 4) & 0x0f;
  const d4 = word & 0x0f;
  return `${prefix}${d1}${d2.toString(16).toUpperCase()}${d3.toString(16).toUpperCase()}${d4.toString(16).toUpperCase()}`;
}

export function resolveJr710eRangeId(
  selectorLever: string,
  gearNumber: number,
  manualMode: boolean
): Jr710eRangeId {
  const sel = selectorLever.toUpperCase();
  if (sel === 'P') return 'Park';
  if (sel === 'R') return 'Reverse';
  if (sel === 'N') return 'Neutral';

  const g = Math.max(1, Math.min(7, Math.round(gearNumber || 1)));
  if (g === 1 && (manualMode || sel === '1')) {
    return 'M-1st';
  }
  const map: Record<number, Jr710eRangeId> = {
    1: 'D-1st',
    2: 'D-2nd',
    3: 'D-3rd',
    4: 'D-4th',
    5: 'D-5th',
    6: 'D-6th',
    7: 'D-7th',
  };
  return map[g] ?? 'D-1st';
}

/**
 * Decodes a positive KWP2000 `61 01 ...` payload from a JR710E / RE7R01A TCM (`N_H60B_TCM`).
 * Returns `null` if the payload is not a valid `61 01` block or is truncated.
 */
export function decodeJr710eFrame2101(rawHex: string, timestampMs = Date.now()): Jr710eLiveTelemetry | null {
  const clean = rawHex.replace(/\s+/g, '').toUpperCase();
  if (!clean.startsWith('6101') || clean.length < 198) {
    return null;
  }
  const bytes = hexToByteArray(clean);

  const selectorRaw = u8(bytes, 97);
  const selectorLever = SLCT_LVR_ENUM[selectorRaw] ?? `0x${selectorRaw.toString(16).toUpperCase()}`;
  const shiftIndRaw = u8(bytes, 95);
  const shiftIndicator = SHIFT_IND_ENUM[shiftIndRaw] ?? selectorLever;
  const gearNumber = u8(bytes, 98);
  const nextGearNumber = u8(bytes, 99);
  const shiftModeRaw = u8(bytes, 100);
  const shiftMode = SHIFT_MODE_ENUM[shiftModeRaw] ?? `0x${shiftModeRaw.toString(16).toUpperCase()}`;

  const manualMode = ddtBit(bytes, 91, 7) || ddtBit(bytes, 96, 4);
  const brakePressed = ddtBit(bytes, 92, 4);
  const coastMode = ddtBit(bytes, 94, 7);
  const antiInterlockCmdOn = ddtBit(bytes, 96, 7);
  const antiInterlockMonOn = ddtBit(bytes, 96, 5);
  const atfWarnActive = ddtBit(bytes, 96, 3);
  const failSafeActive = ddtBit(bytes, 96, 2) || shiftModeRaw === 3 || shiftModeRaw === 8;

  const activeRangeId = resolveJr710eRangeId(selectorLever, gearNumber, manualMode);

  const solMonAmps = {
    line_pressure: u16(bytes, 44) / 1000,
    tcc: u16(bytes, 46) / 1000,
    low_brake: u16(bytes, 48) / 1000,
    front_brake: u16(bytes, 50) / 1000,
    hlr_clutch: u16(bytes, 52) / 1000,
    input_clutch: u16(bytes, 54) / 1000,
    direct_clutch: u16(bytes, 56) / 1000,
    brake_2346: u16(bytes, 58) / 1000,
  };

  const solCmdAmps = {
    line_pressure: u16(bytes, 28) / 1000,
    tcc: u16(bytes, 30) / 1000,
    low_brake: u16(bytes, 32) / 1000,
    front_brake: u16(bytes, 34) / 1000,
    hlr_clutch: u16(bytes, 36) / 1000,
    input_clutch: u16(bytes, 38) / 1000,
    direct_clutch: u16(bytes, 40) / 1000,
    brake_2346: u16(bytes, 42) / 1000,
  };

  const targetPressKpa = {
    line_pressure: u16(bytes, 72) / 10,
    tcc: u16(bytes, 74) / 10,
    low_brake: u16(bytes, 76) / 10,
    front_brake: u16(bytes, 78) / 10,
    hlr_clutch: u16(bytes, 80) / 10,
    input_clutch: u16(bytes, 82) / 10,
    direct_clutch: u16(bytes, 84) / 10,
    brake_2346: u16(bytes, 86) / 10,
  };

  const mechanicalFlags: Jr710eMechanicalPartFlags = {
    hlrClutchFail: ddtBit(bytes, 94, 3),
    icFrbFail: ddtBit(bytes, 94, 2),
    hcIcFrbFail: ddtBit(bytes, 94, 1),
    lowBrakeFail: ddtBit(bytes, 94, 0),
    b2346DcFail: bytes.length >= 105 ? ddtBit(bytes, 105, 3) : false,
    b2346Fail: bytes.length >= 105 ? ddtBit(bytes, 105, 2) : false,
    frontBrakeFail: bytes.length >= 105 ? ddtBit(bytes, 105, 1) : false,
    directClutchFail: bytes.length >= 105 ? ddtBit(bytes, 105, 0) : false,
  };

  return {
    timestampMs,
    rawHex: clean,
    vehicleSpeedMtrKmh: u8(bytes, 89),
    vehicleSpeedAtKmh: u8(bytes, 6),
    estimatedSpeedKmh: u8(bytes, 7),
    outputShaftRpm: u16(bytes, 8),
    inputSpeed1Rpm: u16(bytes, 10),
    frontSunGearRpm: u16(bytes, 12),
    inputSpeed2Rpm: u16(bytes, 14),
    engineRpm: u16(bytes, 16),
    tcSlipRpm: s16(bytes, 18),
    accelPedalPct: Math.round((u8(bytes, 20) / 255) * 100),
    throttlePct: Math.round((u8(bytes, 21) / 255) * 100),
    atfTemp1C: u8(bytes, 22) - 55,
    atfTemp2C: u8(bytes, 23) - 55,
    batteryVolt: u16(bytes, 26) / 1000,
    gearRatio: u16(bytes, 60) / 1000,
    selectorLever,
    shiftIndicator,
    gearNumber,
    nextGearNumber,
    shiftMode,
    manualMode,
    brakePressed,
    coastMode,
    failSafeActive,
    atfWarnActive,
    activeDtcCode: decodeDtcWord(u16(bytes, 3)),
    activeRangeId,
    solMonAmps,
    solCmdAmps,
    targetPressKpa,
    antiInterlockMonOn,
    antiInterlockCmdOn,
    mechanicalFlags,
  };
}

// ============================================================================
// REAL-TIME DIAGNOSTIC EVALUATOR (LIVE CAN vs ATSG PAGES 5 & 6)
// ============================================================================

export function evaluateJr710eTelemetry(
  telemetry: Jr710eLiveTelemetry,
  ratioSetId: Jr710eRatioSetId = 'alaskan_d23'
): Jr710eEvaluationReport {
  const row =
    JR710E_SOLENOID_CHART.find((r) => r.rangeId === telemetry.activeRangeId) ??
    JR710E_SOLENOID_CHART[0];

  const solenoids = {} as Record<Jr710eSolenoidKey, Jr710eSolenoidEvaluation>;
  let okCount = 0;
  let modulatingCount = 0;
  let outOfSpecCount = 0;

  for (const meta of JR710E_SOLENOIDS) {
    const spec = row.cells[meta.key];

    if (meta.key === 'anti_interlock') {
      const expectedOn = Boolean(spec.expectedOn);
      const liveOn = telemetry.antiInterlockMonOn;
      let status: Jr710eSolenoidEvalStatus = liveOn === expectedOn ? 'ok' : 'out_of_spec';
      let reason: string | undefined;

      // On Renault Alaskan / Nissan D23 (X681C), Anti-Interlock may be energized in P/N as Reverse Inhibit
      if (
        status === 'out_of_spec' &&
        (telemetry.activeRangeId === 'Park' || telemetry.activeRangeId === 'Neutral') &&
        liveOn
      ) {
        status = 'modulating';
        reason = 'Activo en P/N (calibración Reverse Inhibit D23)';
      } else if (status === 'out_of_spec') {
        reason = `Esperado ${expectedOn ? 'ON' : 'Off'}, leído ${liveOn ? 'ON' : 'Off'}`;
      }

      if (status === 'ok') okCount++;
      else if (status === 'modulating') modulatingCount++;
      else outOfSpecCount++;

      solenoids[meta.key] = {
        key: meta.key,
        liveDisplay: liveOn ? 'ON' : 'Off',
        liveAmps: null,
        liveOn,
        cmdAmps: null,
        cmdOn: telemetry.antiInterlockCmdOn,
        targetPressKpa: null,
        expectedLabel: spec.label,
        status,
        reason,
      };
      continue;
    }

    const liveAmps = telemetry.solMonAmps[meta.key];
    const cmdAmps = telemetry.solCmdAmps[meta.key];
    const targetPressKpa = telemetry.targetPressKpa[meta.key];
    const minA = spec.minA ?? 0;
    const maxA = spec.maxA ?? 1;
    const tolMinA = spec.tolMinA ?? minA;
    const tolMaxA = spec.tolMaxA ?? maxA;

    let status: Jr710eSolenoidEvalStatus;
    let reason: string | undefined;

    if (meta.key === 'line_pressure') {
      if (liveAmps >= minA && liveAmps <= maxA) {
        status = 'ok';
      } else if (liveAmps >= tolMinA && liveAmps <= tolMaxA) {
        status = 'modulating';
        reason = liveAmps < minA ? 'Alta presión de línea (carga/arranque)' : 'Baja presión de línea (ralentí)';
      } else {
        status = 'out_of_spec';
        reason = `Fuera de rango (${liveAmps.toFixed(2)} A vs ${spec.label})`;
      }
    } else if (meta.key === 'tcc') {
      if (spec.footnote === '**' || spec.footnote === '***') {
        if (liveAmps >= minA && liveAmps <= maxA) {
          status = 'ok';
          reason = spec.footnote === '***' ? 'Lock-Up aplicado' : 'Slip Lock-Up activo';
        } else if (liveAmps >= tolMinA && liveAmps <= tolMaxA) {
          status = 'modulating';
          reason = liveAmps < 0.08 ? 'TCC liberado (normal según carga/temp)' : 'TCC modulando';
        } else {
          status = 'out_of_spec';
          reason = `Corriente TCC fuera de rango (${liveAmps.toFixed(2)} A)`;
        }
      } else {
        status = liveAmps >= tolMinA && liveAmps <= tolMaxA ? 'ok' : 'out_of_spec';
        if (status === 'out_of_spec') {
          reason = `Esperado ${spec.label}, leído ${liveAmps.toFixed(2)} A`;
        }
      }
    } else {
      const inTol = liveAmps >= tolMinA && liveAmps <= tolMaxA;
      status = inTol ? 'ok' : 'out_of_spec';
      if (!inTol) {
        const diffCmd = Math.abs(liveAmps - cmdAmps);
        reason =
          diffCmd > 0.25
            ? `Desvío eléctrico: TCM ordena ${cmdAmps.toFixed(2)} A pero monitor lee ${liveAmps.toFixed(2)} A (${meta.dtcCode})`
            : `Esperado ${spec.label} en ${row.displayLabel}, leído ${liveAmps.toFixed(2)} A`;
      }
    }

    if (status === 'ok') okCount++;
    else if (status === 'modulating') modulatingCount++;
    else outOfSpecCount++;

    solenoids[meta.key] = {
      key: meta.key,
      liveDisplay: `${liveAmps.toFixed(2)} A`,
      liveAmps,
      liveOn: null,
      cmdAmps,
      cmdOn: null,
      targetPressKpa,
      expectedLabel: spec.label,
      status,
      reason,
    };
  }

  // Gear ratio verification (only meaningful while moving in forward/reverse gears with valid OSS)
  const ratioSet = JR710E_RATIO_SETS[ratioSetId] ?? JR710E_RATIO_SETS.alaskan_d23;
  const expectedRatio = ratioSet.ratios[telemetry.activeRangeId] ?? null;
  let ratioErrorPct: number | null = null;
  let ratioInSpec: boolean | null = null;

  const isDriving =
    telemetry.activeRangeId !== 'Park' &&
    telemetry.activeRangeId !== 'Neutral' &&
    telemetry.outputShaftRpm >= 150 &&
    telemetry.gearRatio > 0.2;

  if (expectedRatio !== null && isDriving) {
    ratioErrorPct = ((telemetry.gearRatio - expectedRatio) / expectedRatio) * 100;
    ratioInSpec = Math.abs(ratioErrorPct) <= 8;
  }

  // Smart workshop alerts
  const alerts: Jr710eRoadTestAlert[] = [];
  const speedDeltaKmh = Math.abs(telemetry.vehicleSpeedMtrKmh - telemetry.vehicleSpeedAtKmh);

  if (telemetry.failSafeActive) {
    alerts.push({
      id: 'failsafe',
      severity: 'danger',
      title: 'Modo Emergencia (Fail-Safe) ACTIVO',
      detail: `El TCM indica modo ${telemetry.shiftMode} — puede bloquear marcha fija y alterar la corriente de solenoides respecto a la tabla normal.`,
    });
  }

  if (
    (telemetry.vehicleSpeedMtrKmh >= 10 && telemetry.vehicleSpeedAtKmh <= 2) ||
    (telemetry.vehicleSpeedMtrKmh >= 15 && speedDeltaKmh >= 8)
  ) {
    alerts.push({
      id: 'oss_p0720',
      severity: 'danger',
      title: `Discrepancia Velocidad MTR vs Sensor OSS A/T (${telemetry.vehicleSpeedMtrKmh} vs ${telemetry.vehicleSpeedAtKmh} km/h)`,
      detail:
        'Según ATSG Pág. 12, cuando falla el sensor de salida OSS (P0720 / P1721), el TCM usa la señal MTR del tablero/ABS como respaldo. Revise sensor Hall OSS, conector verde interno o rueda fónica de parking.',
    });
  }

  if (telemetry.atfTemp1C >= 115 || telemetry.atfTemp2C >= 115 || telemetry.atfWarnActive) {
    alerts.push({
      id: 'atf_hot',
      severity: 'danger',
      title: `Temperatura ATF elevada (${telemetry.atfTemp1C}°C / ${telemetry.atfTemp2C}°C)`,
      detail: 'Detenga la prueba en ruta para enfriar la transmisión y revisar enfriador / nivel de ATF.',
    });
  } else if (telemetry.atfTemp1C < 30 && telemetry.activeRangeId.startsWith('D-')) {
    alerts.push({
      id: 'atf_cold',
      severity: 'info',
      title: `ATF frío (${telemetry.atfTemp1C}°C)`,
      detail: 'Con fluido frío el TCM inhibe el bloqueo TCC (ATSG Pág. 8); es normal ver TCC en 0 A hasta superar ~40°C.',
    });
  }

  if (ratioInSpec === false && expectedRatio !== null && ratioErrorPct !== null) {
    alerts.push({
      id: 'ratio_slip',
      severity: 'warning',
      title: `Deslizamiento / Relación fuera de especificación en ${row.displayLabel}`,
      detail: `Relación leída ${telemetry.gearRatio.toFixed(3)} vs esperada ${expectedRatio.toFixed(3)} (${ratioErrorPct > 0 ? '+' : ''}${ratioErrorPct.toFixed(1)}%). Revise los embragues aplicados en la tabla inferior.`,
    });
  }

  const mechFailLabels: string[] = [];
  if (telemetry.mechanicalFlags.hlrClutchFail) mechFailLabels.push('Hi/LR Clutch (C3)');
  if (telemetry.mechanicalFlags.lowBrakeFail) mechFailLabels.push('Low Brake (B2)');
  if (telemetry.mechanicalFlags.frontBrakeFail) mechFailLabels.push('Front Brake (B1)');
  if (telemetry.mechanicalFlags.directClutchFail) mechFailLabels.push('Direct Clutch (C2)');
  if (telemetry.mechanicalFlags.b2346Fail) mechFailLabels.push('2346 Brake (B3)');
  if (telemetry.mechanicalFlags.icFrbFail) mechFailLabels.push('IC / FRB');
  if (telemetry.mechanicalFlags.b2346DcFail) mechFailLabels.push('2346B / DC');
  if (mechFailLabels.length > 0) {
    alerts.push({
      id: 'mech_flags',
      severity: 'danger',
      title: `Bandera interna TCM de falla mecánica: ${mechFailLabels.join(', ')}`,
      detail: 'El TCM reporta falla confirmada en los bytes de diagnóstico interno (B094 / B105 de la trama 21 01).',
    });
  }

  if (outOfSpecCount > 0) {
    const badNames = JR710E_SOLENOIDS.filter((s) => solenoids[s.key].status === 'out_of_spec')
      .map((s) => `${s.shortLabel} (${solenoids[s.key].liveDisplay})`)
      .join(', ');
    alerts.push({
      id: 'solenoid_mismatch',
      severity: 'warning',
      title: `${outOfSpecCount} solenoide(s) fuera de tabla ATSG en ${row.displayLabel}`,
      detail: badNames,
    });
  }

  return {
    activeRangeId: telemetry.activeRangeId,
    solenoids,
    okCount,
    modulatingCount,
    outOfSpecCount,
    expectedRatio,
    ratioErrorPct,
    ratioInSpec,
    speedDeltaKmh,
    alerts,
  };
}

// ============================================================================
// SYNTHETIC `61 01` BUILDER (FOR BENCH SIMULATOR & UNIT TESTS)
// ============================================================================

export interface Jr710eSyntheticFrameOptions {
  rangeId: Jr710eRangeId;
  vehicleSpeedMtrKmh: number;
  vehicleSpeedAtKmh?: number;
  engineRpm: number;
  atfTemp1C?: number;
  atfTemp2C?: number;
  batteryVolt?: number;
  tccAmps?: number;
  linePressureAmps?: number;
  brakePressed?: boolean;
  failSafeActive?: boolean;
  activeDtcWord?: number;
  /** Optional overrides in Amps for fault injection / testing */
  solMonOverrides?: Partial<Record<Exclude<Jr710eSolenoidKey, 'anti_interlock'>, number>>;
  antiInterlockOverride?: boolean;
  ratioSetId?: Jr710eRatioSetId;
}

export function buildSyntheticJr710eFrame2101(opts: Jr710eSyntheticFrameOptions): string {
  const bytes = new Uint8Array(108);
  bytes[0] = 0x61;
  bytes[1] = 0x01;

  const setU8 = (firstByte: number, val: number) => {
    bytes[firstByte - 1] = Math.max(0, Math.min(255, Math.round(val)));
  };
  const setU16 = (firstByte: number, val: number) => {
    const v = Math.max(0, Math.min(65535, Math.round(val)));
    bytes[firstByte - 1] = (v >> 8) & 0xff;
    bytes[firstByte] = v & 0xff;
  };
  const setS16 = (firstByte: number, val: number) => {
    const v = Math.max(-32768, Math.min(32767, Math.round(val))) & 0xffff;
    bytes[firstByte - 1] = (v >> 8) & 0xff;
    bytes[firstByte] = v & 0xff;
  };
  const setDdtBit = (firstByte: number, ddtBitOffset: number, on: boolean) => {
    const shift = 7 - ddtBitOffset;
    if (on) bytes[firstByte - 1] |= 1 << shift;
    else bytes[firstByte - 1] &= ~(1 << shift);
  };

  const row =
    JR710E_SOLENOID_CHART.find((r) => r.rangeId === opts.rangeId) ?? JR710E_SOLENOID_CHART[0];
  const ratioSet = JR710E_RATIO_SETS[opts.ratioSetId ?? 'alaskan_d23'];
  const ratio = ratioSet.ratios[opts.rangeId] ?? 4.886;

  const speedMtr = opts.vehicleSpeedMtrKmh;
  const speedAt = opts.vehicleSpeedAtKmh ?? speedMtr;
  const ossRpm = Math.round(speedAt * 34); // ~34 rpm per km/h on 3.357 final drive + 255/65R17
  const iss1Rpm =
    opts.rangeId === 'Park' || opts.rangeId === 'Neutral'
      ? Math.max(0, opts.engineRpm - 30)
      : Math.max(0, Math.round(ossRpm * ratio));
  const tccA =
    opts.tccAmps ??
    (opts.rangeId === 'D-6th' || opts.rangeId === 'D-7th'
      ? 0.78
      : opts.rangeId === 'D-4th' || opts.rangeId === 'D-5th'
      ? 0.42
      : 0.0);
  const slipRpm = tccA > 0.65 ? 12 : Math.round(opts.engineRpm - iss1Rpm);

  setU16(3, opts.activeDtcWord ?? 0);
  setU8(6, speedAt);
  setU8(7, speedMtr);
  setU16(8, ossRpm);
  setU16(10, iss1Rpm);
  setU16(12, Math.round(iss1Rpm * 0.75));
  setU16(14, Math.round(iss1Rpm * 0.48));
  setU16(16, opts.engineRpm);
  setS16(18, slipRpm);
  setU8(20, speedMtr > 0 ? Math.min(220, 35 + speedMtr * 1.4) : 0);
  setU8(21, speedMtr > 0 ? Math.min(200, 30 + speedMtr * 1.2) : 12);
  setU8(22, (opts.atfTemp1C ?? 64) + 55);
  setU8(23, (opts.atfTemp2C ?? 66) + 55);
  setU16(26, (opts.batteryVolt ?? 13.9) * 1000);

  const pickAmps = (key: Exclude<Jr710eSolenoidKey, 'anti_interlock'>): number => {
    if (opts.solMonOverrides && opts.solMonOverrides[key] !== undefined) {
      return opts.solMonOverrides[key]!;
    }
    if (key === 'line_pressure') return opts.linePressureAmps ?? 0.42;
    if (key === 'tcc') return tccA;
    const spec = row.cells[key];
    return ((spec.minA ?? 0) + (spec.maxA ?? 0)) / 2;
  };

  const lpA = pickAmps('line_pressure');
  const lbA = pickAmps('low_brake');
  const frbA = pickAmps('front_brake');
  const hlrA = pickAmps('hlr_clutch');
  const icA = pickAmps('input_clutch');
  const dcA = pickAmps('direct_clutch');
  const b2346A = pickAmps('brake_2346');

  // Commanded (28..42) and Monitored (44..58)
  setU16(28, lpA * 1000);
  setU16(30, tccA * 1000);
  setU16(32, lbA * 1000);
  setU16(34, frbA * 1000);
  setU16(36, hlrA * 1000);
  setU16(38, icA * 1000);
  setU16(40, dcA * 1000);
  setU16(42, b2346A * 1000);

  setU16(44, lpA * 1000);
  setU16(46, tccA * 1000);
  setU16(48, lbA * 1000);
  setU16(50, frbA * 1000);
  setU16(52, hlrA * 1000);
  setU16(54, icA * 1000);
  setU16(56, dcA * 1000);
  setU16(58, b2346A * 1000);

  // Gear ratio & target pressures
  setU16(60, ratio * 1000);
  setU16(72, Math.round((1.0 - lpA) * 1200) * 10);
  setU16(74, Math.round(tccA * 500) * 10);

  setU8(89, speedMtr);

  const isManual = opts.rangeId === 'M-1st';
  setDdtBit(91, 7, isManual);
  setDdtBit(92, 4, Boolean(opts.brakePressed));

  const antiOn =
    opts.antiInterlockOverride !== undefined
      ? opts.antiInterlockOverride
      : Boolean(row.cells.anti_interlock.expectedOn);
  setDdtBit(96, 7, antiOn);
  setDdtBit(96, 5, antiOn);
  setDdtBit(96, 4, isManual);
  setDdtBit(96, 2, Boolean(opts.failSafeActive));

  // Selector lever, shift indicator, gear, next gear
  const selMap: Record<Jr710eRangeId, { sel: number; ind: number; gear: number; next: number }> = {
    Park: { sel: 0, ind: 1, gear: 1, next: 1 },
    Reverse: { sel: 1, ind: 2, gear: 1, next: 1 },
    Neutral: { sel: 2, ind: 3, gear: 1, next: 1 },
    'D-1st': { sel: 3, ind: 4, gear: 1, next: 2 },
    'D-2nd': { sel: 3, ind: 4, gear: 2, next: 3 },
    'D-3rd': { sel: 3, ind: 4, gear: 3, next: 4 },
    'D-4th': { sel: 3, ind: 4, gear: 4, next: 5 },
    'D-5th': { sel: 3, ind: 4, gear: 5, next: 6 },
    'D-6th': { sel: 3, ind: 4, gear: 6, next: 7 },
    'D-7th': { sel: 3, ind: 4, gear: 7, next: 7 },
    'M-1st': { sel: 3, ind: 16, gear: 1, next: 1 },
  };
  const s = selMap[opts.rangeId];
  setU8(95, s.ind);
  setU8(97, s.sel);
  setU8(98, s.gear);
  setU8(99, s.next);
  setU8(100, opts.failSafeActive ? 3 : isManual ? 4 : 0);

  return Array.from(bytes)
    .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
    .join('');
}
