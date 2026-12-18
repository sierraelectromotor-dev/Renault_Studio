/**
 * Automatic Vehicle Detection & Full CAN / K-Line Network Topology Scanner.
 *
 * Capabilities:
 * 1. Auto-detects connected vehicle VIN & exact Renault/Dacia model code (XJD, H79, X52,
 *    X62, X70 Master II, X82, D23, X95) by probing primary CAN ECUs (7E0, 745, 743) with
 *    optional K-Line KWP2000 Fast Init (ATSP5 / 0x7A) fallback for legacy Master II ECMs.
 * 2. Sweeps all known Renault/Dacia 11-bit CAN diagnostic TX/RX pairs (or extended raw
 *    range 740-75F + 7E0-7E7) to discover EVERY active ECU on the vehicle/bench bus —
 *    even modules not pre-listed in ecu_definitions.json.
 * 3. Recognizes both positive UDS responses AND UDS Negative Responses (0x7F) as proof
 *    that an active control module exists at that address.
 */

import {
  UdsEngine,
  UdsNegativeResponseError,
  extractValidVinFromHex,
  type DecodedDtc,
  type EcuIdentificationResult,
  type VinReadMethod,
} from './uds_engine';
import { defaultWmiRouter, matchRenaultVdsPrefix2, type DecodedVin } from './wmi_router';
import {
  RENAULT_DACIA_DB,
  type EcuDefinition,
} from './brands/renault_dacia/security_access';

export interface CanAddressProbeTarget {
  txId: string;
  rxId: string;
  defaultName: string;
  domain: string;
  protocol?: string;
}

/**
 * Standard Renault / Dacia / Nissan Alliance 11-bit CAN 500kbps diagnostic TX/RX address table.
 */
export const RENAULT_CAN_ADDRESS_TABLE: CanAddressProbeTarget[] = [
  { txId: '7E0', rxId: '7E8', defaultName: 'Inyección / ECM (Motor)', domain: 'Powertrain' },
  { txId: '7E1', rxId: '7E9', defaultName: 'Transmisión Automática (AT / EDC / BVA)', domain: 'Powertrain' },
  { txId: '7E2', rxId: '7EA', defaultName: 'Módulo AdBlue / SCR / Híbrido (DCU)', domain: 'Powertrain' },
  { txId: '7E4', rxId: '7EC', defaultName: 'Módulo AdBlue / Post-tratamiento SCR (Master III Euro 6)', domain: 'Powertrain' },
  { txId: '745', rxId: '765', defaultName: 'UCH / BCM Carrocería e Inmovilizador', domain: 'Body & Immo' },
  { txId: '746', rxId: '766', defaultName: 'UPC / USM Unidad Protección Motor', domain: 'Body & Immo' },
  { txId: '743', rxId: '763', defaultName: 'Cuadro de Instrumentos (TdB / Cluster)', domain: 'Cluster & HMI' },
  { txId: '742', rxId: '762', defaultName: 'Dirección Asistida Eléctrica (EPS / DAE)', domain: 'Chassis & Safety' },
  { txId: '752', rxId: '772', defaultName: 'Airbag / SRS (Seguridad Pasiva)', domain: 'Chassis & Safety' },
  { txId: '740', rxId: '760', defaultName: 'ABS / ESC Control de Estabilidad', domain: 'Chassis & Safety' },
  { txId: '74D', rxId: '76D', defaultName: 'Freno Estacionamiento (EPB) / USM', domain: 'Chassis & Safety' },
  { txId: '75A', rxId: '77A', defaultName: 'Control Tracción 4x4 / 4WD (All-Mode)', domain: 'Powertrain' },
  { txId: '744', rxId: '764', defaultName: 'Climatización Automática (HVAC)', domain: 'Body & Immo' },
  { txId: '74E', rxId: '76E', defaultName: 'Asistente de Estacionamiento (UPA / Sonar)', domain: 'Chassis & Safety' },
  { txId: '747', rxId: '767', defaultName: 'Radio / MediaNav / R-Link / AIVI', domain: 'Cluster & HMI' },
  { txId: '748', rxId: '768', defaultName: 'Control 4WD / Unidad Telemática (TCU)', domain: 'Cluster & HMI' },
  { txId: '754', rxId: '774', defaultName: 'Bloqueo Eléctrico Columna (ESCL)', domain: 'Body & Immo' },
  { txId: '755', rxId: '775', defaultName: 'Cámara Frontal / Radar ADAS', domain: 'Chassis & Safety' },
  { txId: '7B7', rxId: '7BA', defaultName: 'Cámara 360° Around View Monitor (AVM)', domain: 'Cluster & HMI' },
  { txId: '723', rxId: '735', defaultName: 'Radar Frontal ADAS (Alaskan / Nissan)', domain: 'Chassis & Safety' },
  { txId: '791', rxId: '793', defaultName: 'Gateway de Seguridad (SGW)', domain: 'Body & Immo' },
];

