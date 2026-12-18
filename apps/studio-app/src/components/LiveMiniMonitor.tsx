import React from 'react';
import { Activity, Pause, Play } from 'lucide-react';
import type { UdsEngine } from '@renault-studio/core-uds';

export type MiniMonitorPreset = 'injectors' | 'egr_turbo' | 'fuel_regulator' | 'dpf_fuel' | 'general';

interface LiveMiniMonitorProps {
  uds: UdsEngine | null;
  connected: boolean;
  active: boolean;
  paused?: boolean;
  preset?: MiniMonitorPreset;
  /** Optional interval between full poll cycles in ms (default 900) */
  intervalMs?: number;
}

interface ProbeDef {
  key: string;
  label: string;
  unit: string;
  cmd: string | 'ATRV';
  decode?: (hex: string) => string | null;
}

function parseInt16(hex4: string): number {
  const v = parseInt(hex4, 16);
  return v >= 0x8000 ? v - 0x10000 : v;
}

const PROBES: Record<string, ProbeDef> = {
  rpm: {
    key: 'rpm',
    label: 'RPM',
    unit: 'rpm',
    cmd: '010C',
    decode: (h) => (h.length >= 8 ? String(Math.round(parseInt(h.slice(4, 8), 16) / 4)) : null),
  },
  rail: {
    key: 'rail',
    label: 'Presión Riel',
    unit: 'bar',
    cmd: '0123',
    decode: (h) => (h.length >= 8 ? String(Math.round(parseInt(h.slice(4, 8), 16) * 0.1)) : null),
  },
  ect: {
    key: 'ect',
    label: 'Refrigerante',
    unit: '°C',
    cmd: '0105',
    decode: (h) => (h.length >= 6 ? String(parseInt(h.slice(4, 6), 16) - 40) : null),
  },
  maf: {
    key: 'maf',
    label: 'MAF',
    unit: 'g/s',
    cmd: '0110',
    decode: (h) => (h.length >= 8 ? (parseInt(h.slice(4, 8), 16) / 100).toFixed(1) : null),
  },
  map: {
    key: 'map',
    label: 'MAP (Turbo)',
    unit: 'kPa',
    cmd: '010B',
    decode: (h) => (h.length >= 6 ? String(parseInt(h.slice(4, 6), 16)) : null),
  },
  speed: {
    key: 'speed',
    label: 'Velocidad',
    unit: 'km/h',
    cmd: '010D',
    decode: (h) => (h.length >= 6 ? String(parseInt(h.slice(4, 6), 16)) : null),
  },
  soot: {
    key: 'soot',
    label: 'Hollín DPF',
    unit: 'g',
    cmd: '22242C',
    decode: (h) => (h.length >= 10 ? (parseInt(h.slice(6, 10), 16) * 0.01).toFixed(1) : null),
  },
  preDpf: {
    key: 'preDpf',
    label: 'Temp Pre-DPF',
    unit: '°C',
    cmd: '222442',
    decode: (h) => (h.length >= 10 ? String(Math.round(parseInt(h.slice(6, 10), 16) * 0.1 - 273)) : null),
  },
  // Official Bosch EDC17C42 DIDs (verified in EDC17C42_1709_770_920_V01.xml)
  fuelFlowActual: {
    key: 'fuelFlowActual',
    label: 'Caudal actual',
    unit: 'mg/strk',
    cmd: '222806',
    decode: (h) => (h.length >= 10 ? (parseInt(h.slice(6, 10), 16) / 100).toFixed(1) : null),
  },
  vcvCurrentActual: {
    key: 'vcvCurrentActual',
    label: 'Corriente VCV',
    unit: 'mA',
    cmd: '22FDE9',
    decode: (h) => (h.length >= 10 ? String(parseInt16(h.slice(6, 10))) : null),
  },
  vcvCurrentSetpoint: {
    key: 'vcvCurrentSetpoint',
    label: 'Consigna VCV',
    unit: 'mA',
    cmd: '22FDEA',
    decode: (h) => (h.length >= 10 ? String(parseInt16(h.slice(6, 10))) : null),
  },
  railUds: {
    key: 'railUds',
    label: 'Presión Riel',
    unit: 'bar',
    cmd: '222801',
    decode: (h) => (h.length >= 10 ? String(parseInt(h.slice(6, 10), 16)) : null),
  },
  batt: {
    key: 'batt',
    label: 'Batería',
    unit: 'V',
    cmd: 'ATRV',
  },
};

