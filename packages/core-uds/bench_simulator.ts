/**
 * Bench Simulator implementing IOBDTransport for cable-free testing & development.
 *
 * Emulates a vLinker FS (STN2120) connected to a live Renault/Dacia CAN 500kbps bench
 * with 6 stateful ECUs:
 * - 7E0 / 7E8: Injection ECM (SID310 / EMS3125 - K9K dCi / H4M)
 * - 745 / 765: UCH / BCM (T4_VS_BCM)
 * - 742 / 762: EPS / DAE (TRW / JTEKT Electric Power Steering)
 * - 752 / 772: Airbag / SRS (Continental RC5)
 * - 743 / 763: Cluster / TdB (X52 / XJD Instrument Panel)
 * - 740 / 760: ABS / ESC (Bosch 9.1)
 */

import type {
  IOBDTransport,
  OBDDeviceDescriptor,
  RawFrameEvent,
  TransportConnectOptions,
  TransportEventListener,
} from './transport.interface';
import { buildSyntheticJr710eFrame2101, type Jr710eRangeId } from './jr710e_road_test';

export type BenchVehicleProfile =
  | 'duster2_sid310'
  | 'master3_m9t'
  | 'master2_edc16'
  | 'alaskan_d23';

export interface BenchSimulatorOptions {
  /** Simulated vehicle profile (default: duster2_sid310; or master2_edc16 for Master II X70 ECM testing) */
  profile?: BenchVehicleProfile;
  /** Initial vehicle VIN (defaults per profile: Duster II VF1HJD... or Master II VF1FDC...) */
  vin?: string;
  /** Simulated battery voltage in Volts (default: 12.6V) */
  batteryVoltage?: number;
  /** Simulated response latency in ms (default: 25ms) */
  latencyMs?: number;
}

interface SimEcuState {
  name: string;
  txId: string;
  rxId: string;
  session: number;
  unlockedLevel: number;
  lastSeedHex: string | null;
  dids: Record<string, string>;
  dtcs: string[]; // Each entry is 8 hex chars: [DTC_HI][DTC_MID][FTB][STATUS]
  dpfRegenActive: boolean;
  dpfRegenProgress: number;
  activeActuatorLid?: string | null;
  activeActuatorPolls?: number;
}

