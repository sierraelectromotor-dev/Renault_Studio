import React from 'react';
import {
  Activity,
  BatteryCharging,
  BatteryWarning,
  CheckCircle2,
  Play,
  RotateCcw,
  Square,
  X,
} from 'lucide-react';
import type { StnDriver } from '@renault-studio/core-uds';

interface BatteryTestModalProps {
  open: boolean;
  onClose: () => void;
  driver: StnDriver | null;
  connected: boolean;
  busBusy?: boolean;
  onVoltageSample?: (volts: number) => void;
}

type TestStage = 'idle' | 'crank' | 'alternator';

interface VoltageSample {
  t: number;
  v: number;
}

function evaluateStage(
  stage: TestStage,
  stats: { min: number; max: number; last: number } | null
): { tone: 'ok' | 'warn' | 'bad' | 'neutral'; label: string; detail: string } {
  if (!stats) {
    return { tone: 'neutral', label: 'Sin medir', detail: 'Inicie el muestreo en esta etapa.' };
  }
  if (stage === 'idle') {
    if (stats.last >= 12.5) return { tone: 'ok', label: 'Batería cargada (≥ 12.5V)', detail: 'Estado de reposo saludable.' };
    if (stats.last >= 12.2) return { tone: 'warn', label: 'Carga media (12.2–12.4V)', detail: 'Recomendable conectar cargador antes de programar.' };
    return { tone: 'bad', label: 'Batería descargada (< 12.2V)', detail: 'Recargar antes de codificar o ejecutar rutinas.' };
  }
  if (stage === 'crank') {
    if (stats.min >= 10.2) return { tone: 'ok', label: `Caída óptima (mín. ${stats.min.toFixed(2)}V)`, detail: 'Buena capacidad de arranque en frío (CCA).' };
    if (stats.min >= 9.6) return { tone: 'warn', label: `Caída moderada (mín. ${stats.min.toFixed(2)}V)`, detail: 'Batería fatigada o motor de arranque con alto consumo.' };
    return { tone: 'bad', label: `Caída crítica (mín. ${stats.min.toFixed(2)}V < 9.6V)`, detail: 'Riesgo de reinicio de ECUs / fallo de arranque. Revisar batería.' };
  }
  // alternator
  if (stats.max > 14.9) return { tone: 'bad', label: `Sobrecarga (${stats.max.toFixed(2)}V > 14.9V)`, detail: 'Regulador de voltaje fuera de rango.' };
  if (stats.max >= 13.6) return { tone: 'ok', label: `Carga normal (${stats.last.toFixed(2)}V)`, detail: 'Alternador regulando dentro de 13.6–14.8V.' };
  return { tone: 'bad', label: `Carga baja (máx. ${stats.max.toFixed(2)}V)`, detail: 'Alternador no está cargando correctamente (< 13.6V).' };
}