/** Builds an extended raw sweep list covering standard Renault 740..75F (+0x20 RX) and OBD 7E0..7E7 (+0x08 RX) */
export function buildExtendedCanSweepTargets(): CanAddressProbeTarget[] {
  const knownByTx = new Map(RENAULT_CAN_ADDRESS_TABLE.map((t) => [t.txId, t]));
  const list: CanAddressProbeTarget[] = [...RENAULT_CAN_ADDRESS_TABLE];

  // OBD / Powertrain range: 7E0..7E7 -> RX = TX + 8
  for (let tx = 0x7e0; tx <= 0x7e7; tx++) {
    const txHex = tx.toString(16).toUpperCase();
    if (!knownByTx.has(txHex)) {
      list.push({
        txId: txHex,
        rxId: (tx + 0x08).toString(16).toUpperCase(),
        defaultName: `Módulo Powertrain (0x${txHex})`,
        domain: 'Powertrain',
      });
    }
  }

  // Renault Body/Chassis diagnostic range: 740..75F -> RX = TX + 0x20
  for (let tx = 0x740; tx <= 0x75f; tx++) {
    const txHex = tx.toString(16).toUpperCase();
    if (!knownByTx.has(txHex)) {
      list.push({
        txId: txHex,
        rxId: (tx + 0x20).toString(16).toUpperCase(),
        defaultName: `Módulo CAN Detectado (0x${txHex})`,
        domain: 'Detectados en Red',
      });
    }
  }

  return list;
}

export interface DiscoveredModule {
  ecuDefinition: EcuDefinition;
  txId: string;
  rxId: string;
  online: boolean;
  isDynamicDiscovery: boolean;
  protocolUsed: 'CAN_500K' | 'KWP2000_KLINE';
  vin?: string;
  partNumber?: string;
  softwareVersion?: string;
  supplier?: string;
  dtcCount: number;
  dtcs: DecodedDtc[];
}

export interface VehicleDetectionResult {
  vin: string | null;
  decodedVin: DecodedVin | null;
  detectedModelCode: string | null;
  detectedModelName: string | null;
  detectedViaProtocol: 'CAN_500K' | 'KWP2000_KLINE' | null;
  sourceEcuTxId: string | null;
  vinMethod?: VinReadMethod | 'KLINE_F190' | null;
  ecmPartNumber?: string;
  ecmSupplier?: string;
  ecmSoftware?: string;
}

export interface NetworkSweepProgress {
  phase: 'detecting_vehicle' | 'sweeping_can' | 'sweeping_kline' | 'done' | 'aborted';
  currentIndex: number;
  totalTargets: number;
  currentLabel: string;
  currentTxId?: string;
  currentRxId?: string;
  foundCount: number;
  lastDiscovered?: DiscoveredModule;
}

export type SweepMode = 'renault_standard' | 'extended_full';

export interface NetworkSweepOptions {
  mode?: SweepMode;
  /** If true and no CAN ECM responds on 7E0, automatically probes K-Line KWP2000 (ATSP5 / 0x7A) */
  allowKLineFallback?: boolean;
}

export interface NetworkSweepResult {
  vehicle: VehicleDetectionResult;
  discovered: DiscoveredModule[];
  scannedCount: number;
  aborted: boolean;
}

