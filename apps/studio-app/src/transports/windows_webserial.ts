/**
 * Windows / Desktop USB OBD2 Transport powered by the Web Serial API.
 *
 * Compatible with:
 * - vLinker FS USB (FTDI FT232R / FT231X - VID 0x0403)
 * - OBDLink EX / SX (FTDI - VID 0x0403)
 * - ELM327 USB (Silicon Labs CP210x 0x10C4, WCH CH340 0x1A86, Prolific PL2303 0x067B)
 *
 * Implements strict command serialization and '>' prompt framing for STN2120/ELM327.
 */

import type {
  IOBDTransport,
  OBDDeviceDescriptor,
  RawFrameEvent,
  TransportConnectOptions,
  TransportEventListener,
} from '@renault-studio/core-uds';

interface SerialPortFilter {
  usbVendorId?: number;
  usbProductId?: number;
}

interface WebSerialPort {
  readonly readable: ReadableStream<Uint8Array> | null;
  readonly writable: WritableStream<Uint8Array> | null;
  getInfo(): { usbVendorId?: number; usbProductId?: number };
  open(options: {
    baudRate: number;
    dataBits?: number;
    stopBits?: number;
    parity?: 'none' | 'even' | 'odd';
    bufferSize?: number;
    flowControl?: 'none' | 'hardware';
  }): Promise<void>;
  close(): Promise<void>;
}

interface WebSerialNavigator {
  serial?: {
    getPorts(): Promise<WebSerialPort[]>;
    requestPort(options?: { filters?: SerialPortFilter[] }): Promise<WebSerialPort>;
  };
}

/** Well-known USB-to-UART chipsets used in OBD2 automotive cables */
const OBD_USB_FILTERS: SerialPortFilter[] = [
  { usbVendorId: 0x0403 }, // FTDI (vLinker FS, OBDLink EX/SX)
  { usbVendorId: 0x10c4 }, // Silicon Labs CP210x
  { usbVendorId: 0x1a86 }, // WCH CH340 / CH341
  { usbVendorId: 0x067b }, // Prolific PL2303
];

export function isWebSerialSupported(): boolean {
  return typeof navigator !== 'undefined' && Boolean((navigator as unknown as WebSerialNavigator).serial);
}

const GLOBAL_SERIAL_KEY = '__renaultStudioActiveWebSerial';

function getGlobalActiveSerial(): WindowsWebSerialTransport | null {
  return ((globalThis as unknown as Record<string, unknown>)[GLOBAL_SERIAL_KEY] as WindowsWebSerialTransport | null) ?? null;
}

function setGlobalActiveSerial(instance: WindowsWebSerialTransport | null): void {
  (globalThis as unknown as Record<string, unknown>)[GLOBAL_SERIAL_KEY] = instance;
}

async function forceCloseStalePort(port: WebSerialPort): Promise<void> {
  try {
    if (port.readable) {
      const r = port.readable.getReader();
      await r.cancel().catch(() => undefined);
      r.releaseLock();
    }
  } catch {
    // Ignore if already locked/closed
  }
  try {
    if (port.writable) {
      const w = port.writable.getWriter();
      await w.abort().catch(() => undefined);
      w.releaseLock();
    }
  } catch {
    // Ignore if already locked/closed
  }
  try {
    await port.close();
  } catch {
    // Ignore if already closed
  }
}

export class WindowsWebSerialTransport implements IOBDTransport {
  readonly name = 'Windows USB (Web Serial — vLinker FS / STN2120)';
  readonly kind = 'web-serial' as const;

  private port: WebSerialPort | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private connected = false;
  private currentBaudRate = 115200;
  private decoder = new TextDecoder();
  private encoder = new TextEncoder();
  private rxBuffer = '';
  private pendingResolve: ((resp: string) => void) | null = null;
  private pendingReject: ((err: Error) => void) | null = null;
  private pendingStopTokens: string[] | null = null;
  private commandQueue: Promise<unknown> = Promise.resolve();
  private listeners = new Set<TransportEventListener>();
  private readLoopActive = false;

  isConnected(): boolean {
    return this.connected;
  }

  getBaudRate(): number {
    return this.currentBaudRate;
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
    const serial = (navigator as unknown as WebSerialNavigator).serial;
    if (!serial) {
      return [];
    }
    const grantedPorts = await serial.getPorts();
    return grantedPorts.map((p, idx) => {
      const info = p.getInfo();
      const vidHex = info.usbVendorId ? `0x${info.usbVendorId.toString(16).toUpperCase()}` : 'USB';
      const label =
        info.usbVendorId === 0x0403
          ? `vLinker FS / FTDI USB (#${idx + 1})`
          : `Interfaz OBD2 USB ${vidHex} (#${idx + 1})`;
      return {
        id: `webserial-${idx}-${info.usbVendorId ?? 0}-${info.usbProductId ?? 0}`,
        name: label,
        kind: 'web-serial',
        vendorId: info.usbVendorId,
        productId: info.usbProductId,
        defaultBaudRate: 115200,
      };
    });
  }

