/**
 * Vite Dev Server Plugin: Local C:\DDT2000data Bridge.
 *
 * Indexes all Renault/Dacia DDT2000 ECU XMLs in C:\DDT2000data\ecus (reading only the first
 * 16 KB header of each file for sub-second startup) and serves parsed native Renault
 * live data parameters + DTC dictionaries to Renault Studio on demand.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';
import {
  matchDdtIndexEntries,
  parseDdt2000EcuXml,
  parseDdt2000Header,
  type DdtEcuDatabase,
  type DdtIndexEntry,
} from '../../packages/core-uds/ddt2000_parser';

function resolveEcusDirectory(): string | null {
  const candidates = [
    process.env.DDT2000_DATA_DIR ? path.join(process.env.DDT2000_DATA_DIR, 'ecus') : null,
    process.env.DDT2000_DATA_DIR ?? null,
    'C:\\DDT2000data\\ecus',
    'D:\\DDT2000data\\ecus',
  ].filter(Boolean) as string[];

  for (const dir of candidates) {
    try {
      if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
        const hasXml = fs.readdirSync(dir).some((f) => f.toLowerCase().endsWith('.xml'));
        if (hasXml) return dir;
      }
    } catch {
      // Ignore inaccessible dirs
    }
  }
  return null;
}

function readHeaderSlice(filePath: string, maxBytes = 18000): string {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(maxBytes);
    const bytesRead = fs.readSync(fd, buf, 0, maxBytes, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

export function ddt2000LocalPlugin(): Plugin {
  let cachedDir: string | null | undefined;
  let cachedIndex: DdtIndexEntry[] | null = null;
  const parsedCache = new Map<string, DdtEcuDatabase>();

  const ensureIndex = (): { dir: string | null; entries: DdtIndexEntry[] } => {
    if (cachedDir === undefined) {
      cachedDir = resolveEcusDirectory();
    }
    if (!cachedDir) {
      return { dir: null, entries: [] };
    }
    if (!cachedIndex) {
      const files = fs
        .readdirSync(cachedDir)
        .filter((f) => f.toLowerCase().endsWith('.xml'));
      const list: DdtIndexEntry[] = [];
      for (const file of files) {
        try {
          const head = readHeaderSlice(path.join(cachedDir, file));
          list.push(parseDdt2000Header(head, file));
        } catch {
          // Skip unreadable XML
        }
      }
      cachedIndex = list;
    }
    return { dir: cachedDir, entries: cachedIndex };
  };

  return {
    name: 'renault-studio-ddt2000-bridge',
    configureServer(server) {
      server.middlewares.use('/api/ddt', (req, res, next) => {
        if (req.method !== 'GET') {
          next();
          return;
        }

        const url = new URL(req.url || '/', 'http://localhost');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');

        try {
          if (url.pathname === '/status') {
            const { dir, entries } = ensureIndex();
            res.end(
              JSON.stringify({
                available: Boolean(dir),
                ecusDir: dir,
                totalEcus: entries.length,
              })
            );
            return;
          }

          if (url.pathname === '/match') {
            const { dir, entries } = ensureIndex();
            if (!dir) {
              res.end(JSON.stringify({ available: false, totalEcus: 0, matches: [] }));
              return;
            }

            const q = url.searchParams.get('q')?.trim().toLowerCase();
            if (q) {
              const filtered = entries
                .filter(
                  (e) =>
                    e.fileName.toLowerCase().includes(q) ||
                    e.targetName.toLowerCase().includes(q) ||
                    e.functionName.toLowerCase().includes(q) ||
                    e.projects.some((p) => p.toLowerCase().includes(q))
                )
                .slice(0, 30)
                .map((entry) => ({
                  entry,
                  score: 50,
                  matchReason: `${entry.functionName}${entry.txId ? ` (${entry.txId}/${entry.rxId})` : ''}`,
                }));
              res.end(JSON.stringify({ available: true, totalEcus: entries.length, matches: filtered }));
              return;
            }

            const matches = matchDdtIndexEntries(
              entries,
              {
                txId: url.searchParams.get('txId') ?? undefined,
                rxId: url.searchParams.get('rxId') ?? undefined,
                supplier: url.searchParams.get('supplier') ?? undefined,
                soft: url.searchParams.get('soft') ?? undefined,
                version: url.searchParams.get('version') ?? undefined,
                diagVersion: url.searchParams.get('diagVersion') ?? undefined,
                project: url.searchParams.get('project') ?? undefined,
              },
              25
            );
            res.end(JSON.stringify({ available: true, totalEcus: entries.length, matches }));
            return;
          }

          if (url.pathname === '/ecu') {
            const { dir } = ensureIndex();
            const rawFile = url.searchParams.get('file');
            if (!dir || !rawFile) {
              res.statusCode = 400;
              res.end(JSON.stringify({ error: 'Falta parámetro file o base DDT2000 no disponible.' }));
              return;
            }
            // Strict basename check to prevent path traversal
            const safeName = path.basename(rawFile);
            const fullPath = path.join(dir, safeName);
            if (!fs.existsSync(fullPath)) {
              res.statusCode = 404;
              res.end(JSON.stringify({ error: `Archivo ECU no encontrado: ${safeName}` }));
              return;
            }

            let parsed = parsedCache.get(safeName);
            if (!parsed) {
              const content = fs.readFileSync(fullPath, 'utf8');
              parsed = parseDdt2000EcuXml(content, safeName);
              if (parsedCache.size >= 8) {
                const oldestKey = parsedCache.keys().next().value;
                if (oldestKey) parsedCache.delete(oldestKey);
              }
              parsedCache.set(safeName, parsed);
            }

            res.end(JSON.stringify(parsed));
            return;
          }

          res.statusCode = 404;
          res.end(JSON.stringify({ error: 'Endpoint DDT2000 no encontrado.' }));
        } catch (err) {
          res.statusCode = 500;
          res.end(
            JSON.stringify({
              error: err instanceof Error ? err.message : String(err),
            })
          );
        }
      });
    },
  };
}