const VDS_TO_MODEL_CODE: Record<string, string> = {
  HJD: 'XJD',
  HSD: 'H79',
  HSA: 'H79',
  L52: 'X52',
  B52: 'X52',
  FMA: 'X62',
  FV0: 'X62',
  FDC: 'X70',
  FDB: 'X70',
  FDE: 'X70',
  FD0: 'X70',
  JDC: 'X70',
  EDC: 'X70',
  HDC: 'X70',
  UDC: 'X70',
  NDC: 'X70',
  FL0: 'X82',
  FG0: 'X82',
  BZ0: 'X95',
  KZ0: 'X95',
  LZ0: 'X95',
  D23: 'D23',
  U23: 'D23',
};

/** Infers exact Renault/Dacia platform model code from decoded VIN and/or ECM part/supplier hints */
export function inferRenaultModelCode(
  decodedVin: DecodedVin | null,
  partNumber?: string,
  supplier?: string,
  softwareVersion?: string
): { code: string | null; name: string | null } {
  let code: string | null = null;

  if (decodedVin && decodedVin.vds.length >= 2) {
    const vds3 = decodedVin.vds.slice(0, 3).toUpperCase();
    if (
      ['3N6', 'VSK', '8AN', 'MNT'].includes(decodedVin.wmi) ||
      /D23|U23|^(?:CD3|DD3|BD3|AD3|CTN|CVN|CND|M23)/.test(decodedVin.vds)
    ) {
      code = 'D23';
    } else {
      code = VDS_TO_MODEL_CODE[vds3] ?? matchRenaultVdsPrefix2(decodedVin.vds)?.modelCode ?? null;
    }
  }

  // Fallback inference from Bosch/Continental/Renault/Nissan ECM hardware identification
  if (!code) {
    const combined = `${partNumber ?? ''} ${supplier ?? ''} ${softwareVersion ?? ''}`.toUpperCase();
    if (
      /H60A|H60B|YS23|YD25|NP300|ALASKAN|FT2|NISSAN.*ALLIANCE|23710-?[45][JK]|\b4K[A-Z0-9]{2,3}\b|\b5J[A-Z0-9]{2,3}\b|\b427\b/.test(
        combined
      )
    ) {
      code = 'D23';
    } else if (
      /EDC17C11|EDC17C42|EDC17C84|SID309|SID321|M9T|X62|0281017|0281018|0281019|028103|237100|237101|237102|237104|237106|6052R|2265R|4134R|3575R/.test(
        combined
      )
    ) {
      code = 'X62';
    } else if (/EDC16C36|EDC16C3|EDC15C3|8200635663|G9U|0281011|0281012|0281013|0281014|0281015/.test(combined)) {
      code = 'X70';
    } else if (/SID310|EMS3125|237108941R/.test(combined)) {
      code = 'XJD';
    }
  }

  if (!code) return { code: null, name: null };

  const match = RENAULT_DACIA_DB.supportedVehicles.find((v) => v.code === code);
  return {
    code,
    name: match?.name ?? code,
  };
}

export class NetworkScanner {
  private abortRequested = false;

  constructor(private readonly uds: UdsEngine) {}

  abort(): void {
    this.abortRequested = true;
  }

