/**
 * Platform-agnostic Backup Manager.
 *
 * Enforces mandatory automatic ECU snapshot creation (.json metadata + .bin binary payload)
 * BEFORE any write operation (2E WriteDataByIdentifier, 31 RoutineControl destructive routines,
 * EPS virginization, Airbag crash reset, Injector IMA coding, Cluster/UCH coding).
 */

export interface DidSnapshotEntry {
  did: string;
  name: string;
  rawHex: string;
  decodedValue?: string | number | boolean;
}

export interface EcuBackupRecord {
  /** Unique backup ID: e.g. BKP_VF1HJD20161234567_EPS_20261215_200512 */
  id: string;
  schemaVersion: '1.0';
  createdAtIso: string;
  vin: string;
  brandPackage: string;
  ecuId: string;
  ecuName: string;
  txId: string;
  rxId: string;
  operationReason: string;
  /** Individual DIDs captured prior to write */
  dids: DidSnapshotEntry[];
  /** Optional raw binary memory / concatenated DID dump encoded as uppercase hex */
  rawDumpHex: string;
  /** CRC32 integrity checksum of the binary payload */
  crc32: string;
  /** Suggested filenames for .json and .bin persistence */
  jsonFileName: string;
  binFileName: string;
  /** Platform path or URI where the backup was persisted */
  storageLocation?: string;
}

export interface BackupPersistenceResult {
  jsonLocation: string;
  binLocation: string;
}

/**
 * Storage adapter implemented per platform:
 * - Windows/Desktop: File System Access API + local fallback
 * - Android Capacitor: @capacitor/filesystem (Documents/RenaultStudio/Backups)
 * - Tests / Headless: InMemoryBackupStorage
 */
export interface IBackupStorage {
  readonly storageName: string;
  saveBackup(record: EcuBackupRecord, binaryData: Uint8Array): Promise<BackupPersistenceResult>;
  listBackups(): Promise<EcuBackupRecord[]>;
  loadBackupBinary(id: string): Promise<Uint8Array | null>;
  deleteBackup?(id: string): Promise<void>;
}

/** Compute standard IEEE 802.3 CRC32 for binary dump integrity verification */
export function computeCrc32(bytes: Uint8Array): string {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit++) {
      const mask = -(crc & 1);
      crc = (crc >>> 1) ^ (0xedb88320 & mask);
    }
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/[^0-9A-Fa-f]/g, '');
  const len = Math.floor(clean.length / 2);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

/**
 * Packs a list of DID snapshots into a structured binary .bin image:
 * Header: "RSB1" (4 bytes) + DID count (2 bytes)
 * Per DID: DID Hi (1B) + DID Lo (1B) + Length (2B BE) + Payload (N bytes)
 */
export function encodeBackupBinary(dids: DidSnapshotEntry[]): Uint8Array {
  const magic = [0x52, 0x53, 0x42, 0x31]; // "RSB1" Renault Studio Backup v1
  const chunks: Uint8Array[] = [];
  let totalPayloadLen = 6;

  for (const entry of dids) {
    const didBytes = hexToBytes(entry.did.padStart(4, '0'));
    const dataBytes = hexToBytes(entry.rawHex);
    const block = new Uint8Array(4 + dataBytes.length);
    block[0] = didBytes[0] ?? 0;
    block[1] = didBytes[1] ?? 0;
    block[2] = (dataBytes.length >> 8) & 0xff;
    block[3] = dataBytes.length & 0xff;
    block.set(dataBytes, 4);
    chunks.push(block);
    totalPayloadLen += block.length;
  }

  const out = new Uint8Array(totalPayloadLen);
  out.set(magic, 0);
  out[4] = (dids.length >> 8) & 0xff;
  out[5] = dids.length & 0xff;

  let offset = 6;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/** Default in-memory backup storage used in tests or before platform adapter mounts */
export class InMemoryBackupStorage implements IBackupStorage {
  readonly storageName = 'InMemoryBackupStorage';
  private records = new Map<string, EcuBackupRecord>();
  private binaries = new Map<string, Uint8Array>();

  async saveBackup(record: EcuBackupRecord, binaryData: Uint8Array): Promise<BackupPersistenceResult> {
    this.records.set(record.id, { ...record, storageLocation: `memory://${record.jsonFileName}` });
    this.binaries.set(record.id, new Uint8Array(binaryData));
    return {
      jsonLocation: `memory://${record.jsonFileName}`,
      binLocation: `memory://${record.binFileName}`,
    };
  }

  async listBackups(): Promise<EcuBackupRecord[]> {
    return Array.from(this.records.values()).sort((a, b) =>
      b.createdAtIso.localeCompare(a.createdAtIso)
    );
  }

  async loadBackupBinary(id: string): Promise<Uint8Array | null> {
    const data = this.binaries.get(id);
    return data ? new Uint8Array(data) : null;
  }

  async deleteBackup(id: string): Promise<void> {
    this.records.delete(id);
    this.binaries.delete(id);
  }
}

export interface CreateBackupParams {
  vin: string;
  brandPackage: string;
  ecuId: string;
  ecuName: string;
  txId: string;
  rxId: string;
  operationReason: string;
  dids: DidSnapshotEntry[];
  extraRawBinary?: Uint8Array;
}

export class BackupManager {
  private storage: IBackupStorage;
  private listeners = new Set<(record: EcuBackupRecord) => void>();

  constructor(storage: IBackupStorage = new InMemoryBackupStorage()) {
    this.storage = storage;
  }

  setStorage(storage: IBackupStorage): void {
    this.storage = storage;
  }

  getStorageName(): string {
    return this.storage.storageName;
  }

  onBackupCreated(listener: (record: EcuBackupRecord) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async createMandatoryBackup(params: CreateBackupParams): Promise<EcuBackupRecord> {
    const now = new Date();
    const stamp = now
      .toISOString()
      .replace(/[-:]/g, '')
      .replace('T', '_')
      .slice(0, 15);
    const safeVin = (params.vin || 'UNKNOWNVIN').replace(/[^A-Z0-9]/gi, '').slice(0, 17);
    const safeEcu = params.ecuId.replace(/[^A-Z0-9_-]/gi, '').slice(0, 24);
    const id = `BKP_${safeVin}_${safeEcu}_${stamp}`;

    const binData = params.extraRawBinary ?? encodeBackupBinary(params.dids);
    const crc32 = computeCrc32(binData);
    const jsonFileName = `${id}.json`;
    const binFileName = `${id}.bin`;

    const record: EcuBackupRecord = {
      id,
      schemaVersion: '1.0',
      createdAtIso: now.toISOString(),
      vin: safeVin,
      brandPackage: params.brandPackage,
      ecuId: params.ecuId,
      ecuName: params.ecuName,
      txId: params.txId,
      rxId: params.rxId,
      operationReason: params.operationReason,
      dids: params.dids,
      rawDumpHex: bytesToHex(binData),
      crc32,
      jsonFileName,
      binFileName,
    };

    const result = await this.storage.saveBackup(record, binData);
    const persisted: EcuBackupRecord = {
      ...record,
      storageLocation: result.jsonLocation,
    };

    for (const listener of this.listeners) {
      listener(persisted);
    }
    return persisted;
  }

  async listBackups(): Promise<EcuBackupRecord[]> {
    return this.storage.listBackups();
  }

  async loadBackupBinary(id: string): Promise<Uint8Array | null> {
    return this.storage.loadBackupBinary(id);
  }
}
