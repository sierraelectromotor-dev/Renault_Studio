/**
 * Lightweight IndexedDB offline cache for user-imported DDT2000 ECU databases.
 * Allows Android APK and standalone PCs (without C:\DDT2000data) to remember
 * imported .xml definitions across reloads.
 */

import type { DdtEcuDatabase } from '@renault-studio/core-uds';

const DB_NAME = 'renault_studio_ddt_cache_v1';
const STORE_NAME = 'ecus';

interface CachedDdtEntry {
  cacheKey: string;
  fileName: string;
  ecuId: string;
  savedAt: number;
  db: DdtEcuDatabase;
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'cacheKey' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveOfflineDdtDb(ecuId: string, dbData: DdtEcuDatabase): Promise<void> {
  const db = await openDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const entry: CachedDdtEntry = {
        cacheKey: ecuId,
        fileName: dbData.fileName,
        ecuId,
        savedAt: Date.now(),
        db: dbData,
      };
      tx.objectStore(STORE_NAME).put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function loadOfflineDdtDb(ecuId: string): Promise<DdtEcuDatabase | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(ecuId);
      req.onsuccess = () => {
        const res = req.result as CachedDdtEntry | undefined;
        resolve(res?.db ?? null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}