  /**
   * Probes primary diagnostic addresses (7E0 ECM via UDS/KWP/OBD-II, 7DF OBD-II Broadcast,
   * 745 UCH, 743 Cluster, 740 ABS, 752 Airbag, plus optional K-Line 0x7A)
   * to reliably identify Renault Master III (X62), Master II (X70), Duster, Logan/Sandero, Trafic, etc.
   */
  async autoDetectVehicle(
    allowKLineFallback = true,
    onProgress?: (p: NetworkSweepProgress) => void
  ): Promise<VehicleDetectionResult> {
    this.abortRequested = false;
    const primaryCanProbes: Array<{ tx: string; rx: string; label: string; tryObd2?: boolean }> = [
      { tx: '7E0', rx: '7E8', label: 'ECM / Inyección (7E0)', tryObd2: true },
      { tx: '745', rx: '765', label: 'UCH / BCM (745)' },
      { tx: '743', rx: '763', label: 'Cuadro TdB (743)' },
      { tx: '740', rx: '760', label: 'ABS / ESC (740)' },
      { tx: '752', rx: '772', label: 'Airbag / SRS (752)' },
    ];

    const totalSteps = primaryCanProbes.length + 1; // +1 for OBD-II 7DF broadcast fallback
    let foundVin: string | null = null;
    let vinMethod: VehicleDetectionResult['vinMethod'] = null;
    let foundPart: string | undefined;
    let foundSupplier: string | undefined;
    let foundSw: string | undefined;
    let detectedProtocol: VehicleDetectionResult['detectedViaProtocol'] = null;
    let sourceTx: string | null = null;

    // 1. Probe ECM first (7E0) using UDS 22 F190, KWP 21 81, OBD-II 09 02, and session retries
    for (let i = 0; i < primaryCanProbes.length; i++) {
      if (this.abortRequested) break;
      const p = primaryCanProbes[i];
      onProgress?.({
        phase: 'detecting_vehicle',
        currentIndex: i + 1,
        totalTargets: totalSteps,
        currentLabel: `Identificando vía ${p.label}...`,
        currentTxId: p.tx,
        currentRxId: p.rx,
        foundCount: foundVin ? 1 : 0,
      });

      try {
        await this.uds.selectEcu(p.tx, p.rx, p.label);

        const vinRes = await this.uds.readVinMultiProtocol({ tryObd2Mode09: Boolean(p.tryObd2) });
        const idRes = await this.uds.readEcuIdentification();

        if (idRes.partNumber && (!foundPart || p.tx === '7E0')) foundPart = idRes.partNumber;
        if (idRes.supplier && (!foundSupplier || p.tx === '7E0')) foundSupplier = idRes.supplier;
        if (idRes.softwareVersion && (!foundSw || p.tx === '7E0')) foundSw = idRes.softwareVersion;

        if (vinRes) {
          foundVin = vinRes.vin;
          vinMethod = vinRes.method;
          detectedProtocol = 'CAN_500K';
          sourceTx = p.tx;
          break;
        }
        if ((idRes.partNumber || idRes.supplier || idRes.softwareVersion) && !detectedProtocol) {
          detectedProtocol = 'CAN_500K';
          sourceTx = p.tx;
        }
      } catch {
        // Module silent on CAN — continue to next primary probe
      }

      // After ECM physical probe fails to yield a VIN, immediately try universal OBD-II 7DF broadcast (09 02)
      if (i === 0 && !foundVin && !this.abortRequested) {
        onProgress?.({
          phase: 'detecting_vehicle',
          currentIndex: 2,
          totalTargets: totalSteps,
          currentLabel: 'Consultando VIN por OBD-II Broadcast (7DF / 09 02)...',
          currentTxId: '7DF',
          currentRxId: '7E8',
          foundCount: 0,
        });
        try {
          await this.uds.selectObd2Broadcast();
          const resp = await this.uds.sendService('0902', 3500);
          const vin = extractValidVinFromHex(resp.slice(4));
          if (vin) {
            foundVin = vin;
            vinMethod = 'OBD2_BROADCAST_7DF';
            detectedProtocol = 'CAN_500K';
            sourceTx = '7DF';
            break;
          }
        } catch {
          // Broadcast 09 02 not supported — continue probing UCH / Cluster / ABS / Airbag
        }
      }
    }

    // 2. Optional K-Line KWP2000 fallback (for legacy Master II EDC15C3/EDC16C3 on bench)
    if (!foundVin && !detectedProtocol && allowKLineFallback && !this.abortRequested) {
      onProgress?.({
        phase: 'sweeping_kline',
        currentIndex: 1,
        totalTargets: 1,
        currentLabel: 'Sin respuesta CAN — probando K-Line KWP2000 Fast Init (ATSP5 / 0x7A)...',
        currentTxId: 'KWP:7A',
        currentRxId: 'KWP:F1',
        foundCount: 0,
      });
      try {
        await this.uds.selectKwp2000Ecu('7A', 'ECM K-Line KWP2000');
        const vinRes = await this.uds.readVinMultiProtocol({ tryObd2Mode09: false });
        const idRes = await this.uds.readEcuIdentification();
        if (vinRes) {
          foundVin = vinRes.vin;
          vinMethod = 'KLINE_F190';
        }
        if (idRes.partNumber) foundPart = idRes.partNumber;
        if (idRes.supplier) foundSupplier = idRes.supplier;
        if (idRes.softwareVersion) foundSw = idRes.softwareVersion;
        if (foundVin || foundPart) {
          detectedProtocol = 'KWP2000_KLINE';
          sourceTx = 'KWP:7A';
        }
      } catch {
        // No K-Line response either
      }
    }

    const decodedVin = foundVin ? defaultWmiRouter.resolve(foundVin) : null;
    const model = inferRenaultModelCode(decodedVin, foundPart, foundSupplier, foundSw);

    return {
      vin: foundVin,
      decodedVin,
      detectedModelCode: model.code,
      detectedModelName: model.name,
      detectedViaProtocol: detectedProtocol,
      sourceEcuTxId: sourceTx,
      vinMethod,
      ecmPartNumber: foundPart,
      ecmSupplier: foundSupplier,
      ecmSoftware: foundSw,
    };
  }

