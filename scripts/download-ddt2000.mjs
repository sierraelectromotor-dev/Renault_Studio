#!/usr/bin/env node
/**
 * Descargador e instalador automático de la base de datos DDT2000data (~339 MB)
 * para Renault Studio (By Sierra Electromotor).
 *
 * - Se ejecuta automáticamente en `npm install` (postinstall) y también manualmente con:
 *     npm run ddt:download
 * - Omite la descarga instantáneamente si ya existe `C:\DDT2000data\ecus`, `D:\DDT2000data\ecus`,
 *   `<repo>/DDT2000data/ecus` o `DDT2000_DATA_DIR`.
 * - Para omitir en CI o entornos sin red: `SKIP_DDT2000_DOWNLOAD=1 npm install`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const FILE_ID = '1gkH252wx66UCR--M3W9KnP3fyYgiXbAi';
const SHARE_URL = `https://drive.google.com/file/d/${FILE_ID}/view?usp=sharing`;
const DIRECT_URL = `https://drive.usercontent.google.com/download?id=${FILE_ID}&export=download&confirm=t`;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const isPostinstall = process.argv.includes('--postinstall');
const force = process.argv.includes('--force');

function countXmlFiles(dirPath) {
  try {
    if (!fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) return 0;
    return fs.readdirSync(dirPath).filter((f) => f.toLowerCase().endsWith('.xml')).length;
  } catch {
    return 0;
  }
}

function findExistingEcusDir() {
  const candidates = [
    process.env.DDT2000_DATA_DIR ? path.join(process.env.DDT2000_DATA_DIR, 'ecus') : null,
    process.env.DDT2000_DATA_DIR ?? null,
    ...(process.platform === 'win32' ? ['C:\\DDT2000data\\ecus', 'D:\\DDT2000data\\ecus'] : []),
    path.join(repoRoot, 'DDT2000data', 'ecus'),
  ].filter(Boolean);

  for (const dir of candidates) {
    const count = countXmlFiles(dir);
    if (count > 0) {
      return { dir, count };
    }
  }
  return null;
}

function canWriteDir(targetDir) {
  try {
    fs.mkdirSync(targetDir, { recursive: true });
    const probe = path.join(targetDir, `.rs_write_test_${Date.now()}`);
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function resolveInstallRoot() {
  if (process.env.DDT2000_DATA_DIR) {
    return path.resolve(process.env.DDT2000_DATA_DIR);
  }
  if (process.platform === 'win32') {
    const winDefault = 'C:\\DDT2000data';
    if (canWriteDir(winDefault)) {
      return winDefault;
    }
    console.warn(
      '[DDT2000] Sin permisos de escritura en C:\\DDT2000data; usando carpeta local del proyecto.'
    );
  }
  return path.join(repoRoot, 'DDT2000data');
}

async function downloadFileWithProgress(url, destZipPath) {
  const res = await fetch(url, {
    redirect: 'follow',
    headers: { 'User-Agent': 'RenaultStudio-DDT2000-Setup/1.0' },
  });

  if (!res.ok || !res.body) {
    throw new Error(`HTTP ${res.status} al descargar DDT2000data.zip desde Google Drive.`);
  }

  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html')) {
    throw new Error(
      'Google Drive devolvió una página HTML en lugar del ZIP (posible límite temporal de cuota).'
    );
  }

  const totalBytes = Number(res.headers.get('content-length') || 0);
  const out = fs.createWriteStream(destZipPath);
  const reader = res.body.getReader();

  let downloaded = 0;
  let lastLogAt = 0;
  let checkedHeader = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.length === 0) continue;

      if (!checkedHeader) {
        checkedHeader = true;
        // ZIP files start with PK\x03\x04 (0x50 0x4B 0x03 0x04)
        if (value.length < 4 || value[0] !== 0x50 || value[1] !== 0x4b) {
          throw new Error('El archivo descargado no es un ZIP válido (verifique el enlace de Drive).');
        }
      }

      if (!out.write(value)) {
        await new Promise((resolve) => out.once('drain', resolve));
      }

      downloaded += value.length;
      const now = Date.now();
      if (now - lastLogAt > 600 || (totalBytes > 0 && downloaded >= totalBytes)) {
        lastLogAt = now;
        const mb = (downloaded / (1024 * 1024)).toFixed(1);
        if (totalBytes > 0) {
          const totalMb = (totalBytes / (1024 * 1024)).toFixed(1);
          const pct = Math.min(100, Math.round((downloaded / totalBytes) * 100));
          process.stdout.write(`\r[DDT2000] Descargando DDT2000data.zip: ${mb} / ${totalMb} MB (${pct}%)   `);
        } else {
          process.stdout.write(`\r[DDT2000] Descargando DDT2000data.zip: ${mb} MB...   `);
        }
      }
    }
    process.stdout.write('\n');
  } finally {
    await new Promise((resolve) => out.end(resolve));
  }
}

function extractZip(zipPath, stagingDir) {
  fs.mkdirSync(stagingDir, { recursive: true });
  const errors = [];

  // 1. Prefer `tar -xf` (built into Windows 10/11, macOS, and Linux — very fast for 3,000+ XML files)
  try {
    execFileSync('tar', ['-xf', zipPath, '-C', stagingDir], { stdio: 'pipe' });
    return;
  } catch (err) {
    errors.push(`tar: ${err instanceof Error ? err.message : String(err)}`);
  }

  // 2. Fallback on Windows: PowerShell Expand-Archive
  if (process.platform === 'win32') {
    try {
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${stagingDir.replace(/'/g, "''")}' -Force`,
        ],
        { stdio: 'pipe' }
      );
      return;
    } catch (err) {
      errors.push(`Expand-Archive: ${err instanceof Error ? err.message : String(err)}`);
    }
  } else {
    // 3. Fallback on Unix: unzip
    try {
      execFileSync('unzip', ['-q', '-o', zipPath, '-d', stagingDir], { stdio: 'pipe' });
      return;
    } catch (err) {
      errors.push(`unzip: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  throw new Error(`No se pudo descomprimir ${zipPath} (${errors.join(' | ')})`);
}

function moveOrCopyDir(srcDir, dstDir) {
  fs.mkdirSync(path.dirname(dstDir), { recursive: true });
  try {
    if (fs.existsSync(dstDir)) {
      fs.rmSync(dstDir, { recursive: true, force: true });
    }
    fs.renameSync(srcDir, dstDir);
  } catch {
    // Cross-device move (e.g. %TEMP% on another drive -> C:\DDT2000data)
    fs.cpSync(srcDir, dstDir, { recursive: true, force: true });
  }
}

async function main() {
  if (process.env.SKIP_DDT2000_DOWNLOAD === '1' || process.env.CI === 'true') {
    console.log('[DDT2000] Descarga omitida por variable de entorno (SKIP_DDT2000_DOWNLOAD / CI).');
    return;
  }

  if (!force) {
    const existing = findExistingEcusDir();
    if (existing) {
      console.log(
        `[DDT2000] Base de datos ya instalada en ${existing.dir} (${existing.count} archivos XML).`
      );
      return;
    }
  }

  const installRoot = resolveInstallRoot();
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'renault-studio-ddt-'));
  const zipPath = path.join(tmpBase, 'DDT2000data.zip');
  const stagingDir = path.join(tmpBase, 'extracted');

  console.log('[DDT2000] No se detectó la base de datos DDT2000data. Iniciando descarga automática (~339 MB)...');
  console.log(`[DDT2000] Destino: ${installRoot}`);

  try {
    await downloadFileWithProgress(DIRECT_URL, zipPath);
    console.log('[DDT2000] Descomprimiendo archivos XML de ECUs (puede tardar unos segundos)...');
    extractZip(zipPath, stagingDir);

    // Handle archives containing a top-level `DDT2000data/` folder without double nesting
    const nestedRoot = path.join(stagingDir, 'DDT2000data');
    const sourceRoot =
      fs.existsSync(path.join(nestedRoot, 'ecus'))
        ? nestedRoot
        : fs.existsSync(path.join(stagingDir, 'ecus'))
        ? stagingDir
        : nestedRoot;

    moveOrCopyDir(sourceRoot, installRoot);

    const installedCount = countXmlFiles(path.join(installRoot, 'ecus'));
    if (installedCount === 0) {
      throw new Error(`Se extrajo el archivo pero no se encontraron XMLs en ${path.join(installRoot, 'ecus')}.`);
    }

    console.log(
      `[DDT2000] ✅ Instalación completada: ${installedCount} archivos ECU XML listos en ${path.join(installRoot, 'ecus')}`
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn(`\n[DDT2000] ⚠️ No se pudo completar la descarga automática: ${msg}`);
    console.warn('[DDT2000] Descarga manual obligatoria:');
    console.warn(`  1. Descarga DDT2000data.zip desde: ${SHARE_URL}`);
    console.warn(`  2. Descomprime la carpeta DDT2000data en: ${installRoot}`);
    console.warn(`     (Debe quedar la subcarpeta: ${path.join(installRoot, 'ecus')} con los archivos .xml)`);
    console.warn('  3. También puedes reintentar luego con: npm run ddt:download\n');
    if (!isPostinstall) {
      process.exitCode = 1;
    }
  } finally {
    try {
      fs.rmSync(tmpBase, { recursive: true, force: true });
    } catch {
      // ignore cleanup errors
    }
  }
}

await main();
