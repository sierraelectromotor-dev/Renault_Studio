import React from 'react';
import {
  Activity,
  BatteryCharging,
  BatteryWarning,
  FileDown,
  HardDriveDownload,
  Moon,
  Plug,
  PlugZap,
  RefreshCw,
  Sun,
} from 'lucide-react';
import type {
  AdapterInfo,
  BenchVehicleProfile,
  TransportKind,
} from '@renault-studio/core-uds';

interface TopBarProps {
  transportKind: TransportKind;
  onTransportKindChange: (kind: TransportKind) => void;
  wifiHost: string;
  onWifiHostChange: (host: string) => void;
  wifiPort: number;
  onWifiPortChange: (port: number) => void;
  simProfile: BenchVehicleProfile;
  onSimProfileChange: (profile: BenchVehicleProfile) => void;
  connected: boolean;
  connecting: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
  adapterInfo: AdapterInfo | null;
  batteryVoltage: number | null;
  onRefreshVoltage: () => void;
  onOpenBatteryTest: () => void;
  backupCount: number;
  onOpenBackups: () => void;
  canGenerateReport: boolean;
  generatingReport?: boolean;
  onGenerateReport: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  transportKind,
  onTransportKindChange,
  wifiHost,
  onWifiHostChange,
  wifiPort,
  onWifiPortChange,
  simProfile,
  onSimProfileChange,
  connected,
  connecting,
  onConnect,
  onDisconnect,
  adapterInfo,
  batteryVoltage,
  onRefreshVoltage,
  onOpenBatteryTest,
  backupCount,
  onOpenBackups,
  canGenerateReport,
  generatingReport = false,
  onGenerateReport,
}) => {
  const [theme, setTheme] = React.useState<'light' | 'dark'>(() => {
    try {
      return localStorage.getItem('renault_studio_theme') === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });

  React.useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', theme === 'dark' ? '#1C232F' : '#E6ECF4');
    }
    try {
      localStorage.setItem('renault_studio_theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);

  const [largeText, setLargeText] = React.useState<boolean>(() => {
    try {
      return localStorage.getItem('renault_studio_text_scale') === 'large';
    } catch {
      return false;
    }
  });

  React.useEffect(() => {
    if (largeText) {
      document.documentElement.setAttribute('data-text-scale', 'large');
    } else {
      document.documentElement.removeAttribute('data-text-scale');
    }
    try {
      localStorage.setItem('renault_studio_text_scale', largeText ? 'large' : 'normal');
    } catch {
      // ignore
    }
  }, [largeText]);

  const isLowVoltage = batteryVoltage !== null && batteryVoltage < 12.2;
  const adapterLabel = adapterInfo
    ? (adapterInfo.stiResponse ?? adapterInfo.atiResponse).split('(')[0].trim()
    : null;
  const baudLabel = adapterInfo?.baudRate
    ? adapterInfo.baudRate >= 1000000
      ? `${(adapterInfo.baudRate / 1000000).toFixed(adapterInfo.baudRate % 1000000 === 0 ? 0 : 1)} Mbps`
      : `${Math.round(adapterInfo.baudRate / 1000)}k`
    : null;
  const baudTitle = adapterInfo?.baudRate
    ? adapterInfo.baudAutoUpgraded
      ? `Velocidad USB turbo temporal: ${adapterInfo.baudRate.toLocaleString()} bps (RAM, sin modificar EEPROM)`
      : `Velocidad USB detectada: ${adapterInfo.baudRate.toLocaleString()} bps`
    : undefined;

  return (
    <header className="sticky top-0 z-30 border-t-[3px] border-t-renault-gold border-b border-renault-border bg-renault-panel shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
        {/* Compact Brand + Live Status */}
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-renault-gold text-slate-950 font-black text-base shadow-sm">
            RS
          </div>
          <div className="leading-tight">
            <div className="flex items-center gap-2">
              <h1 className="text-base font-extrabold tracking-tight text-white">Renault Studio</h1>
              <span
                title={baudTitle}
                className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  connected
                    ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                    : 'bg-slate-800 text-slate-400 border border-slate-700/80'
                }`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    connected ? 'bg-emerald-400' : 'bg-slate-500'
                  }`}
                />
                {connected ? adapterLabel || 'Conectado' : 'Desconectado'}
                {connected && baudLabel && (
                  <span className="font-mono text-[9px] text-renault-gold/90">
                    · {baudLabel}
                  </span>
                )}
              </span>
            </div>
            <p className="text-[11px] font-medium text-renault-gold/90">
              By Sierra Electromotor
            </p>
          </div>
        </div>

        {/* Clean Essential Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Seleccionar interfaz OBD2"
            disabled={connected || connecting}
            value={transportKind}
            onChange={(e) => onTransportKindChange(e.target.value as TransportKind)}
            className="rounded-lg border border-renault-border bg-renault-card px-2.5 py-1.5 text-xs text-slate-100 focus:border-renault-gold focus:outline-none disabled:opacity-50"
          >
            <option value="web-serial">USB Windows (Web Serial)</option>
            <option value="wifi-tcp">OBD2 Wi-Fi (TCP)</option>
            <option value="android-bluetooth">Bluetooth Android (SPP)</option>
            <option value="android-usb-otg">USB OTG Android</option>
            <option value="simulator">Simulador de Banco</option>
          </select>

          {transportKind === 'wifi-tcp' && (
            <div className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-renault-card px-2 py-1 text-xs">
              <input
                type="text"
                aria-label="IP adaptador Wi-Fi"
                disabled={connected || connecting}
                value={wifiHost}
                onChange={(e) => onWifiHostChange(e.target.value)}
                placeholder="192.168.0.10"
                className="w-24 bg-transparent font-mono text-[11px] text-sky-200 focus:outline-none disabled:opacity-50"
              />
              <span className="text-slate-500">:</span>
              <input
                type="number"
                aria-label="Puerto adaptador Wi-Fi"
                disabled={connected || connecting}
                value={wifiPort}
                onChange={(e) => onWifiPortChange(Number(e.target.value) || 35000)}
                placeholder="35000"
                className="w-14 bg-transparent font-mono text-[11px] text-sky-200 focus:outline-none disabled:opacity-50"
              />
            </div>
          )}

          {transportKind === 'simulator' && (
            <select
              aria-label="Perfil de vehículo simulado"
              disabled={connected || connecting}
              value={simProfile}
              onChange={(e) => onSimProfileChange(e.target.value as BenchVehicleProfile)}
              className="rounded-lg border border-amber-500/40 bg-renault-card px-2.5 py-1.5 text-xs text-amber-200 focus:border-renault-gold focus:outline-none disabled:opacity-50"
            >
              <option value="alaskan_d23">Alaskan D23 (JR710E 7AT)</option>
              <option value="master3_m9t">Master III X62 (2.3 dCi)</option>
              <option value="master2_edc16">Master II X70 (EDC16)</option>
              <option value="duster2_sid310">Duster II (SID310)</option>
            </select>
          )}

          {!connected ? (
            <button
              onClick={onConnect}
              disabled={connecting}
              className="inline-flex items-center gap-1.5 rounded-lg bg-renault-gold px-3.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-yellow-300 transition disabled:opacity-50"
            >
              {connecting ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <PlugZap className="h-3.5 w-3.5" />
              )}
              {connecting ? 'Conectando...' : 'Conectar'}
            </button>
          ) : (
            <button
              onClick={onDisconnect}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/25 transition"
            >
              <Plug className="h-3.5 w-3.5" />
              Desconectar
            </button>
          )}

          <button
            onClick={onRefreshVoltage}
            disabled={!connected}
            title="Actualizar voltaje de batería (AT RV)"
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-mono font-semibold transition ${
              !connected
                ? 'border-renault-border bg-renault-card text-slate-500'
                : isLowVoltage
                ? 'border-rose-500/60 bg-rose-500/15 text-rose-300'
                : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
            }`}
          >
            {isLowVoltage ? (
              <BatteryWarning className="h-3.5 w-3.5" />
            ) : (
              <BatteryCharging className="h-3.5 w-3.5" />
            )}
            <span>{batteryVoltage !== null ? `${batteryVoltage.toFixed(1)}V` : '--.-V'}</span>
          </button>

          <button
            type="button"
            onClick={onOpenBatteryTest}
            disabled={!connected}
            title="Prueba guiada de batería, caída en arranque y alternador"
            className="inline-flex items-center gap-1 rounded-lg border border-renault-border bg-renault-card px-2 py-1.5 text-xs font-medium text-slate-200 hover:border-renault-gold/60 transition disabled:opacity-40"
          >
            <Activity className="h-3.5 w-3.5 text-emerald-400" />
            <span className="hidden md:inline text-[11px]">Test Bat.</span>
          </button>

          <button
            onClick={onGenerateReport}
            disabled={!canGenerateReport || generatingReport}
            title={
              canGenerateReport
                ? 'Descargar informe PDF con todos los módulos revisados y sus códigos de falla'
                : 'Escanea al menos un módulo para generar el informe PDF'
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-500/25 transition disabled:opacity-40"
          >
            {generatingReport ? (
              <RefreshCw className="h-3.5 w-3.5 animate-spin text-sky-300" />
            ) : (
              <FileDown className="h-3.5 w-3.5 text-sky-300" />
            )}
            <span className="hidden sm:inline">
              {generatingReport ? 'Generando...' : 'Generar informe'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
            title={theme === 'light' ? 'Cambiar a modo oscuro (Grafito)' : 'Cambiar a modo claro (Taller Día)'}
            className="inline-flex items-center justify-center rounded-lg border border-renault-border bg-renault-card px-2 py-1.5 text-xs font-semibold text-slate-200 hover:border-renault-gold/60 transition"
          >
            {theme === 'light' ? (
              <Moon className="h-4 w-4 text-slate-700" />
            ) : (
              <Sun className="h-4 w-4 text-renault-gold" />
            )}
          </button>

          <button
            type="button"
            onClick={() => setLargeText((v) => !v)}
            title={largeText ? 'Cambiar a tamaño de letra estándar' : 'Aumentar tamaño de letra para lectura a distancia'}
            className={`inline-flex items-center justify-center rounded-lg border px-2.5 py-1.5 text-xs font-bold transition ${
              largeText
                ? 'border-renault-gold bg-renault-gold/20 text-renault-gold'
                : 'border-renault-border bg-renault-card text-slate-200 hover:border-renault-gold/60'
            }`}
          >
            {largeText ? 'A+' : 'A'}
          </button>

          <button
            onClick={onOpenBackups}
            title="Respaldos automáticos"
            className="inline-flex items-center gap-1.5 rounded-lg border border-renault-border bg-renault-card px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:border-renault-gold/60 transition"
          >
            <HardDriveDownload className="h-3.5 w-3.5 text-renault-gold" />
            <span className="hidden sm:inline">Respaldos</span>
            <span className="rounded bg-slate-800 px-1.5 py-0.2 text-[10px] font-mono text-renault-gold">
              {backupCount}
            </span>
          </button>
        </div>
      </div>
    </header>
  );
};