  /**
   * Sweeps all diagnostic CAN addresses to discover every active module on the network,
   * reads identification & DTC counts, and automatically infers the vehicle model.
   */
  async scanFullNetwork(
    options?: NetworkSweepOptions,
    onProgress?: (p: NetworkSweepProgress) => void
  ): Promise<NetworkSweepResult> {
    this.abortRequested = false;
    const mode: SweepMode = options?.mode ?? 'renault_standard';
    const allowKLineFallback = options?.allowKLineFallback ?? true;
    const targets =
      mode === 'extended_full' ? buildExtendedCanSweepTargets() : RENAULT_CAN_ADDRESS_TABLE;

    const discovered: DiscoveredModule[] = [];
    let bestVin: string | null = null;
    let ecmPart: string | undefined;
    let ecmSupplier: string | undefined;
    let ecmSoftware: string | undefined;
    let scannedCount = 0;

    for (let i = 0; i < targets.length; i++) {
      if (this.abortRequested) {
        break;
      }

      const target = targets[i];
      scannedCount++;
      onProgress?.({
        phase: 'sweeping_can',
        currentIndex: i + 1,
        totalTargets: targets.length,
        currentLabel: `Barriendo ${target.txId}/${target.rxId} — ${target.defaultName}`,
        currentTxId: target.txId,
        currentRxId: target.rxId,
        foundCount: discovered.length,
      });

      const found = await this.probeCanAddress(target);
      if (found) {
        if (!bestVin && found.vin && found.vin.length >= 17) {
          bestVin = found.vin.slice(0, 17);
        }
        if (target.txId === '7E0') {
          ecmPart = found.partNumber;
          ecmSupplier = found.supplier;
          ecmSoftware = found.softwareVersion;
        }
        discovered.push(found);

        onProgress?.({
          phase: 'sweeping_can',
          currentIndex: i + 1,
          totalTargets: targets.length,
          currentLabel: `Detectado: ${found.ecuDefinition.displayName} (${target.txId}/${target.rxId})`,
          currentTxId: target.txId,
          currentRxId: target.rxId,
          foundCount: discovered.length,
          lastDiscovered: found,
        });
      }
    }

    // If CAN modules responded but none yielded a VIN, try universal OBD-II 7DF broadcast (09 02)
    if (!bestVin && discovered.length > 0 && !this.abortRequested) {
      try {
        await this.uds.selectObd2Broadcast();
        const resp = await this.uds.sendService('0902', 3500);
        const vin = extractValidVinFromHex(resp.slice(4));
        if (vin) bestVin = vin;
      } catch {
        // Ignore if broadcast 09 02 unavailable
      }
    }

    // If zero CAN modules responded and K-Line fallback is enabled, probe legacy K-Line ECM (0x7A)
    if (discovered.length === 0 && allowKLineFallback && !this.abortRequested) {
      onProgress?.({
        phase: 'sweeping_kline',
        currentIndex: 1,
        totalTargets: 1,
        currentLabel: 'Sin módulos CAN — probando K-Line KWP2000 (ATSP5 / 0x7A)...',
        currentTxId: 'KWP:7A',
        currentRxId: 'KWP:F1',
        foundCount: 0,
      });
      const klineMod = await this.probeKLineEcm();
      if (klineMod) {
        if (klineMod.vin) bestVin = klineMod.vin.slice(0, 17);
        ecmPart = klineMod.partNumber;
        ecmSupplier = klineMod.supplier;
        ecmSoftware = klineMod.softwareVersion;
        discovered.push(klineMod);
      }
    }

    const decodedVin = bestVin ? defaultWmiRouter.resolve(bestVin) : null;
    const model = inferRenaultModelCode(decodedVin, ecmPart, ecmSupplier, ecmSoftware);

    // Refine 7E0 ECM definition match once model is known (X62 -> Master III M9T, X70 -> Master II EDC16C36)
    const idx7e0 = discovered.findIndex((m) => m.txId === '7E0');
    if (idx7e0 >= 0) {
      const targetEcmId =
        model.code === 'X62'
          ? 'Injection_Master3_M9T'
          : model.code === 'X70'
          ? 'Injection_EDC16C36_Master2'
          : null;
      if (targetEcmId) {
        const refinedDef = RENAULT_DACIA_DB.ecus.find((e) => e.id === targetEcmId);
        if (refinedDef) {
          discovered[idx7e0] = {
            ...discovered[idx7e0],
            ecuDefinition: refinedDef,
            isDynamicDiscovery: false,
          };
        }
      }
    }

    const vehicle: VehicleDetectionResult = {
      vin: bestVin,
      decodedVin,
      detectedModelCode: model.code,
      detectedModelName: model.name,
      detectedViaProtocol: discovered[0]?.protocolUsed ?? null,
      sourceEcuTxId: discovered[0]?.txId ?? null,
      ecmPartNumber: ecmPart,
      ecmSupplier,
      ecmSoftware,
    };

    onProgress?.({
      phase: this.abortRequested ? 'aborted' : 'done',
      currentIndex: scannedCount,
      totalTargets: targets.length,
      currentLabel: this.abortRequested
        ? `Barrido detenido (${discovered.length} módulos encontrados)`
        : `Barrido finalizado: ${discovered.length} módulos activos${model.name ? ` · ${model.name}` : ''}`,
      foundCount: discovered.length,
    });

    return {
      vehicle,
      discovered,
      scannedCount,
      aborted: this.abortRequested,
    };
  }

