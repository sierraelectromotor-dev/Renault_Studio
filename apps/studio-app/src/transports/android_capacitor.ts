/**
 * Android Capacitor OBD2 Transport (Bluetooth SPP + USB OTG).
 *
 * Bridges @renault-studio/core-uds to the native Kotlin Capacitor plugin `OBDLinkPlugin`
 * located in `apps/studio-app/android/app/src/main/java/com/renaultstudio/app/plugins/OBDLinkPlugin.kt`.
 *
 * Supports:
 * - Bluetooth Classic SPP RFCOMM (vLinker FD, vLinker MC, OBDLink MX+/LX, ELM327 BT)
 * - USB Host / OTG Serial (vLinker FS USB, OBDLink EX, FTDI, CP210x, CH340)
 */

import { Capacitor, registerPlugin } from '@capacitor/core';
import type {
  IOBDTransport,
  OBDDeviceDescriptor,
  RawFrameEvent,
  TransportConnectOptions,
  TransportEventListener,
  TransportKind,
} from '@renault-studio/core-uds';

export interface NativeOBDDevice {
  id: string;
  name: string;
  transport: 'bluetooth' | 'usb';
  address?: string;
  vendorId?: number;
  productId?: number;
}

export interface OBDLinkPluginInterface {
  listDevices(options?: { transport?: 'all' | 'bluetooth' | 'usb' }): Promise<{
    devices: NativeOBDDevice[];
  }>;
  connect(options: {
    deviceId: string;
    transport: 'bluetooth' | 'usb';
    baudRate?: number;
  }): Promise<{ connected: boolean; device: NativeOBDDevice }>;
  sendRaw(options: { command: string; timeoutMs?: number }): Promise<{ response: string }>;
  disconnect(): Promise<void>;
  setBaudRate(options: { baudRate: number }): Promise<void>;
  isConnected(): Promise<{ connected: boolean }>;
}

const OBDLinkNative = registerPlugin<OBDLinkPluginInterface>('OBDLink');

export function isAndroidCapacitorRuntime(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
}

export class AndroidCapacitorTransport implements IOBDTransport {
  readonly name: string;
  readonly kind: TransportKind;

  private connected = false;
  private mode: 'bluetooth' | 'usb';
  private currentBaudRate = 115200;
  private listeners = new Set<TransportEventListener>();

  constructor(mode: 'bluetooth' | 'usb' = 'bluetooth') {
    this.mode = mode;
    this.kind = mode === 'bluetooth' ? 'android-bluetooth' : 'android-usb-otg';
    this.name =
      mode === 'bluetooth'
        ? 'Android Bluetooth SPP (vLinker FD / ELM327 BT)'
        : 'Android USB OTG (vLinker FS / FTDI / CH340)';
  }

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
    if (!isAndroidCapacitorRuntime()) {
      return [];
    }
    const { devices } = await OBDLinkNative.listDevices({ transport: this.mode });
    return devices.map((d) => ({
      id: d.id,
      name: d.name,
      kind: d.transport === 'bluetooth' ? 'android-bluetooth' : 'android-usb-otg',
      address: d.address,
      vendorId: d.vendorId,
      productId: d.productId,
      defaultBaudRate: 115200,
    }));
  }

  async connect(options?: TransportConnectOptions): Promise<OBDDeviceDescriptor> {
    if (!isAndroidCapacitorRuntime()) {
      throw new Error(
        'El transporte Android Capacitor solo está disponible dentro del APK compilado en Android. En PC use Web Serial (USB) o el Simulador de Banco.'
      );
    }

    let deviceId = options?.deviceId;
    if (!deviceId) {
      const available = await this.listDevices();
      if (available.length === 0) {
        throw new Error(
          this.mode === 'bluetooth'
            ? 'No se encontraron interfaces OBD2 Bluetooth emparejadas (ej. vLinker FD). Empareje primero en Ajustes de Android.'
            : 'No se detectó ningún adaptador USB OTG conectado (vLinker FS / FTDI / CP210x / CH340).'
        );
      }
      deviceId = available[0].id;
    }

    const requestedBaud = options?.baudRate ?? 115200;
    const res = await OBDLinkNative.connect({
      deviceId,
      transport: this.mode,
      baudRate: requestedBaud,
    });

    this.connected = res.connected;
    this.currentBaudRate = requestedBaud;
    return {
      id: res.device.id,
      name: res.device.name,
      kind: this.kind,
      address: res.device.address,
      vendorId: res.device.vendorId,
      productId: res.device.productId,
      defaultBaudRate: requestedBaud,
    };
  }

  async sendRaw(command: string, timeoutMs = 4000): Promise<string> {
    if (!this.connected) {
      throw new Error('Transporte Android OBDLink no conectado.');
    }
    const clean = command.trim().toUpperCase();
    this.emitRaw('TX', clean);
    const { response } = await OBDLinkNative.sendRaw({ command: clean, timeoutMs });
    this.emitRaw('RX', response);
    return response;
  }

  async setBaudRate(baudRate: number): Promise<void> {
    if (this.mode === 'usb' && this.connected) {
      await OBDLinkNative.setBaudRate({ baudRate });
      this.currentBaudRate = baudRate;
    }
  }

  async disconnect(): Promise<void> {
    if (isAndroidCapacitorRuntime()) {
      await OBDLinkNative.disconnect().catch(() => undefined);
    }
    this.connected = false;
  }
}
