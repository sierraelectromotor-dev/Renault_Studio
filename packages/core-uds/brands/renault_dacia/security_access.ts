/**
 * Modular Security Access (UDS Service 0x27 Seed & Key) Architecture for Renault / Dacia.
 *
 * Supports:
 * - Standard 27 01/02 (Level 1 Extended/Calibration), 27 03/04 (Level 2), 27 11/12 (Supplier)
 * - Pluggable key calculation providers:
 *   1. Built-in Bench Simulator provider (matches BenchSimulatorTransport deterministically)
 *   2. Custom/OEM Plugin provider registration (for workshop-licensed external algorithms or WASM/DLL bridges)
 *   3. Manual/External Seed-Key callback (allows a technician to enter a dealer/token key if needed)
 *
 * Also includes typed helpers for DDT4ALL/EcuTweaker ECU definitions decoding.
 */

import { UdsEngine } from '../../uds_engine';
import { computeBenchSecurityKey } from '../../bench_simulator';
import ecuDefinitionsJson from './ecu_definitions.json';

export interface DidDefinition {
  did: string;
  name: string;
  dataType: 'ascii' | 'uint8' | 'uint16' | 'boolean' | 'enum' | 'hex';
  bytes: number;
  scale?: number;
  offset?: number;
  unit?: string;
  writable: boolean;
  enumMap?: Record<string, string>;
  category?: string;
}

export interface RoutineDefinition {
  id: string;
  name: string;
  requiresSecurity: boolean;
  minBatteryVolts: number;
}

export interface EcuDefinition {
  id: string;
  ddtName: string;
  displayName: string;
  domain: string;
  protocol: string;
  txId: string;
  rxId: string;
  models: string[];
  defaultSession: string;
  securityLevel: string;
  dids: DidDefinition[];
  routines: RoutineDefinition[];
}

export interface RenaultDaciaDatabase {
  schema: string;
  brandPackage: string;
  supportedVehicles: Array<{ code: string; name: string; years: string; canBaud: number }>;
  ecus: EcuDefinition[];
}

export const RENAULT_DACIA_DB: RenaultDaciaDatabase = ecuDefinitionsJson as RenaultDaciaDatabase;

export function getEcuDefinition(ecuIdOrTxId: string): EcuDefinition | undefined {
  const key = ecuIdOrTxId.trim().toUpperCase();
  return RENAULT_DACIA_DB.ecus.find(
    (e) => e.id.toUpperCase() === key || e.txId.toUpperCase() === key
  );
}

/** Decodes a raw DID hex payload into a human-friendly value based on ecu_definitions.json */
export function decodeDidValue(def: DidDefinition, rawHex: string): string {
  const clean = rawHex.replace(/\s+/g, '').toUpperCase();
  switch (def.dataType) {
    case 'ascii': {
      let out = '';
      for (let i = 0; i + 2 <= clean.length; i += 2) {
        const code = parseInt(clean.slice(i, i + 2), 16);
        if (code >= 0x20 && code <= 0x7e) out += String.fromCharCode(code);
      }
      return out.trim() || clean;
    }
    case 'boolean': {
      const v = parseInt(clean.slice(0, 2), 16);
      return v ? 'ACTIVO (ON)' : 'INACTIVO (OFF)';
    }
    case 'enum': {
      const byteHex = clean.slice(0, 2);
      return def.enumMap?.[byteHex] ?? `0x${byteHex}`;
    }
    case 'uint8':
    case 'uint16': {
      const rawNum = parseInt(clean, 16);
      if (Number.isNaN(rawNum)) return clean;
      const scaled = rawNum * (def.scale ?? 1) + (def.offset ?? 0);
      const formatted = Number.isInteger(scaled) ? scaled.toString() : scaled.toFixed(1);
      return def.unit ? `${formatted} ${def.unit}` : formatted;
    }
    case 'hex':
    default:
      return clean;
  }
}

export interface SeedKeyRequest {
  ecuId: string;
  txId: string;
  level: number;
  seedHex: string;
}

export interface ISecurityKeyProvider {
  readonly id: string;
  readonly name: string;
  supports(req: SeedKeyRequest): boolean;
  computeKey(req: SeedKeyRequest): Promise<string>;
}

/**
 * Default Bench & Open Development Seed-Key Provider.
 * Used seamlessly with BenchSimulatorTransport and unit tests.
 */
export class BenchSeedKeyProvider implements ISecurityKeyProvider {
  readonly id = 'renault_dacia_bench';
  readonly name = 'Proveedor Seed & Key (Modo Banco / Simulación)';

  supports(_req: SeedKeyRequest): boolean {
    return true;
  }

  async computeKey(req: SeedKeyRequest): Promise<string> {
    return computeBenchSecurityKey(req.seedHex, req.txId, req.level);
  }
}

/**
 * Modular SecurityAccessRegistry allowing workshops to register custom/OEM/external
 * Seed & Key algorithms (e.g., per-ECU LFSR/CRC/XOR plugins or dealer token resolvers)
 * while maintaining strict protocol handling for UDS 0x27.
 */
export class SecurityAccessManager {
  private providers: ISecurityKeyProvider[] = [];

  constructor() {
    this.providers.push(new BenchSeedKeyProvider());
  }

  /** Registers a higher-priority Seed & Key algorithm provider (prepended before fallback) */
  registerProvider(provider: ISecurityKeyProvider): void {
    this.providers = [provider, ...this.providers.filter((p) => p.id !== provider.id)];
  }

  listProviders(): ISecurityKeyProvider[] {
    return [...this.providers];
  }

  /**
   * Executes the full UDS 0x27 Seed & Key handshake against the active ECU:
   * 1. Sends `27 <level>` (odd) -> receives `67 <level> <seed>`
   * 2. If seed is all zeroes (00000000), ECU is already unlocked per ISO 14229-1!
   * 3. Computes key via registered provider (or manual override)
   * 4. Sends `27 <level + 1> <key>` -> validates `67 <level + 1>`
   */
  async unlockEcu(
    uds: UdsEngine,
    ecuId: string,
    txId: string,
    level = 0x01,
    manualKeyOverride?: string
  ): Promise<{ seedHex: string; keyHex: string; alreadyUnlocked: boolean; providerUsed: string }> {
    const seedHex = await uds.securityAccessRequestSeed(level);

    // Per ISO 14229-1, an all-zero seed indicates the security level is already unlocked
    if (/^0+$/.test(seedHex)) {
      return {
        seedHex,
        keyHex: '',
        alreadyUnlocked: true,
        providerUsed: 'already-unlocked',
      };
    }

    let keyHex: string;
    let providerUsed = 'manual-override';

    if (manualKeyOverride && manualKeyOverride.trim().length > 0) {
      keyHex = manualKeyOverride.replace(/\s+/g, '').toUpperCase();
    } else {
      const req: SeedKeyRequest = { ecuId, txId, level, seedHex };
      const provider = this.providers.find((p) => p.supports(req));
      if (!provider) {
        throw new Error(
          `No hay proveedor Seed & Key registrado para ${ecuId} (TX ${txId}, nivel 0x${level.toString(16)}).`
        );
      }
      keyHex = await provider.computeKey(req);
      providerUsed = provider.id;
    }

    await uds.securityAccessSendKey(level + 1, keyHex);

    return {
      seedHex,
      keyHex,
      alreadyUnlocked: false,
      providerUsed,
    };
  }
}

export const defaultSecurityAccessManager = new SecurityAccessManager();