function asciiToHex(str: string): string {
  let out = '';
  for (let i = 0; i < str.length; i++) {
    out += str.charCodeAt(i).toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

/** Deterministic bench security algorithm shared with RenaultDaciaSecurityProvider (bench mode) */
export function computeBenchSecurityKey(seedHex: string, ecuTxId: string, level: number): string {
  const cleanSeed = seedHex.replace(/\s+/g, '').toUpperCase();
  const seedVal = parseInt(cleanSeed.slice(0, 8), 16) >>> 0;
  const ecuSalt = parseInt(ecuTxId, 16) & 0xfff;
  const mask = (0xa5c30000 | (ecuSalt << 4) | (level & 0x0f)) >>> 0;
  const rotated = ((seedVal << 7) | (seedVal >>> 25)) >>> 0;
  const key = (rotated ^ mask ^ 0x52454e41) >>> 0; // "RENA"
  return key.toString(16).toUpperCase().padStart(8, '0');
}

export class BenchSimulatorTransport implements IOBDTransport {
  readonly name = 'Simulador de Banco Renault/Dacia (vLinker FS STN2120)';
  readonly kind = 'simulator' as const;

  private connected = false;
  private profile: BenchVehicleProfile;
  private batteryVoltage: number;
  private latencyMs: number;
  private protocol: 'can500' | 'kwp2000' = 'can500';
  private currentTxId = '7E0';
  private currentRxId = '7E8';
  private headersOn = true;
  private stcsegrOn = false;
  private vin: string;
  private ecus = new Map<string, SimEcuState>();
  private listeners = new Set<TransportEventListener>();

  constructor(options?: BenchSimulatorOptions) {
    this.profile = options?.profile ?? 'duster2_sid310';
    const defaultVin =
      this.profile === 'alaskan_d23'
        ? '8AND23000K1234567'
        : this.profile === 'master3_m9t'
        ? '93YMAF4XEJJ123456'
        : this.profile === 'master2_edc16'
        ? 'VF1FDC1H638904321'
        : 'VF1HJD20161234567';
    this.vin = (options?.vin ?? defaultVin).toUpperCase();
    this.batteryVoltage = options?.batteryVoltage ?? 12.6;
    this.latencyMs = options?.latencyMs ?? 25;
    this.resetVehicleState();
  }

  getProfile(): BenchVehicleProfile {
    return this.profile;
  }

  setProfile(profile: BenchVehicleProfile): void {
    this.profile = profile;
    this.vin =
      profile === 'alaskan_d23'
        ? '8AND23000K1234567'
        : profile === 'master3_m9t'
        ? '93YMAF4XEJJ123456'
        : profile === 'master2_edc16'
        ? 'VF1FDC1H638904321'
        : 'VF1HJD20161234567';
    this.resetVehicleState();
  }

  setBatteryVoltage(volts: number): void {
    this.batteryVoltage = Number(volts.toFixed(2));
  }

  getBatteryVoltage(): number {
    return this.batteryVoltage;
  }

  setVin(newVin: string): void {
    this.vin = newVin.trim().toUpperCase();
    const vinHex = asciiToHex(this.vin);
    for (const ecu of this.ecus.values()) {
      ecu.dids['F190'] = vinHex;
    }
  }

  resetVehicleState(): void {
    const vinHex = asciiToHex(this.vin);
    this.ecus.clear();

    // 1. ECM / Injection (Duster II SID310, Master III X62 M9T EDC17C42, OR Master II X70 EDC16C36)
    const isMaster2 = this.profile === 'master2_edc16';
    const isMaster3 = this.profile === 'master3_m9t';
    this.ecus.set('7E0', {
      name: isMaster3
        ? 'Injection_Master3_M9T'
        : isMaster2
        ? 'Injection_EDC16C36_Master2'
        : 'Injection_SID310_EMS3125',
      txId: '7E0',
      rxId: '7E8',
      session: 0x01,
      unlockedLevel: 0,
      lastSeedHex: null,
      dids: isMaster3
        ? {
            F190: vinHex,
            F187: asciiToHex('237104821R'), // Renault Master III M9T Part Number
            F195: asciiToHex('SW_EDC17C42_M9T'),
            F18A: asciiToHex('BOSCH EDC17C42'),
            // Official Renault DDT2000 Bosch EDC17C42 IMA DIDs (7 ASCII chars each)
            FDC5: asciiToHex('7H8K9M2'), // Cylinder 1
            FD0E: asciiToHex('6G7J8L3'), // Cylinder 2
            FD0F: asciiToHex('8P1PCIB'), // Cylinder 3 (real Bosch code containing 'I')
            FD10: asciiToHex('4E5G6J5'), // Cylinder 4
            // Combined FDC4 is stored in Bosch firing order 1-3-4-2 (Cyl1, Cyl3, Cyl4, Cyl2)
            FDC4: asciiToHex('7H8K9M28P1PCIB4E5G6J56G7J8L3'),
            // Real EDC17C42 DID 2101 = OWE oil drain type (NOT injectors!)
            '2101': '01',
            // Official EDC17C42 DPF DIDs:
            '222F': '01', // Cruise control / speed limiter (RV/LV) enabled
            '242C': '0960', // Soot mass: 2400 * 0.01 = 24.0 g
            F405: '7D', // Coolant temp OBD: 125 - 40 = 85°C
            '2001': '0DFC', // Coolant temp native: 3580 * 0.1 - 273 = 85.0°C
            '2542': '802C', // Diff pressure: 32812 - 32768 = 44 hPa
            '2442': '1B76', // Upstream temp: (7030 - 2730) * 0.1 = 430°C
          }
        : isMaster2
        ? {
            F190: vinHex,
            F187: asciiToHex('8200635663'), // Renault / Bosch EDC16C36 Part Number
            F195: asciiToHex('SW_1037388163 '),
            F18A: asciiToHex('BOSCH EDC16C36'),
            // EDC16C36 stores IMA codes in KWP 21 AD (7 ASCII chars x 4)
            _KWP_21AD: asciiToHex('8A7H2K97B6G3M89C5F4N76D8E5P2'),
            '2E0A': '00', // IMA write status OK
            // Master II X70 ECM bench parameters
            '2110': '01', // Immo state: 01 = CODED (locked on bench without UCH)
            '2111': '0140', // Rail pressure: 320 bar (idle/crank)
            '2112': '03F2', // Boost/MAP: 1010 mbar (atmospheric on bench)
            '2113': '05', // EGR opening: 5%
            '2114': '007E', // ECM battery voltage: 12.6 V (0x7E = 126 * 0.1)
            '2115': '0041', // Coolant temp: 25°C (25 + 40 = 65 = 0x41 on bench)
            '2116': '003E', // Fuel temp: 22°C (22 + 40 = 62 = 0x3E)
            // Also keep official DPF DIDs populated for Euro 4 Master II FAP variants
            '242C': '0A28', // 2600 * 0.01 = 26.0 g soot
            F405: '7A', // 122 - 40 = 82°C
            '2542': '8038', // 56 hPa
            '2442': '1E32', // (7730 - 2730) * 0.1 = 500°C
          }
        : {
            F190: vinHex,
            F187: asciiToHex('237108941R'), // Renault Part Number
            F195: asciiToHex('SW_SID310_941R'),
            F18A: asciiToHex('CONTINENTAL'),
            // Continental SID3xx stores 6-char C2I codes in KWP 21 AD (6 ASCII chars x 4)
            // Note: on SID310, DID FDC4 is 1-bit fuel heater command (must NEVER be read as IMA!)
            FDC4: '00',
            _KWP_21AD: asciiToHex('A1B2C3D4E5F67G8H9JK2M3N4'),
            // Live DPF telemetry DIDs (official Renault EDC17/SID scaling)
            '242C': '0B18', // 2840 * 0.01 = 28.4 g soot
            F405: '7C', // 124 - 40 = 84°C coolant
            '2542': '8042', // 32834 - 32768 = 66 hPa diff pressure
            '2442': '20EE', // (8430 - 2730) * 0.1 = 570°C pre-DPF
          },
      dtcs: isMaster3
        ? [
            '20029209', // P2002-92 DPF Efficiency Below Threshold (Active)
            '04091308', // P0409-13 EGR Sensor A Circuit (Stored)
          ]
        : isMaster2
        ? [
            '04091309', // P0409-13 EGR Sensor A Circuit (Active on bench)
            '06701308', // P0670-13 Glow Plug Control Module Circuit (Stored)
            '00899208', // P0089-92 Fuel Pressure Regulator Performance (Stored)
          ]
        : [
            '20029209', // P2002-92 DPF Efficiency Below Threshold (Active + Confirmed)
            '03809608', // P0380-96 Glow Plug Circuit (Confirmed/Stored)
          ],
      dpfRegenActive: false,
      dpfRegenProgress: 0,
    });

    // 2. UCH / BCM T4
    this.ecus.set('745', {
      name: 'UCH_T4_BCM',
      txId: '745',
      rxId: '765',
      session: 0x01,
      unlockedLevel: 0,
      lastSeedHex: null,
      dids: {
        F190: vinHex,
        F187: asciiToHex('284B17423R'),
        F195: asciiToHex('UCH_T4_V14.2'),
        '0102': '02', // Learned key count = 2
        '0105': '01', // Immobilizer status: 01 = Learned/Active
        '0110': 'A4F81C902B7E4D31685F0A12', // Simulated 12-byte ISK (Bench test token)
        // Visual ON/OFF UCH coding flags
        '0201': '01', // Auto door lock > 10 km/h (ON)
        '0202': '01', // Rear wiper on reverse gear (ON)
        '0203': '00', // Follow-Me-Home headlight delay (OFF)
        '0204': '01', // Daytime Running Lights DRL (ON)
        '0205': '00', // Cornering fog lights (OFF)
        '0206': '00', // Auto unlock on crash / remote selective unlock (OFF)
      },
      dtcs: ['95201308'], // B1520-13 Starter/Key Antenna intermittent (Stored)
      dpfRegenActive: false,
      dpfRegenProgress: 0,
    });

    // 3. EPS / DAE Electric Power Steering
    this.ecus.set('742', {
      name: 'EPS_DAE_TRW_JTEKT',
      txId: '742',
      rxId: '762',
      session: 0x01,
      unlockedLevel: 0,
      lastSeedHex: null,
      dids: {
        F190: vinHex,
        F187: asciiToHex('488103921R'),
        F195: asciiToHex('DAE_JTEKT_08B'),
        '0301': '01', // Immo Code State: 01 = CODED / LEARNED, 00 = VIRGIN
        '0302': '4C6561726E6564', // "Learned"
        '0303': '0000', // Steering Angle Sensor offset (0.0 deg)
      },
      dtcs: ['56084908'], // C1608-49 EPS Immo mismatch / Calibration stored
      dpfRegenActive: false,
      dpfRegenProgress: 0,
    });

    // 4. Airbag / SRS Continental RC5
    this.ecus.set('752', {
      name: 'Airbag_RC5_Continental',
      txId: '752',
      rxId: '772',
      session: 0x01,
      unlockedLevel: 0,
      lastSeedHex: null,
      dids: {
        F190: vinHex,
        F187: asciiToHex('985106190R'),
        F195: asciiToHex('RC5_AB90_V3.1'),
        '0401': '01', // Crash Data Stored flag: 01 = CRASH DETECTED / LOCKED, 00 = CLEAN
        '0402': '01', // Crash Event Counter: 1
        '0403': '01', // ECU Lock State: 01 = Locked after impact, 00 = Unlocked
      },
      dtcs: [
        '90800009', // B1080-00 Crash Event Storage Full / Locked (Active)
        '90011B09', // B1001-1B Driver Front Pretensioner Fired (Active)
      ],
      dpfRegenActive: false,
      dpfRegenProgress: 0,
    });

    // 5. Cluster / TdB (Instrument Panel)
    this.ecus.set('743', {
      name: 'Cluster_TdB_X52_XJD',
      txId: '743',
      rxId: '763',
      session: 0x01,
      unlockedLevel: 0,
      lastSeedHex: null,
      dids: {
        F190: vinHex,
        F187: asciiToHex('248105492R'),
        F195: asciiToHex('TDB_XJD_V7.04'),
        // Visual ON/OFF Cluster features
        '0501': '01', // External Temperature Display (ON)
        '0502': '01', // Gear Shift Indicator / FreeShift (ON)
        '0503': '00', // TPMS / SSPP Indirect Monitoring (OFF)
        '0504': '01', // Seatbelt Unfastened Audible Chime (ON)
        '0505': '01', // Trip Computer (L/100km & Autonomy) (ON)
        '0506': '00', // Permanent Backlight (Scandinavian Dash) (OFF)
      },
      dtcs: [],
      dpfRegenActive: false,
      dpfRegenProgress: 0,
    });

    // 6. ABS / ESC Bosch 9.1
    this.ecus.set('740', {
      name: 'ABS_ESC_Bosch9',
      txId: '740',
      rxId: '760',
      session: 0x01,
      unlockedLevel: 0,
      lastSeedHex: null,
      dids: {
        F190: vinHex,
        F187: asciiToHex('476609184R'),
        F195: asciiToHex('BOSCH_ESP91'),
      },
      dtcs: [],
      dpfRegenActive: false,
      dpfRegenProgress: 0,
    });

    // 7. UPC / USM (Engine Protection & Switching Unit — discovered dynamically via CAN sweep)
    this.ecus.set('746', {
      name: 'UPC_USM_Renault',
      txId: '746',
      rxId: '766',
      session: 0x01,
      unlockedLevel: 0,
      lastSeedHex: null,
      dids: {
        F190: vinHex,
        F187: asciiToHex(isMaster2 ? '8200450112' : '284B65120R'),
        F195: asciiToHex(isMaster2 ? 'UPC_X70_V2.4' : 'USM_T4_V8.1'),
        F18A: asciiToHex('LEAR_UPC'),
      },
      dtcs: [],
      dpfRegenActive: false,
      dpfRegenProgress: 0,
    });

    // Extra Duster II modules discovered dynamically during full CAN address sweep
    if (!isMaster2) {
      this.ecus.set('744', {
        name: 'HVAC_Clim_Auto',
        txId: '744',
        rxId: '764',
        session: 0x01,
        unlockedLevel: 0,
        lastSeedHex: null,
        dids: {
          F190: vinHex,
          F187: asciiToHex('275104821R'),
          F195: asciiToHex('CLIM_XJD_V3.0'),
          F18A: asciiToHex('VALEO_HVAC'),
        },
        dtcs: [],
        dpfRegenActive: false,
        dpfRegenProgress: 0,
      });

      this.ecus.set('75A', {
        name: 'AllMode_4WD_Coupler',
        txId: '75A',
        rxId: '77A',
        session: 0x01,
        unlockedLevel: 0,
        lastSeedHex: null,
        dids: {
          F190: vinHex,
          F187: asciiToHex('416503110R'),
          F195: asciiToHex('4WD_ALLMODE_2'),
          F18A: asciiToHex('GKN_4WD'),
        },
        dtcs: [],
        dpfRegenActive: false,
        dpfRegenProgress: 0,
      });
    }

    // 8. Automatic Transmission TCM (JATCO JR710E / RE7R01A) for Renault Alaskan D23
    if (this.profile === 'alaskan_d23') {
      this.ecus.set('7E1', {
        name: 'TCM_JR710E_Alaskan',
        txId: '7E1',
        rxId: '7E9',
        session: 0x01,
        unlockedLevel: 0,
        lastSeedHex: null,
        dids: {
          F190: vinHex,
          F187: asciiToHex('X681C'),
          F195: asciiToHex('N_H60B_TCM_JR710E'),
          F18A: asciiToHex('JATCO / HITACHI'),
        },
        dtcs: ['0720000B'], // P0720 Output Speed Sensor Circuit (matching real Alaskan workshop case)
        dpfRegenActive: false,
        dpfRegenProgress: 0,
      });
    }
  }

  isConnected(): boolean {
    return this.connected;
  }

  onRawTraffic(listener: TransportEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emitRaw(direction: RawFrameEvent['direction'], payload: string): void {
    const evt: RawFrameEvent = { direction, payload, timestamp: Date.now() };
    for (const listener of this.listeners) {
      listener(evt);
    }
  }

  async listDevices(): Promise<OBDDeviceDescriptor[]> {
    return [
      {
        id: 'bench-sim-vlinker-fs',
        name: 'Simulador de Banco Renault/Dacia (vLinker FS STN2120)',
        kind: 'simulator',
        vendorId: 0x0403,
        productId: 0x6015,
        defaultBaudRate: 115200,
      },
    ];
  }

  async connect(_options?: TransportConnectOptions): Promise<OBDDeviceDescriptor> {
    this.connected = true;
    const devices = await this.listDevices();
    return devices[0];
  }

  async disconnect(): Promise<void> {
    this.connected = false;
  }

  async sendRaw(command: string, _timeoutMs?: number): Promise<string> {
    if (!this.connected) {
      throw new Error('BenchSimulatorTransport no conectado.');
    }

    const cmd = command.trim().toUpperCase();
    this.emitRaw('TX', cmd);

    if (this.latencyMs > 0) {
      await new Promise((r) => setTimeout(r, this.latencyMs));
    }

    const response = this.processCommand(cmd);
    this.emitRaw('RX', response);
    return response;
  }

  private processCommand(cmd: string): string {
    // ELM327 / STN2120 AT & ST commands
    if (cmd === 'ATZ') {
      this.headersOn = false;
      this.stcsegrOn = false;
      this.currentTxId = '7E0';
      this.currentRxId = '7E8';
      return 'ELM327 v2.3 (vLinker FS BenchSim)';
    }
    if (cmd === 'ATI') return 'ELM327 v2.3 (vLinker FS)';
    if (cmd === 'STI') return 'STN2255 v5.6.19 (vLinker FS USB BenchSim)';
    if (cmd === 'ATRV' || cmd === 'AT RV') return `${this.batteryVoltage.toFixed(1)}V`;
    if (cmd === 'ATE0' || cmd === 'ATL0' || cmd === 'ATS0' || cmd === 'ATAL' || cmd === 'ATCAF1') {
      return 'OK';
    }
    if (cmd === 'ATH1') {
      this.headersOn = true;
      return 'OK';
    }
    if (cmd === 'ATH0') {
      this.headersOn = false;
      return 'OK';
    }
    if (cmd === 'ATSP5') {
      this.protocol = 'kwp2000';
      return 'OK';
    }
    if (cmd === 'ATSP6') {
      this.protocol = 'can500';
      return 'OK';
    }
    if (cmd === 'ATFI') {
      this.protocol = 'kwp2000';
      return 'BUS INIT: OK';
    }
    if (cmd.startsWith('ATSP') || cmd.startsWith('ATST') || cmd.startsWith('ATFC') || cmd.startsWith('ATWM')) {
      return 'OK';
    }
    if (cmd === 'STCSEGR 1' || cmd === 'STCSEGT 1') {
      this.stcsegrOn = true;
      return 'OK';
    }
    if (cmd.startsWith('STBR') || cmd.startsWith('STSBR')) {
      return 'OK';
    }
    if (cmd.startsWith('ATSH')) {
      const header = cmd.slice(4).trim();
      if (this.protocol === 'kwp2000' && header.length === 6) {
        // KWP2000 header 81 7A F1 -> route to ECM (7E0)
        this.currentTxId = '7E0';
        this.currentRxId = '7E8';
        return 'OK';
      }
      this.currentTxId = header.padStart(3, '0');
      const target = this.ecus.get(this.currentTxId);
      if (target) this.currentRxId = target.rxId;
      return 'OK';
    }
    if (cmd.startsWith('ATCRA')) {
      const arg = cmd.slice(5).trim();
      this.currentRxId = arg ? arg.padStart(3, '0') : '';
      return 'OK';
    }
    if (cmd.startsWith('AT') || cmd.startsWith('ST')) {
      return 'OK';
    }

    // UDS / KWP / OBD-II Hex Request routed to target ECU (including 7DF broadcast -> 7E0 ECM)
    const ecu =
      this.currentTxId === '7DF' ? this.ecus.get('7E0') : this.ecus.get(this.currentTxId);
    if (!ecu || (this.protocol === 'can500' && this.currentRxId && ecu.rxId !== this.currentRxId)) {
      return 'NO DATA';
    }

    const udsResp = this.handleUdsRequest(ecu, cmd.replace(/\s+/g, ''));
    if (this.protocol === 'kwp2000') {
      return this.formatKwpResponse(udsResp);
    }
    return this.formatCanResponse(ecu.rxId, udsResp);
  }

  private formatKwpResponse(payloadHex: string): string {
    const byteLen = payloadHex.length / 2;
    const fmtByte = byteLen <= 63 ? (0x80 | byteLen).toString(16).toUpperCase().padStart(2, '0') : '80';
    const extraLen = byteLen > 63 ? byteLen.toString(16).toUpperCase().padStart(2, '0') : '';
    const frameNoCs = `${fmtByte}F17A${extraLen}${payloadHex}`;
    let sum = 0;
    for (let i = 0; i + 2 <= frameNoCs.length; i += 2) {
      sum = (sum + parseInt(frameNoCs.slice(i, i + 2), 16)) & 0xff;
    }
    const cs = sum.toString(16).toUpperCase().padStart(2, '0');
    return this.headersOn ? `${frameNoCs}${cs}` : payloadHex;
  }

  private formatCanResponse(rxId: string, udsPayload: string): string {
    const byteLen = udsPayload.length / 2;
    if (this.stcsegrOn) {
      // STN2120 STCSEGR 1 returns reassembled frame cleanly with header prefix
      return this.headersOn ? `${rxId}${udsPayload}` : udsPayload;
    }

    if (byteLen <= 7) {
      const pci = byteLen.toString(16).toUpperCase().padStart(2, '0');
      return this.headersOn ? `${rxId}${pci}${udsPayload}` : udsPayload;
    }

    // Multi-frame ISO-TP formatting when STCSEGR is off
    const ffLen = byteLen.toString(16).toUpperCase().padStart(3, '0');
    const lines: string[] = [];
    const firstChunk = udsPayload.slice(0, 12);
    lines.push(`${this.headersOn ? rxId : ''}1${ffLen}${firstChunk}`);
    let cursor = 12;
    let seq = 1;
    while (cursor < udsPayload.length) {
      const chunk = udsPayload.slice(cursor, cursor + 14);
      const sn = (seq & 0x0f).toString(16).toUpperCase();
      lines.push(`${this.headersOn ? rxId : ''}2${sn}${chunk}`);
      cursor += 14;
      seq++;
    }
    return lines.join('\r');
  }

  private handleUdsRequest(ecu: SimEcuState, req: string): string {
    const sid = req.slice(0, 2);

    switch (sid) {
      case '01': {
        // Standard OBD-II Mode 01 Live Data (Engine ECM 7E0 only)
        if (ecu.txId !== '7E0') {
          return '7F0111';
        }
        const pid = req.slice(2, 4);
        const wave = Math.sin(Date.now() / 1200);
        switch (pid) {
          case '00':
            return '4100183B8001';
          case '20':
            return '412020102001';
          case '40':
            return '414044800000';
          case '04': {
            const load = Math.round(((24 + wave * 3) * 255) / 100);
            return `4104${load.toString(16).toUpperCase().padStart(2, '0')}`;
          }
          case '05': {
            const ect = Math.round(84 + wave * 1) + 40;
            return `4105${ect.toString(16).toUpperCase().padStart(2, '0')}`;
          }
          case '0B': {
            const map = Math.round(104 + wave * 4);
            return `410B${map.toString(16).toUpperCase().padStart(2, '0')}`;
          }
          case '0C': {
            const rpmRaw = Math.round((840 + wave * 25) * 4);
            return `410C${rpmRaw.toString(16).toUpperCase().padStart(4, '0')}`;
          }
          case '0D':
            return '410D00';
          case '0F':
            return `410F${(32 + 40).toString(16).toUpperCase().padStart(2, '0')}`;
          case '10': {
            const mafRaw = Math.round((11.5 + wave * 0.8) * 100);
            return `4110${mafRaw.toString(16).toUpperCase().padStart(4, '0')}`;
          }
          case '11': {
            const tps = Math.round((14 * 255) / 100);
            return `4111${tps.toString(16).toUpperCase().padStart(2, '0')}`;
          }
          case '23': {
            const frpRaw = Math.round(3200 + wave * 60);
            return `4123${frpRaw.toString(16).toUpperCase().padStart(4, '0')}`;
          }
          case '2C': {
            const egr = Math.round(((18 + wave * 4) * 255) / 100);
            return `412C${egr.toString(16).toUpperCase().padStart(2, '0')}`;
          }
          case '33':
            return '413364';
          case '42': {
            const mv = Math.round(this.batteryVoltage * 1000);
            return `4142${mv.toString(16).toUpperCase().padStart(4, '0')}`;
          }
          case '46':
            return '41463E';
          case '49': {
            const pedal = Math.round((15 * 255) / 100);
            return `4149${pedal.toString(16).toUpperCase().padStart(2, '0')}`;
          }
          default:
            return '7F0112';
        }
      }

      case '10': {
        const sub = parseInt(req.slice(2, 4), 16);
        if (![0x01, 0x02, 0x03, 0xc0, 0xfa].includes(sub)) {
          return '7F1012'; // subFunctionNotSupported
        }
        ecu.session = sub;
        if (sub === 0x01) {
          ecu.unlockedLevel = 0;
        }
        return `50${req.slice(2, 4)}003201F4`;
      }

      case '11': {
        const sub = req.slice(2, 4);
        ecu.session = 0x01;
        ecu.unlockedLevel = 0;
        return `51${sub}`;
      }

      case '3E': {
        return '7E00';
      }

      case '04': {
        // OBD-II Mode 04: Clear Emission-Related Diagnostic Information (including Pending Mode 07 DTCs)
        ecu.dtcs = [];
        return '44';
      }

      case '14': {
        // Airbag refuses DTC clear if Crash Data is still locked
        if (ecu.txId === '752' && ecu.dids['0401'] === '01') {
          return '7F1422'; // conditionsNotCorrect (crash data still active)
        }
        const arg = req.slice(2);
        // Support targeted single-DTC clear (14 <6 hex>) in addition to group clear (FFFFFF / FF00)
        if (arg.length === 6 && arg !== 'FFFFFF') {
          ecu.dtcs = ecu.dtcs.filter((entry) => !entry.toUpperCase().startsWith(arg));
          return '54';
        }
        ecu.dtcs = [];
        return '54';
      }

      case '19': {
        const sub = req.slice(2, 4);
        if (sub === '02') {
          const mask = req.length >= 6 ? parseInt(req.slice(4, 6), 16) : 0xff;
          const filtered = ecu.dtcs.filter((entry) => {
            const st = parseInt(entry.slice(6, 8), 16);
            return (st & mask) !== 0;
          });
          // 59 02 FF <dtcs...>
          return `5902FF${filtered.join('')}`;
        }
        if (sub === '04' && req.length >= 10) {
          // Freeze Frame snapshot: 59 04 <DTC:3B> <Status:1B> 01 <NumDids:04> F40C(RPM) F405(ECT) F442(VBat) 2006(km)
          const dtc = req.slice(4, 10);
          return `5904${dtc}090104F40C0C80F4057DF44230D420060249F0`;
        }
        if (sub === '06' && req.length >= 10) {
          // Extended Data: 59 06 <DTC:3B> <Status:1B> 01 <Occ:03> <Aging:05>
          const dtc = req.slice(4, 10);
          return `5906${dtc}09010305`;
        }
        return '7F1912';
      }

      case '09': {
        // OBD-II Mode 09 PID 02 (VIN)
        const pid = req.slice(2, 4);
        if (pid === '02' && ecu.dids['F190']) {
          return `490201${ecu.dids['F190']}`;
        }
        return '7F0912';
      }

      case '21': {
        // Renault KWP2000-over-CAN ReadDataByLocalIdentifier
        const lid = req.slice(2, 4);
        if (ecu.txId === '7E1' && lid === '01') {
          // JATCO JR710E TCM requires session 10 C0 (returns NRC 0x7F in default session)
          if (ecu.session === 0x01) {
            return '7F217F';
          }
          // Simulate a smooth road-test sequence cycling Park -> D-1st..D-7th every ~3.5 seconds
          const stages: Array<{ rangeId: Jr710eRangeId; kmh: number; rpm: number; brake?: boolean }> = [
            { rangeId: 'Park', kmh: 0, rpm: 760, brake: true },
            { rangeId: 'D-1st', kmh: 12, rpm: 1450 },
            { rangeId: 'D-2nd', kmh: 28, rpm: 1720 },
            { rangeId: 'D-3rd', kmh: 46, rpm: 1850 },
            { rangeId: 'D-4th', kmh: 64, rpm: 1920 },
            { rangeId: 'D-5th', kmh: 82, rpm: 1980 },
            { rangeId: 'D-6th', kmh: 98, rpm: 1950 },
            { rangeId: 'D-7th', kmh: 112, rpm: 1890 },
          ];
          const idx = Math.floor(Date.now() / 3500) % stages.length;
          const st = stages[idx];
          return buildSyntheticJr710eFrame2101({
            rangeId: st.rangeId,
            vehicleSpeedMtrKmh: st.kmh,
            vehicleSpeedAtKmh: st.kmh,
            engineRpm: st.rpm,
            atfTemp1C: 63,
            atfTemp2C: 65,
            batteryVolt: 14.1,
            brakePressed: st.brake,
          });
        }
        if (lid === '81' && ecu.dids['F190']) {
          // 61 81 <17B VIN> <2B CRC>
          return `6181${ecu.dids['F190']}A5C3`;
        }
        if (lid === '80') {
          if (ecu.txId === '7E1') {
            return `6180${asciiToHex('X681C')}${asciiToHex('427')}000000000000000000`;
          }
          // 61 80 <5B part> <3B supplier "001"=Bosch> <5B HW> <2B SW> <2B Ed>
          return `61802371048210${asciiToHex('001')}028101849710375214`;
        }
        if (lid === 'AD' && ecu.dids['_KWP_21AD']) {
          // Trame AD - IMA : lecture corrections -> 61 AD <status:1B> <4x7B or 4x6B ASCII>
          return `61AD00${ecu.dids['_KWP_21AD']}`;
        }
        if (lid === 'DA' && ecu.dids['_KWP_21DA']) {
          // Trame DA - EDC16C3 VCDD IMA -> 61 DA <status:1B> <4x6B ASCII>
          return `61DA00${ecu.dids['_KWP_21DA']}`;
        }
        return '7F2131';
      }

      case '22': {
        const did = req.slice(2, 6);
        const val = ecu.dids[did];
        if (val === undefined) {
          return '7F2231'; // requestOutOfRange
        }
        return `62${did}${val}`;
      }

      case '27': {
        const sub = parseInt(req.slice(2, 4), 16);
        if (ecu.session === 0x01) {
          return '7F277F'; // serviceNotSupportedInActiveSession
        }
        // Odd = RequestSeed
        if (sub % 2 === 1) {
          const seed = '4A7C19E2';
          ecu.lastSeedHex = seed;
          return `67${req.slice(2, 4)}${seed}`;
        }
        // Even = SendKey
        const sentKey = req.slice(4);
        if (!ecu.lastSeedHex) {
          return '7F2724'; // requestSequenceError
        }
        const expected = computeBenchSecurityKey(ecu.lastSeedHex, ecu.txId, sub - 1);
        if (sentKey !== expected) {
          return '7F2735'; // invalidKey
        }
        ecu.unlockedLevel = sub - 1;
        ecu.lastSeedHex = null;
        return `67${req.slice(2, 4)}`;
      }

      case '2E': {
        const did = req.slice(2, 6);
        const data = req.slice(6);
        if (ecu.session === 0x01) {
          return '7F2E7F'; // must be in extended/supplier session
        }
        // Protected write DIDs require Security Access on ECM, EPS, Airbag
        // (Except official EDC17C42 maintenance Reinit_DIDs which Renault allows in session 10 C0)
        const edc17ReinitDids = [
          '2112', '222F', '2425', '2426', '2427', '2428', '2429', '242A', '2477', '2478', '2479',
          '2495', '2496', '2497', '2499', '24A5', '24A7', '24C2', 'FD93', 'FDC7', 'FDC9',
        ];
        if (ecu.txId === '7E0' && edc17ReinitDids.includes(did)) {
          ecu.dids[did] = data;
          return `6E${did}`;
        }
        if (['7E0', '742', '752'].includes(ecu.txId) && ecu.unlockedLevel === 0) {
          return '7F2E33'; // securityAccessDenied
        }
        if (ecu.dids[did] === undefined) {
          return '7F2E31';
        }
        ecu.dids[did] = data;
        // Keep combined EDC17 IMA DID FDC4 synchronized in firing order 1-3-4-2
        if (['FDC5', 'FD0E', 'FD0F', 'FD10'].includes(did) && ecu.dids['FDC4']) {
          ecu.dids['FDC4'] = `${ecu.dids['FDC5']}${ecu.dids['FD0F']}${ecu.dids['FD10']}${ecu.dids['FD0E']}`;
        }
        return `6E${did}`;
      }

      case '3B': {
        // KWP2000 WriteDataByLocalIdentifier (e.g. 3B AD FF <28B/24B> or 3B DA FF <24B>)
        if (ecu.session === 0x01) return '7F3B7F';
        const lid = req.slice(2, 4);
        const selector = req.slice(4, 6);
        const payload = req.slice(6);
        if (lid === '81' && req.length >= 42) {
          // 3B 81 <17B VIN = 34 hex chars> <2B CRC = 4 hex chars>
          ecu.dids['F190'] = req.slice(4, 38);
          return '7B81';
        }
        if (lid === 'AD' && selector === 'FF' && ecu.dids['_KWP_21AD']) {
          if (payload.length !== ecu.dids['_KWP_21AD'].length) return '7F3B13';
          ecu.dids['_KWP_21AD'] = payload;
          return '7BAD';
        }
        if (lid === 'DA' && selector === 'FF' && ecu.dids['_KWP_21DA']) {
          if (payload.length !== ecu.dids['_KWP_21DA'].length) return '7F3B13';
          ecu.dids['_KWP_21DA'] = payload;
          return '7BDA';
        }
        return '7F3B31';
      }

      case '30': {
        // Service 0x30: Renault Output Control (InputOutputControlByLocalIdentifier)
        // Format: 30 <LID:1B> <Cmd:1B> [Option...]
        // Cmd: 00 = Start Temporary, 20 = Start Permanent, 01 = Status, 11 = Stop
        if (req.length < 6) return '7F3013';
        const lid = req.slice(2, 4);
        const cmd = req.slice(4, 6);
        if (cmd === '00' || cmd === '20') {
          ecu.activeActuatorLid = lid;
          ecu.activeActuatorPolls = 0;
          return `70${lid}01`; // 0x01 = Control in progress
        }
        if (cmd === '01') {
          if (ecu.activeActuatorLid === lid) {
            ecu.activeActuatorPolls = (ecu.activeActuatorPolls ?? 0) + 1;
            if (ecu.activeActuatorPolls >= 2) {
              ecu.activeActuatorLid = null;
              return `70${lid}02`; // 0x02 = Control complete and OK
            }
            return `70${lid}01`; // 0x01 = Running
          }
          return `70${lid}02`;
        }
        if (cmd === '11') {
          ecu.activeActuatorLid = null;
          ecu.activeActuatorPolls = 0;
          return `70${lid}11`; // 0x11 = Manually stopped
        }
        return '7F3012';
      }

      case '32': {
        // Service 0x32: KWP2000 StopRoutineByLocalIdentifier (32 <RID:1B> 00)
        const rid = req.slice(2, 4) || '00';
        if (rid === '0D') ecu.dpfRegenActive = false;
        ecu.activeActuatorLid = null;
        return `72${rid}02`;
      }

      case '31': {
        // Support KWP2000 3-byte StartRoutineByLocalIdentifier (31 <RID:1B> <Option:1B>, e.g. 31 0D 00 FAP regen)
        if (req.length === 6) {
          const rid = req.slice(2, 4);
          const opt = req.slice(4, 6);
          if (ecu.txId === '7E0' && rid === '0D') {
            if (opt === '00') {
              if (this.batteryVoltage < 11.8) return '7F3122';
              ecu.dpfRegenActive = true;
              ecu.dpfRegenProgress = 25;
              ecu.dids['2442'] = '22E2'; // 620°C
              return '710D01'; // 0x01 = in progress
            }
            if (opt === '01') {
              if (ecu.dpfRegenActive) {
                ecu.dpfRegenProgress = Math.min(100, ecu.dpfRegenProgress + 25);
                const sootCg = Math.max(250, Math.round(2840 * (1 - ecu.dpfRegenProgress / 105)));
                ecu.dids['242C'] = sootCg.toString(16).toUpperCase().padStart(4, '0');
                if (ecu.dpfRegenProgress >= 100) {
                  ecu.dpfRegenActive = false;
                  ecu.dids['2542'] = '800E'; // 14 hPa
                  ecu.dids['2442'] = '1662'; // 300°C
                  ecu.dtcs = ecu.dtcs.filter((d) => !d.startsWith('2002'));
                  return '710D02'; // 0x02 = complete OK
                }
                return '710D01';
              }
              return '710D02';
            }
          }
          if (opt === '00') {
            ecu.activeActuatorLid = `R${rid}`;
            return `71${rid}01`; // Routine in progress
          }
          if (opt === '01') {
            return ecu.activeActuatorLid === `R${rid}` ? `71${rid}01` : `71${rid}02`;
          }
        }
        const sub = req.slice(2, 4);
        const rid = req.slice(4, 8);
        return this.handleRoutineControl(ecu, sub, rid, req.slice(8));
      }

      default:
        return `7F${sid}11`; // serviceNotSupported
    }
  }

  private handleRoutineControl(
    ecu: SimEcuState,
    sub: string,
    rid: string,
    _optionHex: string
  ): string {
    if (ecu.session === 0x01) {
      return '7F317F';
    }

    // EPS Virginize / Clear Immo Code (Routine F010)
    if (ecu.txId === '742' && rid === 'F010') {
      if (ecu.unlockedLevel === 0) return '7F3133';
      if (sub === '01') {
        ecu.dids['0301'] = '00'; // Virginized!
        ecu.dids['0302'] = asciiToHex('Virgin');
        ecu.dtcs = [];
        return `7101${rid}00`; // 00 = Routine Completed OK
      }
      if (sub === '03') {
        return `7103${rid}00`;
      }
    }

    // Airbag Clear Crash Data (Routine F020)
    if (ecu.txId === '752' && rid === 'F020') {
      if (ecu.unlockedLevel === 0) return '7F3133';
      if (sub === '01') {
        ecu.dids['0401'] = '00'; // Crash data cleared
        ecu.dids['0402'] = '00'; // Crash count 0
        ecu.dids['0403'] = '00'; // Unlocked
        ecu.dtcs = [];
        return `7101${rid}00`;
      }
      if (sub === '03') {
        return `7103${rid}00`;
      }
    }

    // UCH Key Learning Session (Routine F030)
    if (ecu.txId === '745' && rid === 'F030') {
      if (ecu.unlockedLevel === 0) return '7F3133';
      if (sub === '01') {
        const currentKeys = parseInt(ecu.dids['0102'] ?? '02', 16);
        const updated = Math.min(4, currentKeys + 1);
        ecu.dids['0102'] = updated.toString(16).toUpperCase().padStart(2, '0');
        return `7101${rid}01${ecu.dids['0102']}`; // 01 = Key learned OK + total keys
      }
      if (sub === '02') {
        return `7102${rid}00`;
      }
      if (sub === '03') {
        return `7103${rid}00${ecu.dids['0102']}`;
      }
    }

    // ECM Forced DPF Regeneration (Routine F040)
    if (ecu.txId === '7E0' && rid === 'F040') {
      if (sub === '01') {
        if (this.batteryVoltage < 11.8) return '7F3122';
        ecu.dpfRegenActive = true;
        ecu.dpfRegenProgress = 25;
        ecu.dids['2442'] = '22E2'; // (8930 - 2730) * 0.1 = 620°C regen exhaust temp
        return `7101${rid}0119`; // 01 = Running, 0x19 = 25%
      }
      if (sub === '02') {
        ecu.dpfRegenActive = false;
        return `7102${rid}02`; // 02 = Aborted by user
      }
      if (sub === '03') {
        if (ecu.dpfRegenActive) {
          ecu.dpfRegenProgress = Math.min(100, ecu.dpfRegenProgress + 25);
          const sootCentiGrams = Math.max(250, Math.round(2840 * (1 - ecu.dpfRegenProgress / 105)));
          ecu.dids['242C'] = sootCentiGrams.toString(16).toUpperCase().padStart(4, '0');
          if (ecu.dpfRegenProgress >= 100) {
            ecu.dpfRegenActive = false;
            ecu.dids['2542'] = '800E'; // Clean diff pressure: 32782 - 32768 = 14 hPa
            ecu.dids['2442'] = '1662'; // Cooling down: (5730 - 2730) * 0.1 = 300°C
            ecu.dtcs = ecu.dtcs.filter((d) => !d.startsWith('2002'));
            return `7103${rid}0064`; // 00 = Completed, 0x64 = 100%
          }
          const pctHex = ecu.dpfRegenProgress.toString(16).toUpperCase().padStart(2, '0');
          return `7103${rid}01${pctHex}`; // 01 = Running, pct%
        }
        return `7103${rid}0064`;
      }
    }

    // Master II ECM Reset EGR/MAF Autoadaptives (Routine F050)
    if (ecu.txId === '7E0' && rid === 'F050') {
      if (ecu.unlockedLevel === 0) return '7F3133';
      if (sub === '01') {
        ecu.dids['2113'] = '00'; // EGR position reset to 0%
        return `7101${rid}00`;
      }
      if (sub === '03') {
        return `7103${rid}00`;
      }
    }

    return '7F3131'; // requestOutOfRange
  }
}
