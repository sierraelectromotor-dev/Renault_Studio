import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Gauge,
  Radar,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  Square,
  Wrench,
} from 'lucide-react';
import type {
  DecodedDtc,
  EcuDefinition,
  NetworkSweepProgress,
  SweepMode,
} from '@renault-studio/core-uds';

export interface EcuScanStatus {
  scanned: boolean;
  online: boolean;
  dtcCount: number;
  dtcs?: DecodedDtc[];
  partNumber?: string;
  supplier?: string;
  softwareVersion?: string;
  isDynamicDiscovery?: boolean;
  protocolUsed?: 'CAN_500K' | 'KWP2000_KLINE';
}

interface EcuTreeProps {
  ecus: EcuDefinition[];
  selectedEcuId: string;
  onSelectEcu: (ecu: EcuDefinition) => void;
  scanMap: Record<string, EcuScanStatus>;
  scanningBus: boolean;
  connected: boolean;
  sweepMode: SweepMode;
  onSweepModeChange: (mode: SweepMode) => void;
  sweepProgress: NetworkSweepProgress | null;
  onAutoDetectVehicle: () => void;
  onScanFullNetwork: () => void;
  onAbortScan: () => void;
  selectedModel: string;
  onModelChange: (modelCode: string) => void;
  supportedModels: Array<{ code: string; name: string; years: string }>;
}

const DOMAIN_ICONS: Record<string, React.ReactNode> = {
  Powertrain: <Wrench className="h-3.5 w-3.5 text-amber-400" />,
  'Body & Immo': <Cpu className="h-3.5 w-3.5 text-sky-400" />,
  'Chassis & Safety': <ShieldAlert className="h-3.5 w-3.5 text-rose-400" />,
  'Cluster & HMI': <Gauge className="h-3.5 w-3.5 text-emerald-400" />,
  'Detectados en Red': <Sparkles className="h-3.5 w-3.5 text-cyan-400" />,
};