export const BatteryTestModal: React.FC<BatteryTestModalProps> = ({
  open,
  onClose,
  driver,
  connected,
  busBusy = false,
  onVoltageSample,
}) => {
  const [stage, setStage] = React.useState<TestStage>('idle');
  const [running, setRunning] = React.useState(false);
  const [samples, setSamples] = React.useState<VoltageSample[]>([]);
  const [stageStats, setStageStats] = React.useState<
    Record<TestStage, { min: number; max: number; last: number } | null>
  >({ idle: null, crank: null, alternator: null });
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const onSampleRef = React.useRef(onVoltageSample);
  onSampleRef.current = onVoltageSample;

  React.useEffect(() => {
    if (!open || !connected) {
      setRunning(false);
    }
  }, [open, connected]);

  React.useEffect(() => {
    if (!open || !running || !connected || !driver || busBusy) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const poll = async () => {
      try {
        const v = await driver.readBatteryVoltage();
        if (cancelled) return;
        const now = Date.now();
        setSamples((prev) => [...prev.slice(-119), { t: now, v }]);
        setStageStats((prev) => {
          const cur = prev[stage];
          return {
            ...prev,
            [stage]: cur
              ? { min: Math.min(cur.min, v), max: Math.max(cur.max, v), last: v }
              : { min: v, max: v, last: v },
          };
        });
        onSampleRef.current?.(v);
        setErrorMsg(null);
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : String(err));
        }
      }
      if (!cancelled) {
        timer = setTimeout(poll, 160);
      }
    };

    poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [busBusy, connected, driver, open, running, stage]);

  if (!open) return null;

  const latest = samples.length > 0 ? samples[samples.length - 1].v : null;
  const globalMin = samples.length > 0 ? Math.min(...samples.map((s) => s.v)) : null;
  const globalMax = samples.length > 0 ? Math.max(...samples.map((s) => s.v)) : null;

  // Build SVG polyline (Y range: 8V .. 16V)
  const W = 560;
  const H = 140;
  const yMin = 8.0;
  const yMax = 16.0;
  const toY = (v: number) => {
    const clamped = Math.max(yMin, Math.min(yMax, v));
    return H - ((clamped - yMin) / (yMax - yMin)) * H;
  };
  const points =
    samples.length > 1
      ? samples
          .map((s, i) => `${((i / (samples.length - 1)) * W).toFixed(1)},${toY(s.v).toFixed(1)}`)
          .join(' ')
      : '';

  const stages: Array<{ id: TestStage; title: string; hint: string }> = [
    { id: 'idle', title: '1. Reposo (KOEO)', hint: 'Contacto ON, motor apagado y consumidores apagados.' },
    { id: 'crank', title: '2. Arranque (Caída)', hint: 'Pulse Iniciar y dé marcha al motor. Captura el mínimo V.' },
    { id: 'alternator', title: '3. Alternador (Carga)', hint: 'Motor encendido a 1500–2000 RPM (ideal 13.8–14.6V).' },
  ];

  const handleReset = () => {
    setSamples([]);
    setStageStats({ idle: null, crank: null, alternator: null });
    setErrorMsg(null);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={() => {
        setRunning(false);
        onClose();
      }}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl border border-renault-border bg-renault-panel shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-renault-border bg-renault-card px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <BatteryCharging className="h-5 w-5 text-renault-gold" />
            <div>
              <h2 className="text-sm font-bold text-white">
                Prueba de Batería, Arranque y Alternador (AT RV)
              </h2>
              <p className="text-[11px] text-slate-400">
                Muestreo rápido directo del adaptador OBD2 (~6 Hz). Pausa otras lecturas durante la prueba.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              setRunning(false);
              onClose();
            }}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Stage selector */}
          <div className="grid gap-2 sm:grid-cols-3">
            {stages.map((st) => {
              const ev = evaluateStage(st.id, stageStats[st.id]);
              const active = stage === st.id;
              return (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setStage(st.id)}
                  className={`rounded-xl border p-2.5 text-left transition ${
                    active
                      ? 'border-renault-gold bg-renault-gold/10'
                      : 'border-renault-border bg-renault-card/50 hover:border-slate-600'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs font-bold text-white">{st.title}</span>
                    {ev.tone === 'ok' && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />}
                    {ev.tone === 'warn' && <BatteryWarning className="h-3.5 w-3.5 text-amber-400 shrink-0" />}
                    {ev.tone === 'bad' && <BatteryWarning className="h-3.5 w-3.5 text-rose-400 shrink-0" />}
                  </div>
                  <div
                    className={`mt-1 text-[10px] font-semibold ${
                      ev.tone === 'ok'
                        ? 'text-emerald-300'
                        : ev.tone === 'warn'
                        ? 'text-amber-300'
                        : ev.tone === 'bad'
                        ? 'text-rose-300'
                        : 'text-slate-400'
                    }`}
                  >
                    {ev.label}
                  </div>
                </button>
              );
            })}
          </div>

          <div className="rounded-lg border border-slate-700/80 bg-slate-900/70 px-3 py-2 text-xs text-slate-300">
            <strong className="text-renault-gold">Instrucción:</strong>{' '}
            {stages.find((s) => s.id === stage)?.hint}
          </div>

          {/* Live Readout + Min/Max */}
          <div className="grid grid-cols-3 gap-2.5">
            <div className="rounded-xl border border-renault-border bg-[#0A0F18] p-3 text-center">
              <div className="text-[10px] uppercase tracking-wider text-slate-400">Actual</div>
              <div
                className={`mt-0.5 font-mono text-2xl font-black ${
                  latest === null
                    ? 'text-slate-500'
                    : latest < 9.6 || latest > 14.9
                    ? 'text-rose-400'
                    : latest < 12.2
                    ? 'text-amber-300'
                    : 'text-emerald-400'
                }`}
              >
                {latest !== null ? `${latest.toFixed(2)} V` : '--.-- V'}
              </div>
            </div>
            <div className="rounded-xl border border-renault-border bg-[#0A0F18] p-3 text-center">
              <div className="text-[10px] uppercase tracking-wider text-slate-400">Mínimo (Caída)</div>
              <div
                className={`mt-0.5 font-mono text-xl font-bold ${
                  globalMin !== null && globalMin < 9.6 ? 'text-rose-400' : 'text-sky-300'
                }`}
              >
                {globalMin !== null ? `${globalMin.toFixed(2)} V` : '--.-- V'}
              </div>
            </div>
            <div className="rounded-xl border border-renault-border bg-[#0A0F18] p-3 text-center">
              <div className="text-[10px] uppercase tracking-wider text-slate-400">Máximo (Pico)</div>
              <div
                className={`mt-0.5 font-mono text-xl font-bold ${
                  globalMax !== null && globalMax > 14.9 ? 'text-rose-400' : 'text-amber-300'
                }`}
              >
                {globalMax !== null ? `${globalMax.toFixed(2)} V` : '--.-- V'}
              </div>
            </div>
          </div>

          {/* Live SVG Graph */}
          <div className="rounded-xl border border-renault-border bg-[#0A0F18] p-3">
            <div className="flex items-center justify-between text-[10px] text-slate-400 mb-1.5">
              <span className="inline-flex items-center gap-1">
                <Activity className={`h-3 w-3 ${running ? 'text-emerald-400 animate-pulse' : 'text-slate-500'}`} />
                Oscilograma de voltaje (8V – 16V) · {samples.length} muestras
              </span>
              <span className="font-mono">
                <span className="text-emerald-400">14.4V</span> ·{' '}
                <span className="text-sky-400">12.6V</span> ·{' '}
                <span className="text-rose-400">9.6V</span>
              </span>
            </div>
            <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-36 overflow-visible">
              {/* Reference lines */}
              {[
                { v: 14.4, color: '#34d399' },
                { v: 12.6, color: '#38bdf8' },
                { v: 9.6, color: '#fb7185' },
              ].map((ref) => (
                <g key={ref.v}>
                  <line
                    x1={0}
                    y1={toY(ref.v)}
                    x2={W}
                    y2={toY(ref.v)}
                    stroke={ref.color}
                    strokeOpacity={0.35}
                    strokeDasharray="4 4"
                    strokeWidth={1}
                  />
                  <text
                    x={4}
                    y={toY(ref.v) - 3}
                    fill={ref.color}
                    fontSize={9}
                    fontFamily="monospace"
                    opacity={0.75}
                  >
                    {ref.v}V
                  </text>
                </g>
              ))}
              {points && (
                <polyline
                  fill="none"
                  stroke="#facc15"
                  strokeWidth={2.2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  points={points}
                />
              )}
            </svg>
          </div>

          {errorMsg && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
              {errorMsg}
            </div>
          )}

          {/* Controls */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center gap-1.5 rounded-lg border border-renault-border bg-renault-card px-3 py-2 text-xs font-semibold text-slate-200 hover:border-renault-gold/60"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reiniciar
            </button>
            <div className="flex items-center gap-2">
              {!running ? (
                <button
                  type="button"
                  disabled={!connected || !driver || busBusy}
                  onClick={() => setRunning(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-renault-gold px-4 py-2 text-xs font-bold text-slate-950 hover:bg-yellow-300 disabled:opacity-40"
                >
                  <Play className="h-3.5 w-3.5 fill-current" />
                  Iniciar muestreo
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setRunning(false)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/50 bg-rose-500/20 px-4 py-2 text-xs font-bold text-rose-200 hover:bg-rose-500/30"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                  Detener
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
