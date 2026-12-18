/**
 * Abstract hardware transport layer for OBD2 interfaces
 * (vLinker FS USB, vLinker FD Bluetooth, STN2120, ELM327, Bench Simulator).
 *
 * Platform-specific implementations live in apps/studio-app/src/transports/
 * while packages/core-uds stays 100% platform-agnostic.
 */

export type TransportKind = 'simulator' | 'web-serial' | 'android-bluetooth' | 'android-usb-otg' | 'wifi-tcp';

export interface OBDDeviceDescriptor {
  /** Unique platform identifier (COM port, Bluetooth MAC, USB device path, or 'bench-sim-01') */
  id: string;
  /** Human-readable adapter name (e.g. "vLinker FS USB", "vLinker FD BT", "Simulador de Banco") */
  name: string;
  /** Physical transport channel */
  kind: TransportKind;
  /** Optional USB Vendor ID (e.g. 0x0403 for FTDI vLinker FS) */
  vendorId?: number;
  /** Optional USB Product ID */
  productId?: number;
  /** Optional Bluetooth MAC address */
  address?: string;
  /** Recommended initial baudrate (default 115200 for vLinker FS/ELM327, up to 3000000 for STN2120) */
  defaultBaudRate?: number;
}

export interface TransportConnectOptions {
  /** Target device ID returned by listDevices() (optional for Web Serial interactive picker) */
  deviceId?: string;
  /** Serial baud rate for USB / UART transports (default: 115200) */
  baudRate?: number;
  /** Default command response timeout in ms (default: 3000) */
  defaultTimeoutMs?: number;
  /** Target IP/hostname for OBD2 Wi-Fi TCP adapters (default: 192.168.0.10) */
  host?: string;
  /** Target TCP port for OBD2 Wi-Fi adapters (default: 35000) */
  port?: number;
}

export interface RawFrameEvent {
  direction: 'TX' | 'RX';
  payload: string;
  timestamp: number;
}

export type TransportEventListener = (event: RawFrameEvent) => void;

export interface IOBDTransport {
  /** Friendly name of the transport driver */
  readonly name: string;
  /** Transport channel type */
  readonly kind: TransportKind;

  /** Returns whether the physical or simulated link is currently open */
  isConnected(): boolean;

  /** Enumerates available paired/attached OBD2 interfaces */
  listDevices(): Promise<OBDDeviceDescriptor[]>;

  /** Opens the communication channel to the selected device */
  connect(options?: TransportConnectOptions): Promise<OBDDeviceDescriptor>;

  /**
   * Sends an ASCII AT/ST/Hex command terminated with CR (\r) and resolves with the
   * raw response received up to the ELM/STN '>' prompt (prompt stripped).
   */
  sendRaw(command: string, timeoutMs?: number): Promise<string>;

  /**
   * Optional low-level send for commands such as STN `STSBR` that emit a status token
   * (e.g. `OK\r` or `?\r`) at the old baud rate and only emit the `>` prompt AFTER
   * switching UART hardware to the new baud rate.
   */
  sendRawWaitForToken?(
    command: string,
    stopTokens: string[],
    timeoutMs?: number
  ): Promise<string>;

  /** Closes the physical or simulated link cleanly */
  disconnect(): Promise<void>;

  /** Optional dynamic baudrate switch (used by STN2120 / vLinker FS fast-baud auto-detect & upgrade) */
  setBaudRate?(baudRate: number): Promise<void>;

  /** Optional getter for the active serial UART baud rate */
  getBaudRate?(): number;

  /** Subscribe to raw TX/RX traffic for protocol console logging */
  onRawTraffic?(listener: TransportEventListener): () => void;
}