  private async probeCanAddress(target: CanAddressProbeTarget): Promise<DiscoveredModule | null> {
    try {
      await this.uds.selectEcu(target.txId, target.rxId, target.defaultName);

      // Probe presence: try UDS Default (10 01), KWP/Nissan Default (10 81 — Alaskan H60A), and Renault (10 C0).
      // Any positive response OR any UDS/KWP Negative Response (0x7F) proves a real ECU is listening!
      let alive = false;
      const isCoreRenaultAddr = [
        '7E0', '745', '743', '740', '752', '746', '742', '7E1', '7E4', '744', '748', '74D', '747',
      ].includes(target.txId);
      const probePayloads = isCoreRenaultAddr ? ['1001', '10C0', '1081'] : ['1001', '1081'];
      for (const payload of probePayloads) {
        try {
          await this.uds.sendService(payload, 1500, 1);
          alive = true;
          break;
        } catch (err) {
          if (err instanceof UdsNegativeResponseError) {
            alive = true;
            break;
          }
        }
      }

      if (!alive) {
        return null;
      }

      const vinRes = await this.uds
        .readVinMultiProtocol({ tryObd2Mode09: target.txId === '7E0' })
        .catch(() => null);
      const idRes = await this.uds
        .readEcuIdentification()
        .catch((): EcuIdentificationResult => ({}));
      const dtcs = await this.uds.readDtcByStatusMask(0xff).catch(() => []);

      const { ecuDefinition, isDynamicDiscovery } = this.matchOrCreateDefinition(
        target,
        idRes.partNumber,
        idRes.supplier,
        idRes.softwareVersion
      );

      return {
        ecuDefinition,
        txId: target.txId,
        rxId: target.rxId,
        online: true,
        isDynamicDiscovery,
        protocolUsed: 'CAN_500K',
        vin: vinRes?.vin,
        partNumber: idRes.partNumber,
        softwareVersion: idRes.softwareVersion,
        supplier: idRes.supplier,
        dtcCount: dtcs.length,
        dtcs,
      };
    } catch {
      return null;
    }
  }

