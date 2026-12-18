/**
 * Zero-dependency Vite / Node TCP bridge for generic OBD2 Wi-Fi adapters
 * (e.g. ELM327 Wi-Fi, Vgate iCar Wi-Fi, vLinker Wi-Fi at 192.168.0.10:35000).
 *
 * Exposes:
 *   POST /api/obd-wifi/connect     { host?: "192.168.0.10", port?: 35000 }
 *   POST /api/obd-wifi/send        { command: "ATI", timeoutMs?: 3500 }
 *   POST /api/obd-wifi/disconnect  {}
 */

import net from 'node:net';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';

interface PendingReq {
  resolve: (resp: string) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += String(chunk);
      if (raw.length > 64 * 1024) {
        reject(new Error('Body too large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(raw ? (JSON.parse(raw) as Record<string, unknown>) : {});
      } catch {
        reject(new Error('JSON inválido'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

export function createWifiObdMiddleware() {
  let socket: net.Socket | null = null;
  let rxBuffer = '';
  let pending: PendingReq | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const closeSocket = () => {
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
  };

  const connectTcp = (host: string, port: number): Promise<void> => {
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
        s.on('close', () => closeSocket());
        s.on('error', () => closeSocket());
        resolve();
      });

      s.once('timeout', () => {
        if (settled) return;
        settled = true;
        s.destroy();
        reject(new Error(`Timeout conectando a OBD2 Wi-Fi ${host}:${port}. Verifique que el PC esté conectado a la red Wi-Fi del adaptador.`));
      });

      s.once('error', (err) => {
        if (settled) return;
        settled = true;
        s.destroy();
        reject(new Error(`No se pudo conectar a ${host}:${port}: ${err.message}`));
      });

      s.connect(port, host);
    });
  };

  const sendCommand = (command: string, timeoutMs: number): Promise<string> => {
    const task = queue.then(
      () =>
        new Promise<string>((resolve, reject) => {
          if (!socket || socket.destroyed) {
            reject(new Error('Socket OBD2 Wi-Fi no conectado.'));
            return;
          }
          rxBuffer = '';
          const timer = setTimeout(() => {
            if (pending) {
              pending = null;
              reject(new Error(`Timeout (${timeoutMs} ms) esperando '>' de OBD2 Wi-Fi para "${command}".`));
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
  };

  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = (req.url ?? '').split('?')[0];
    if (!url.startsWith('/api/obd-wifi/')) {
      next();
      return;
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'Method not allowed' });
      return;
    }

    try {
      const body = await readJsonBody(req);
      if (url === '/api/obd-wifi/connect') {
        const host = typeof body.host === 'string' && body.host.trim() ? body.host.trim() : '192.168.0.10';
        const port = typeof body.port === 'number' && body.port > 0 ? body.port : 35000;
        await connectTcp(host, port);
        sendJson(res, 200, { connected: true, host, port });
        return;
      }
      if (url === '/api/obd-wifi/send') {
        const command = typeof body.command === 'string' ? body.command : '';
        const timeoutMs = typeof body.timeoutMs === 'number' ? body.timeoutMs : 4000;
        if (!command.trim()) {
          sendJson(res, 400, { error: 'Comando vacío' });
          return;
        }
        const response = await sendCommand(command, timeoutMs);
        sendJson(res, 200, { response });
        return;
      }
      if (url === '/api/obd-wifi/disconnect') {
        closeSocket();
        sendJson(res, 200, { connected: false });
        return;
      }
      sendJson(res, 404, { error: 'Not found' });
    } catch (err) {
      sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
    }
  };
}

export function wifiObdLocalPlugin(): Plugin {
  const middleware = createWifiObdMiddleware();
  return {
    name: 'renault-studio-wifi-obd-bridge',
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}
