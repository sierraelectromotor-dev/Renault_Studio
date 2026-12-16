/**
 * Cross-Platform ECU Backup Persistence Adapter (IBackupStorage).
 *
 * - On Android (Capacitor): Saves `.json` metadata + `.bin` raw dump directly to
 *   `Documents/RenaultStudio/Backups/` using `@capacitor/filesystem`.
 * - On Windows / Desktop Browser: Supports direct writing into a user-selected local
 *   folder via the File System Access API (`window.showDirectoryPicker`), AND keeps
 *   an instant local index in `localStorage` so backups are immediately visible &
 *   downloadable as `.json` / `.bin` without friction.
 */

import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import {
  bytesToHex,
  hexToBytes,
  type BackupPersistenceResult,
  type EcuBackupRecord,
  type IBackupStorage,
} from '@renault-studio/core-uds';

interface FileSystemWritable {
  write(data: string | Uint8Array | Blob): Promise<void>;
  close(): Promise<void>;
}

interface FileSystemFileHandleLike {
  createWritable(): Promise<FileSystemWritable>;
}

interface FileSystemDirectoryHandleLike {
  readonly name: string;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileSystemFileHandleLike>;
}

const LOCAL_INDEX_KEY = 'renault_studio_backups_v1';
const ANDROID_BACKUP_DIR = 'RenaultStudio/Backups';

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export class PlatformBackupStorage implements IBackupStorage {
  private desktopDirHandle: FileSystemDirectoryHandleLike | null = null;
  private memoryFallback = new Map<string, { record: EcuBackupRecord; binHex: string }>();

  get storageName(): string {
    if (Capacitor.isNativePlatform()) {
      return `Android Filesystem (Documents/${ANDROID_BACKUP_DIR})`;
    }
    if (this.desktopDirHandle) {
      return `Carpeta Local PC (${this.desktopDirHandle.name})`;
    }
    return 'Almacenamiento Local Navegador + Descarga .json/.bin';
  }

  /** Prompts user on Windows/Desktop to select a local folder for automatic backup mirroring */
  async selectDesktopBackupFolder(): Promise<string | null> {
    const picker = (
      window as unknown as {
        showDirectoryPicker?: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandleLike>;
      }
    ).showDirectoryPicker;

    if (!picker) {
      throw new Error(
        'File System Access API no soportada en este navegador. Use Chrome/Edge en Windows o descargue los respaldos manualmente.'
      );
    }

    const handle = await picker({ mode: 'readwrite' });
    this.desktopDirHandle = handle;
    return handle.name;
  }

  getSelectedFolderName(): string | null {
    return this.desktopDirHandle?.name ?? null;
  }

  private readLocalIndex(): EcuBackupRecord[] {
    try {
      const raw = localStorage.getItem(LOCAL_INDEX_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as EcuBackupRecord[]) : [];
    } catch {
      return Array.from(this.memoryFallback.values()).map((v) => v.record);
    }
  }

  private writeLocalIndex(records: EcuBackupRecord[]): void {
    try {
      localStorage.setItem(LOCAL_INDEX_KEY, JSON.stringify(records.slice(0, 50)));
    } catch {
      // Fallback to in-memory map if quota exceeded
    }
  }

  async saveBackup(record: EcuBackupRecord, binaryData: Uint8Array): Promise<BackupPersistenceResult> {
    const jsonString = JSON.stringify(record, null, 2);
    let jsonLocation = `local://${record.jsonFileName}`;
    let binLocation = `local://${record.binFileName}`;

    // 1. Android Capacitor Native Filesystem
    if (Capacitor.isNativePlatform()) {
      await Filesystem.mkdir({
        path: ANDROID_BACKUP_DIR,
        directory: Directory.Documents,
        recursive: true,
      }).catch(() => undefined);

      const jsonPath = `${ANDROID_BACKUP_DIR}/${record.jsonFileName}`;
      const binPath = `${ANDROID_BACKUP_DIR}/${record.binFileName}`;

      const jsonRes = await Filesystem.writeFile({
        path: jsonPath,
        data: jsonString,
        directory: Directory.Documents,
        encoding: Encoding.UTF8,
      });

      const binRes = await Filesystem.writeFile({
        path: binPath,
        data: uint8ToBase64(binaryData),
        directory: Directory.Documents,
      });

      jsonLocation = jsonRes.uri || `Documents/${jsonPath}`;
      binLocation = binRes.uri || `Documents/${binPath}`;
    } else if (this.desktopDirHandle) {
      // 2. Windows / Desktop File System Access API
      const jsonFile = await this.desktopDirHandle.getFileHandle(record.jsonFileName, { create: true });
      const jsonWriter = await jsonFile.createWritable();
      await jsonWriter.write(jsonString);
      await jsonWriter.close();

      const binFile = await this.desktopDirHandle.getFileHandle(record.binFileName, { create: true });
      const binWriter = await binFile.createWritable();
      await binWriter.write(binaryData);
      await binWriter.close();

      jsonLocation = `${this.desktopDirHandle.name}/${record.jsonFileName}`;
      binLocation = `${this.desktopDirHandle.name}/${record.binFileName}`;
    }

    // 3. Always update fast UI index
    const persistedRecord: EcuBackupRecord = { ...record, storageLocation: jsonLocation };
    this.memoryFallback.set(record.id, { record: persistedRecord, binHex: bytesToHex(binaryData) });
    const existing = this.readLocalIndex().filter((r) => r.id !== record.id);
    this.writeLocalIndex([persistedRecord, ...existing]);

    return { jsonLocation, binLocation };
  }

  async listBackups(): Promise<EcuBackupRecord[]> {
    return this.readLocalIndex().sort((a, b) => b.createdAtIso.localeCompare(a.createdAtIso));
  }

  async loadBackupBinary(id: string): Promise<Uint8Array | null> {
    const inMem = this.memoryFallback.get(id);
    if (inMem) {
      return hexToBytes(inMem.binHex);
    }

    const index = this.readLocalIndex();
    const record = index.find((r) => r.id === id);
    if (!record) return null;

    if (Capacitor.isNativePlatform()) {
      try {
        const res = await Filesystem.readFile({
          path: `${ANDROID_BACKUP_DIR}/${record.binFileName}`,
          directory: Directory.Documents,
        });
        if (typeof res.data === 'string') {
          return base64ToUint8(res.data);
        }
      } catch {
        // Fall back to embedded hex
      }
    }

    return record.rawDumpHex ? hexToBytes(record.rawDumpHex) : null;
  }

  async deleteBackup(id: string): Promise<void> {
    this.memoryFallback.delete(id);
    const updated = this.readLocalIndex().filter((r) => r.id !== id);
    this.writeLocalIndex(updated);
  }
}

/** Utility to trigger browser download of a backup (.json or .bin) on PC/Web */
export function downloadBackupFile(fileName: string, content: string | Uint8Array, mimeType: string): void {
  const blobPart: BlobPart =
    typeof content === 'string'
      ? content
      : new Uint8Array(content.buffer, content.byteOffset, content.byteLength) as unknown as BlobPart;
  const blob = new Blob([blobPart], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