  private async probeKLineEcm(): Promise<DiscoveredModule | null> {
    try {
      await this.uds.selectKwp2000Ecu('7A', 'ECM K-Line KWP2000');
      const partRes = await this.uds.readDataByIdentifier('F187').catch(() => null);
      const vinRes = await this.uds.readDataByIdentifier('F190').catch(() => null);
      const swRes = await this.uds.readDataByIdentifier('F195').catch(() => null);
      const supRes = await this.uds.readDataByIdentifier('F18A').catch(() => null);
      if (!partRes && !vinRes) return null;

      const dtcs = await this.uds.readDtcByStatusMask(0xff).catch(() => []);
      const masterDef = RENAULT_DACIA_DB.ecus.find((e) => e.id === 'Injection_EDC16C36_Master2');

      const ecuDefinition: EcuDefinition = masterDef ?? {
        id: 'KWP2000_ECM_7A',
        ddtName: 'KWP2000_ECM_0x7A',
        displayName: 'Inyección ECM (K-Line KWP2000)',
        domain: 'Powertrain',
        protocol: 'KWP2000_KLINE',
        txId: '7E0',
        rxId: '7E8',
        models: ['X70'],
        defaultSession: '03',
        securityLevel: '01',
        dids: [
          { did: 'F190', name: 'VIN del Vehículo', dataType: 'ascii', bytes: 17, writable: false },
          { did: 'F187', name: 'Número de Parte', dataType: 'ascii', bytes: 10, writable: false },
          { did: 'F195', name: 'Versión Software', dataType: 'ascii', bytes: 14, writable: false },
        ],
        routines: [],
      };

      return {
        ecuDefinition,
        txId: '7E0',
        rxId: '7E8',
        online: true,
        isDynamicDiscovery: !masterDef,
        protocolUsed: 'KWP2000_KLINE',
        vin: vinRes?.ascii,
        partNumber: partRes?.ascii,
        softwareVersion: swRes?.ascii,
        supplier: supRes?.ascii,
        dtcCount: dtcs.length,
        dtcs,
      };
    } catch {
      return null;
    }
  }

  private matchOrCreateDefinition(
    target: CanAddressProbeTarget,
    partNumber?: string,
    supplier?: string,
    softwareVersion?: string
  ): { ecuDefinition: EcuDefinition; isDynamicDiscovery: boolean } {
    const candidates = RENAULT_DACIA_DB.ecus.filter((e) => e.txId.toUpperCase() === target.txId);

    if (candidates.length === 1) {
      return { ecuDefinition: candidates[0], isDynamicDiscovery: false };
    }

    if (candidates.length > 1) {
      const hint = `${partNumber ?? ''} ${supplier ?? ''} ${softwareVersion ?? ''}`.toUpperCase();
      if (/EDC17|SID309|SID321|M9T|X62|0281017|0281018|0281019|028103/.test(hint)) {
        const master3 = candidates.find((c) => c.id === 'Injection_Master3_M9T');
        if (master3) return { ecuDefinition: master3, isDynamicDiscovery: false };
      }
      if (/EDC16|EDC15|8200635663|G9U/.test(hint)) {
        const master2 = candidates.find((c) => c.id === 'Injection_EDC16C36_Master2');
        if (master2) return { ecuDefinition: master2, isDynamicDiscovery: false };
      }
      return { ecuDefinition: candidates[0], isDynamicDiscovery: false };
    }

    // Dynamically synthesize an inspectable ECU definition for newly discovered addresses!
    const dynamicDef: EcuDefinition = {
      id: `DISCOVERED_${target.txId}`,
      ddtName: `AUTO_DISCOVERED_${target.txId}_${target.rxId}`,
      displayName: target.defaultName,
      domain: target.domain,
      protocol: 'UDS_CAN_500K',
      txId: target.txId,
      rxId: target.rxId,
      models: ['XJD', 'H79', 'X52', 'X62', 'X70', 'X82', 'D23', 'X95'],
      defaultSession: '03',
      securityLevel: '01',
      dids: [
        { did: 'F190', name: 'VIN del Vehículo', dataType: 'ascii', bytes: 17, writable: false },
        { did: 'F187', name: 'Número de Parte Hardware', dataType: 'ascii', bytes: 10, writable: false },
        { did: 'F195', name: 'Versión de Software ECU', dataType: 'ascii', bytes: 14, writable: false },
        { did: 'F18A', name: 'Proveedor de Sistema', dataType: 'ascii', bytes: 12, writable: false },
      ],
      routines: [],
    };

    return { ecuDefinition: dynamicDef, isDynamicDiscovery: true };
  }
}
