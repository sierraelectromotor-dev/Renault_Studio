import React from 'react';
import {
  BatteryCharging,
  BatteryWarning,
  HardDriveDownload,
  Plug,
  PlugZap,
  RefreshCw,
} from 'lucide-react';
import type {
  AdapterInfo,
  BenchVehicleProfile,
  TransportKind,
} from '@renault-studio/core-uds';

interface TopBarProps {
  transportKind: TransportKind;
  onTransportKindChange: (kind: TransportKind) => void;
  simProfile: BenchVehicleProfile;
  onSimProfileChange: (profile: BenchVehicleProfile) => void;
  connected: boolean;
  connecting: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
  adapterInfo: AdapterInfo | null;
  batteryVoltage: number | null;
  onRefreshVoltage: () => void;
  backupCount: number;
  onOpenBackups: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  transportKind,
  onTransportKindChange,
  simProfile,
  onSimProfileChange,
  connected,
  connecting,
  onConnect,
  onDisconnect,
  adapterInfo,
  batteryVoltage,
  onRefreshVoltage,
  backupCount,
  onOpenBackups,
}) => {
  const isLowVoltage = batteryVoltage !== null && batteryVoltage < 12.2;
  const adapterLabel = adapterInfo
    ? (adapterInfo.stiResponse ?? adapterInfo.atiResponse).split('(')[0].trim()
    : null;

  return (
    <header className="sticky top-0 z-30 border-b border-renault-border bg-[#0E1420]/95 backdrop-blur">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
        {/* Compact Brand + Live Status */}
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-renault-gold text-slate-950 font-black text-sm shadow-sm">
            RS
          </div>
          <div className="leading-tight">
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-bold tracking-tight text-white">Renault Studio</h1>
              <span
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
              </span>
            </div>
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
            <option value="android-bluetooth">Bluetooth Android (SPP)</option>
            <option value="android-usb-otg">USB OTG Android</option>
            <option value="simulator">Simulador de Banco</option>
          </select>

          {transportKind === 'simulator' && (
            <select
              aria-label="Perfil de vehículo simulado"
              disabled={connected || connecting}
              value={simProfile}
              onChange={(e) => onSimProfileChange(e.target.value as BenchVehicleProfile)}
              className="rounded-lg border border-amber-500/40 bg-renault-card px-2.5 py-1.5 text-xs text-amber-200 focus:border-renault-gold focus:outline-none disabled:opacity-50"
            >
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