export const EcuTree: React.FC<EcuTreeProps> = ({
  ecus,
  selectedEcuId,
  onSelectEcu,
  scanMap,
  scanningBus,
  connected,
  sweepMode,
  onSweepModeChange,
  sweepProgress,
  onAutoDetectVehicle,
  onScanFullNetwork,
  onAbortScan,
  selectedModel,
  onModelChange,
  supportedModels,
}) => {
  const visibleEcus = ecus.filter((e) => {
    const status = scanMap[e.id];
    if (!status?.online) return false;
    if (selectedModel === 'ALL') return true;
    return e.models.includes(selectedModel) || Boolean(status.isDynamicDiscovery);
  });

  const domains = Array.from(new Set(visibleEcus.map((e) => e.domain)));

  const progressPct =
    sweepProgress && sweepProgress.totalTargets > 0
      ? Math.min(100, Math.round((sweepProgress.currentIndex / sweepProgress.totalTargets) * 100))
      : 0;

  return (
    <aside className="flex flex-col w-full border-b lg:border-b-0 lg:border-r border-renault-border bg-renault-panel lg:w-72 xl:w-80 shrink-0 min-w-0 overflow-hidden">
      <div className="p-3 border-b border-renault-border space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
            Módulos del Vehículo
          </span>
          <span className="font-mono text-[10px] text-slate-500">
            {visibleEcus.length} {visibleEcus.length === 1 ? 'ECU' : 'ECUs'}
          </span>
        </div>

        {/* Model Selector */}
        <select
          aria-label="Seleccionar modelo Renault/Dacia"
          value={selectedModel}
          onChange={(e) => onModelChange(e.target.value)}
          className="w-full rounded-lg border border-renault-border bg-renault-card px-2.5 py-1.5 text-xs text-slate-100 focus:border-renault-gold focus:outline-none"
        >
          <option value="ALL">Todos los modelos Renault / Dacia</option>
          {supportedModels.map((m) => (
            <option key={m.code} value={m.code}>
              {m.name} ({m.years})
            </option>
          ))}
        </select>

        {/* Primary Action: Scan Network (or Abort) */}
        {!scanningBus ? (
          <button
            onClick={onScanFullNetwork}
            disabled={!connected}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-renault-gold px-3 py-2 text-xs font-bold text-slate-950 hover:bg-yellow-300 transition disabled:opacity-40"
          >
            <Radar className="h-3.5 w-3.5" />
            Escanear Red
          </button>
        ) : (
          <button
            onClick={onAbortScan}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-rose-500/50 bg-rose-500/20 px-3 py-2 text-xs font-bold text-rose-200 hover:bg-rose-500/30 transition"
          >
            <Square className="h-3 w-3 fill-current" />
            Detener ({sweepProgress?.currentIndex ?? 0}/{sweepProgress?.totalTargets ?? 0})
          </button>
        )}

        {/* Secondary Compact Row: Quick Identify + Extended Toggle */}
        <div className="flex items-center justify-between gap-2 pt-0.5">
          <button
            onClick={onAutoDetectVehicle}
            disabled={!connected || scanningBus}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-300 hover:text-sky-200 disabled:opacity-40"
          >
            <Search className="h-3 w-3" />
            Identificar VIN
          </button>

          <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-400 cursor-pointer select-none">
            <input
              type="checkbox"
              disabled={scanningBus}
              checked={sweepMode === 'extended_full'}
              onChange={(e) =>
                onSweepModeChange(e.target.checked ? 'extended_full' : 'renault_standard')
              }
              className="rounded border-slate-600 bg-slate-800 accent-renault-gold"
            />
            Barrido amplio
          </label>
        </div>

        {/* Slim Live Progress Bar */}
        {sweepProgress && scanningBus && (
          <div className="space-y-1 pt-1">
            <div className="flex items-center justify-between text-[10px] text-slate-300">
              <span className="flex items-center gap-1 truncate">
                <RefreshCw className="h-3 w-3 animate-spin text-renault-gold shrink-0" />
                <span className="truncate">{sweepProgress.currentLabel}</span>
              </span>
              <span className="font-mono text-renault-gold shrink-0 ml-1">
                {sweepProgress.foundCount}
              </span>
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className="h-full bg-renault-gold transition-all duration-150"
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Detected Modules Grouped by Domain (empty domains hidden) */}
      <div className="flex-1 overflow-y-auto p-2.5 space-y-3.5">
        {visibleEcus.length === 0 ? (
          <div className="rounded-lg border border-dashed border-renault-border/80 bg-renault-card/30 px-3 py-6 text-center text-xs text-slate-500">
            {scanningBus
              ? 'Buscando módulos activos...'
              : connected
              ? 'Sin módulos detectados. Pulse "Escanear Red".'
              : 'Conecte la interfaz OBD2 para detectar módulos.'}
          </div>
        ) : (
          domains.map((domain) => {
            const domainEcus = visibleEcus.filter((e) => e.domain === domain);
            if (domainEcus.length === 0) return null;
            return (
              <div key={domain}>
                <div className="mb-1 flex items-center gap-1.5 px-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  {DOMAIN_ICONS[domain] ?? <Cpu className="h-3.5 w-3.5" />}
                  <span>{domain}</span>
                </div>
                <div className="space-y-1">
                  {domainEcus.map((ecu) => {
                    const status = scanMap[ecu.id];
                    const active = selectedEcuId === ecu.id;
                    return (
                      <button
                        key={ecu.id}
                        onClick={() => onSelectEcu(ecu)}
                        className={`w-full text-left rounded-lg border px-3 py-2.5 transition ${
                          active
                            ? 'border-renault-gold/80 border-l-4 border-l-renault-gold bg-renault-gold/15 text-white shadow-sm'
                            : 'border-renault-border/50 bg-renault-card/65 text-slate-200 hover:border-slate-500 hover:bg-renault-card'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-semibold truncate">{ecu.displayName}</div>
                            <div className="mt-0.5 flex items-center gap-1.5 font-mono text-[10px] text-slate-500">
                              <span>{ecu.txId}/{ecu.rxId}</span>
                              {status?.protocolUsed === 'KWP2000_KLINE' && (
                                <span className="text-sky-400">· K-Line</span>
                              )}
                              {status?.partNumber && (
                                <span className="truncate">· {status.partNumber}</span>
                              )}
                            </div>
                          </div>

                          {status?.scanned && (
                            <div className="shrink-0">
                              {status.dtcCount > 0 ? (
                                <span className="inline-flex items-center gap-1 rounded bg-rose-500/20 border border-rose-500/40 px-1.5 py-0.5 text-[10px] font-bold text-rose-300">
                                  <AlertTriangle className="h-3 w-3" />
                                  {status.dtcCount}
                                </span>
                              ) : (
                                <span className="inline-flex items-center gap-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                                  <CheckCircle2 className="h-3 w-3" />
                                  OK
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};