const PRESET_KEYS: Record<MiniMonitorPreset, string[]> = {
  injectors: ['rpm', 'rail', 'ect', 'batt'],
  egr_turbo: ['rpm', 'maf', 'map', 'batt'],
  fuel_regulator: ['fuelFlowActual', 'vcvCurrentActual', 'vcvCurrentSetpoint', 'railUds'],
  dpf_fuel: ['soot', 'preDpf', 'ect', 'rail'],
  general: ['rpm', 'ect', 'speed', 'batt'],
};

export const LiveMiniMonitor: React.FC<LiveMiniMonitorProps> = ({
  uds,
  connected,
  active,
  paused = false,
  preset = 'general',
  intervalMs = 900,
}) => {
  const [userPaused, setUserPaused] = React.useState(false);
  const [values, setValues] = React.useState<Record<string, string>>({});
  const probes = React.useMemo(() => PRESET_KEYS[preset].map((k) => PROBES[k]), [preset]);
  const isRunning = connected && active && !paused && !userPaused && Boolean(uds);

  React.useEffect(() => {
    if (!isRunning || !uds) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const tick = async () => {
      for (const p of probes) {
        if (cancelled) return;
        try {
          if (p.cmd === 'ATRV') {
            const v = await uds.getDriver().readBatteryVoltage();
            if (!cancelled) {
              setValues((prev) => ({ ...prev, [p.key]: v.toFixed(1) }));
            }
          } else {
            const raw = await uds.sendService(p.cmd, 1200, 0);
            const val = p.decode?.(raw) ?? null;
            if (!cancelled && val !== null) {
              setValues((prev) => ({ ...prev, [p.key]: val }));
            }
          }
        } catch {
          // Leave last known value or '--' if unsupported in current state/ECU
        }
      }
      if (!cancelled) {
        timer = setTimeout(tick, intervalMs);
      }
    };

    timer = setTimeout(tick, 250);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [intervalMs, isRunning, probes, uds]);

  return (
    <div className="rounded-xl border border-renault-border bg-[#0A0F18] p-2.5 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
          <Activity
            className={`h-3 w-3 ${
              isRunning ? 'text-emerald-400 animate-pulse' : 'text-slate-500'
            }`}
          />
          <span>Mini-monitor en vivo</span>
          {paused && connected && active && (
            <span className="rounded bg-amber-500/20 px-1.5 py-0.2 text-[9px] text-amber-300">
              Pausado (comando)
            </span>
          )}
        </div>
        <button
          type="button"
          disabled={!connected || !active}
          onClick={() => setUserPaused((p) => !p)}
          className="inline-flex items-center gap-1 rounded border border-renault-border bg-slate-800/80 px-1.5 py-0.5 text-[10px] text-slate-300 hover:border-renault-gold/60 disabled:opacity-40"
        >
          {userPaused ? <Play className="h-2.5 w-2.5" /> : <Pause className="h-2.5 w-2.5" />}
          {userPaused ? 'Reanudar' : 'Pausar'}
        </button>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
        {probes.map((p) => {
          const val = values[p.key];
          return (
            <div
              key={p.key}
              className="rounded-lg border border-slate-800 bg-renault-panel px-2.5 py-1.5"
            >
              <div className="text-[10px] text-slate-400 truncate">{p.label}</div>
              <div className="font-mono text-sm font-extrabold text-white">
                {val ?? '--'}
                <span className="ml-1 text-[10px] font-normal text-slate-400">{p.unit}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
