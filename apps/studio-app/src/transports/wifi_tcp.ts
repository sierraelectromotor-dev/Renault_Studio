/**
 * Cross-platform OBD2 Wi-Fi TCP Transport (ELM327 Wi-Fi, Vgate iCar Wi-Fi, vLinker Wi-Fi).
 * Default endpoint: 192.168.0.10:35000.
 *
 * - On Android (Capacitor APK): delegates directly to native `OBDLinkPlugin` TCP socket
 *   (bound to TRANSPORT_WIFI so Android 10+ doesn't route to 4G/5G cellular data).
 * - On Windows / Desktop Browser: uses the local Node/Vite TCP bridge `/api/obd-wifi/*`.
 */

import { Capacitor, registerPlugin } from '@capacitor/core';
import type {
  IOBDTransport,
  OBDDeviceDescriptor,
  RawFrameEvent,
  TransportConnectOptions,
  TransportEventListener,
} from '@renault-studio/core-uds';

interface NativeWifiPlugin {
  connect(options: {
    deviceId: string;
    transport: 'wifi';
    host: string;
    port: number;
  }): Promise<{ connected: boolean }>;
  sendRaw(options: { command: string; timeoutMs?: number }): Promise<{ response: string }>;
  disconnect(): Promise<void>;
}

const OBDLinkNative = registerPlugin<NativeWifiPlugin>('OBDLink');

export class WifiTcpTransport implements IOBDTransport {
  readonly name = 'OBD2 Wi-Fi (TCP 192.168.0.10:35000)';
  readonly kind = 'wifi-tcp' as const;

  private connected = false;
  private host = '192.168.0.10';
  private port = 35000;
  private listeners = new Set<TransportEventListener>();

  isConnected(): boolean {
    return this.connected;
  }

  onRawTraffic(listener: TransportEventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emitRaw(direction: RawFrameEvent['direction'], payload: string): void {
    const evt: RawFrameEvent = { direction, payload, timestamp: Date.now() };
    for (const l of this.listeners) l(evt);
  }

  async listDevices(): Promise<OBDDeviceDescriptor[]> {
    return [
      {
        id: `wifi-${this.host}:${this.port}`,
        name: `OBD2 Wi-Fi (${this.host}:${this.port})`,
        kind: 'wifi-tcp',
      },
    ];
  }

  async connect(options?: TransportConnectOptions): Promise<OBDDeviceDescriptor> {
    this.host = options?.host?.trim() || '192.168.0.10';
    this.port = options?.port && options.port > 0 ? options.port : 35000;

    if (Capacitor.isNativePlatform()) {
      const res = await OBDLinkNative.connect({
        deviceId: `${this.host}:${this.port}`,
        transport: 'wifi',
        host: this.host,
        port: this.port,
      });
      this.connected = res.connected;
    } else {
      const res = await fetch('/api/obd-wifi/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ host: this.host, port: this.port }),
      });
      const data = (await res.json().catch(() => ({}))) as { connected?: boolean; error?: string };
      if (!res.ok || !data.connected) {
        throw new Error(
          data.error ??
            `No se pudo abrir el puente OBD2 Wi-Fi hacia ${this.host}:${this.port}.`
        );
      }
      this.connected = true;
    }

    return {
      id: `wifi-${this.host}:${this.port}`,
      name: `OBD2 Wi-Fi (${this.host}:${this.port})`,
      kind: 'wifi-tcp',
    };
  }

  async sendRaw(command: string, timeoutMs = 4000): Promise<string> {
    if (!this.connected) {
      throw new Error('Transporte OBD2 Wi-Fi no conectado.');
    }
    const clean = command.trim().toUpperCase();
    this.emitRaw('TX', clean);

    let response: string;
    if (Capacitor.isNativePlatform()) {
      const res = await OBDLinkNative.sendRaw({ command: clean, timeoutMs });
      response = res.response;
    } else {
      const res = await fetch('/api/obd-wifi/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: clean, timeoutMs }),
      });
      const data = (await res.json().catch(() => ({}))) as { response?: string; error?: string };
      if (!res.ok || typeof data.response !== 'string') {
        throw new Error(data.error ?? `Error enviando comando Wi-Fi "${clean}".`);
      }
      response = data.response;
    }

    this.emitRaw('RX', response);
    return response;
  }

  async disconnect(): Promise<void> {
    this.connected = false;
    if (Capacitor.isNativePlatform()) {
      await OBDLinkNative.disconnect().catch(() => undefined);
    } else {
      await fetch('/api/obd-wifi/disconnect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      }).catch(() => undefined);
    }
  }
}
