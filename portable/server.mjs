#!/usr/bin/env node
/**
 * Renault Studio — Zero-dependency standalone portable HTTP server for Windows/Linux/macOS.
 * Serves the pre-built SPA (`./dist`) plus the local OBD2 Wi-Fi TCP bridge (`/api/obd-wifi/*`).
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.join(__dirname, 'dist');
const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || '127.0.0.1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function sendJson(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (c) => {
      raw += String(c);
      if (raw.length > 64 * 1024) reject(new Error('Body too large'));
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('JSON inválido'));
      }
    });
    req.on('error', reject);
  });
}

// --- OBD2 Wi-Fi TCP Bridge ---
let socket = null;
let rxBuffer = '';
let pending = null;
let queue = Promise.resolve();

function closeSocket() {
  if (pending) {
    clearTimeout(pending.timer);
    pending.reject(new Error('Conexión Wi-Fi OBD2 cerrada.'));
    pending = null;
  }
  if (socket) {
    try {
      socket.removeAllListeners();
      socket.destroy();
    } catch {
      // ignore
    }
    socket = null;
  }
  rxBuffer = '';
}

function connectTcp(host, port) {
  closeSocket();
  return new Promise((resolve, reject) => {
    const s = new net.Socket();
    let settled = false;
    s.setNoDelay(true);
    s.setTimeout(4500);
    s.once('connect', () => {
      if (settled) return;
      settled = true;
      s.setTimeout(0);
      socket = s;
      rxBuffer = '';
      s.on('data', (chunk) => {
        rxBuffer += chunk.toString('latin1');
        const idx = rxBuffer.indexOf('>');
        if (idx !== -1 && pending) {
          const resp = rxBuffer.slice(0, idx).trim();
          rxBuffer = rxBuffer.slice(idx + 1);
          const cur = pending;
          pending = null;
          clearTimeout(cur.timer);
          cur.resolve(resp);
        }
      });
      s.on('close', closeSocket);
      s.on('error', closeSocket);
      resolve();
    });
    s.once('timeout', () => {
      if (settled) return;
      settled = true;
      s.destroy();
      reject(new Error(`Timeout conectando a OBD2 Wi-Fi ${host}:${port}.`));
    });
    s.once('error', (err) => {
      if (settled) return;
      settled = true;
      s.destroy();
      reject(new Error(`No se pudo conectar a ${host}:${port}: ${err.message}`));
    });
    s.connect(port, host);
  });
}

function sendCommand(command, timeoutMs) {
  const task = queue.then(
    () =>
      new Promise((resolve, reject) => {
        if (!socket || socket.destroyed) {
          reject(new Error('Socket OBD2 Wi-Fi no conectado.'));
          return;
        }
        rxBuffer = '';
        const timer = setTimeout(() => {
          if (pending) {
            pending = null;
            reject(new Error(`Timeout (${timeoutMs} ms) para "${command}".`));
          }
        }, timeoutMs);
        pending = { resolve, reject, timer };
        socket.write(`${command.trim().toUpperCase()}\r`, 'ascii', (err) => {
          if (err && pending) {
            clearTimeout(pending.timer);
            pending = null;
            reject(err);
          }
        });
      })
  );
  queue = task.catch(() => undefined);
  return task;
}

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || '/').split('?')[0];

  if (urlPath.startsWith('/api/obd-wifi/')) {
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
    try {
      const body = await readJsonBody(req);
      if (urlPath === '/api/obd-wifi/connect') {
        const host = typeof body.host === 'string' && body.host.trim() ? body.host.trim() : '192.168.0.10';
        const port = typeof body.port === 'number' && body.port > 0 ? body.port : 35000;
        await connectTcp(host, port);
        return sendJson(res, 200, { connected: true, host, port });
      }
      if (urlPath === '/api/obd-wifi/send') {
        const cmd = typeof body.command === 'string' ? body.command : '';
        const timeoutMs = typeof body.timeoutMs === 'number' ? body.timeoutMs : 4000;
        if (!cmd.trim()) return sendJson(res, 400, { error: 'Comando vacío' });
        const response = await sendCommand(cmd, timeoutMs);
        return sendJson(res, 200, { response });
      }
      if (urlPath === '/api/obd-wifi/disconnect') {
        closeSocket();
        return sendJson(res, 200, { connected: false });
      }
      return sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      return sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  }

  if (urlPath === '/api/ddt/status') {
    return sendJson(res, 200, { available: false, ecusDir: null, totalEcus: 0 });
  }
  if (urlPath === '/api/ddt/match') {
    return sendJson(res, 200, { available: false, totalEcus: 0, matches: [] });
  }
  if (urlPath === '/api/ddt/lookup-dtcs') {
    return sendJson(res, 200, { descriptions: {} });
  }

  // Static files + SPA fallback
  const safePath = path.normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, '');
  let filePath = path.join(DIST_DIR, safePath === '/' || safePath === '\\' ? 'index.html' : safePath);
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(DIST_DIR, 'index.html');
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
});

server.listen(PORT, HOST, () => {
  console.log(`Renault Studio Portable activo en http://${HOST}:${PORT}`);
  console.log('Nota: Puede importar archivos .XML de DDT2000 desde el boton ".XML" (se guardan offline).');
});

process.on('SIGINT', () => {
  closeSocket();
  server.close(() => process.exit(0));
});