  async connect(options?: TransportConnectOptions): Promise<OBDDeviceDescriptor> {
    const serial = (navigator as unknown as WebSerialNavigator).serial;
    if (!serial) {
      throw new Error(
        'Web Serial API no está disponible en este navegador. Use Chrome / Edge en Windows o el modo Simulador de Banco.'
      );
    }

    if (this.connected) {
      await this.disconnect();
    }

    // Release any orphaned Web Serial instance left open by a Vite HMR reload or previous tab state
    const prevGlobal = getGlobalActiveSerial();
    if (prevGlobal && prevGlobal !== this) {
      await prevGlobal.disconnect().catch(() => undefined);
    }

    const baudRate = options?.baudRate ?? 115200;
    let selectedPort: WebSerialPort | null = null;

    if (options?.deviceId) {
      const granted = await serial.getPorts();
      const list = await this.listDevices();
      const idx = list.findIndex((d) => d.id === options.deviceId);
      if (idx >= 0 && granted[idx]) {
        selectedPort = granted[idx];
      }
    }

    if (!selectedPort) {
      // Triggers native Windows COM port chooser filtered to OBD2 USB adapters
      selectedPort = await serial.requestPort({ filters: OBD_USB_FILTERS });
    }

    // If the selected port is still open (e.g. after HMR or failed init), close it cleanly before reopening
    if (selectedPort.readable || selectedPort.writable) {
      await forceCloseStalePort(selectedPort);
      await new Promise((r) => setTimeout(r, 150));
    }

    try {
      await selectedPort.open({
        baudRate,
        dataBits: 8,
        stopBits: 1,
        parity: 'none',
        bufferSize: 8192,
        flowControl: 'none',
      });
    } catch (openErr) {
      const msg = openErr instanceof Error ? openErr.message : String(openErr);
      if (/already open/i.test(msg)) {
        await forceCloseStalePort(selectedPort);
        await new Promise((r) => setTimeout(r, 200));
        await selectedPort.open({
          baudRate,
          dataBits: 8,
          stopBits: 1,
          parity: 'none',
          bufferSize: 8192,
          flowControl: 'none',
        });
      } else {
        throw openErr;
      }
    }

    this.port = selectedPort;
    setGlobalActiveSerial(this);
    this.currentBaudRate = baudRate;
    this.connected = true;
    this.rxBuffer = '';

    if (selectedPort.writable) {
      this.writer = selectedPort.writable.getWriter();
    }
    this.startReadLoop();

    const info = selectedPort.getInfo();
    return {
      id: `webserial-active-${info.usbVendorId ?? 0}`,
      name:
        info.usbVendorId === 0x0403
          ? `vLinker FS / FTDI USB (${baudRate} bps)`
          : `OBD2 USB COM (${baudRate} bps)`,
      kind: 'web-serial',
      vendorId: info.usbVendorId,
      productId: info.usbProductId,
      defaultBaudRate: baudRate,
    };
  }

  async setBaudRate(baudRate: number): Promise<void> {
    if (!this.port || !this.connected) {
      throw new Error('No hay puerto Web Serial abierto para cambiar baudrate.');
    }
    const targetPort = this.port;
    const previousBaud = this.currentBaudRate;
    await this.stopStreams();
    this.rxBuffer = '';
    await targetPort.close();
    try {
      await targetPort.open({
        baudRate,
        dataBits: 8,
        stopBits: 1,
        parity: 'none',
        bufferSize: 8192,
        flowControl: 'none',
      });
      this.currentBaudRate = baudRate;
    } catch (openErr) {
      // Never leave the COM port closed if the OS/driver rejects an unsupported baud rate
      await targetPort
        .open({
          baudRate: previousBaud,
          dataBits: 8,
          stopBits: 1,
          parity: 'none',
          bufferSize: 8192,
          flowControl: 'none',
        })
        .catch(() => undefined);
      this.currentBaudRate = previousBaud;
      if (targetPort.writable) {
        this.writer = targetPort.writable.getWriter();
      }
      this.startReadLoop();
      throw openErr;
    }
    if (targetPort.writable) {
      this.writer = targetPort.writable.getWriter();
    }
    this.startReadLoop();
  }

  private startReadLoop(): void {
    if (!this.port?.readable) return;
    this.readLoopActive = true;
    this.reader = this.port.readable.getReader();

    (async () => {
      try {
        while (this.readLoopActive && this.reader) {
          const { value, done } = await this.reader.read();
          if (done) break;
          if (value) {
            this.rxBuffer += this.decoder.decode(value, { stream: true });
            if (this.pendingResolve) {
              if (this.pendingStopTokens && this.pendingStopTokens.length > 0) {
                const lines = this.rxBuffer
                  .split(/[\r\n>]+/)
                  .map((l) => l.trim().toUpperCase())
                  .filter(Boolean);
                const hasLineTerminator = /[\r\n>]/.test(this.rxBuffer);
                const matched = hasLineTerminator
                  ? lines.find((line) =>
                      this.pendingStopTokens!.some((tok) => line === tok || line.includes(tok))
                    )
                  : undefined;
                if (matched) {
                  const completeResponse = this.rxBuffer.replace(/>/g, '').trim();
                  this.rxBuffer = '';
                  const resolve = this.pendingResolve;
                  this.pendingResolve = null;
                  this.pendingReject = null;
                  this.pendingStopTokens = null;
                  this.emitRaw('RX', completeResponse);
                  resolve(completeResponse);
                  continue;
                }
              }

              const promptIdx = this.rxBuffer.indexOf('>');
              if (promptIdx !== -1) {
                const completeResponse = this.rxBuffer.slice(0, promptIdx).trim();
                this.rxBuffer = this.rxBuffer.slice(promptIdx + 1);
                const resolve = this.pendingResolve;
                this.pendingResolve = null;
                this.pendingReject = null;
                this.pendingStopTokens = null;
                this.emitRaw('RX', completeResponse);
                resolve(completeResponse);
              }
            }
          }
        }
      } catch (err) {
        if (this.pendingReject) {
          const reject = this.pendingReject;
          this.pendingResolve = null;
          this.pendingReject = null;
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      }
    })();
  }

  private async stopStreams(): Promise<void> {
    this.readLoopActive = false;
    try {
      if (this.reader) {
        await this.reader.cancel();
        this.reader.releaseLock();
        this.reader = null;
      }
    } catch {
      // Ignore cancel errors during close
    }
    try {
      if (this.writer) {
        this.writer.releaseLock();
        this.writer = null;
      }
    } catch {
      // Ignore release errors during close
    }
  }

  async sendRaw(command: string, timeoutMs = 3500): Promise<string> {
    const task = this.commandQueue.then(() =>
      this.executeSerializedCommand(command, timeoutMs, null)
    );
    this.commandQueue = task.catch(() => undefined);
    return task;
  }

  async sendRawWaitForToken(
    command: string,
    stopTokens: string[],
    timeoutMs = 1500
  ): Promise<string> {
    const normalized = stopTokens.map((t) => t.trim().toUpperCase()).filter(Boolean);
    const task = this.commandQueue.then(() =>
      this.executeSerializedCommand(command, timeoutMs, normalized)
    );
    this.commandQueue = task.catch(() => undefined);
    return task;
  }

  private async executeSerializedCommand(
    command: string,
    timeoutMs: number,
    stopTokens: string[] | null
  ): Promise<string> {
    if (!this.connected || !this.writer) {
      throw new Error('Puerto Web Serial no conectado.');
    }

    const clean = command.trim().toUpperCase();
    this.rxBuffer = '';
    this.emitRaw('TX', clean);

    const responsePromise = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pendingReject) {
          this.pendingResolve = null;
          this.pendingReject = null;
          this.pendingStopTokens = null;
          reject(
            new Error(
              `Timeout (${timeoutMs} ms) esperando respuesta del adaptador para comando "${clean}" (${this.currentBaudRate} bps).`
            )
          );
        }
      }, timeoutMs);

      this.pendingStopTokens = stopTokens;
      this.pendingResolve = (val) => {
        clearTimeout(timer);
        resolve(val);
      };
      this.pendingReject = (err) => {
        clearTimeout(timer);
        reject(err);
      };
    });

    await this.writer.write(this.encoder.encode(`${clean}\r`));
    return responsePromise;
  }

  async disconnect(): Promise<void> {
    this.connected = false;
    if (this.pendingReject) {
      this.pendingReject(new Error('Desconexión solicitada por el usuario.'));
      this.pendingResolve = null;
      this.pendingReject = null;
    }
    await this.stopStreams();
    if (this.port) {
      try {
        await this.port.close();
      } catch {
        // Port may already be closed
      }
      this.port = null;
    }
    if (getGlobalActiveSerial() === this) {
      setGlobalActiveSerial(null);
    }
  }
}
