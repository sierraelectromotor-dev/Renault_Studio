import React from 'react';
import { Layers, Pause, Play, X } from 'lucide-react';

export interface CombinedSeries {
  id: string;
  label: string;
  shortCode: string;
  unit: string;
  decimals: number;
  samples: number[];
  latestDisplay: string;
  min: number | null;
  max: number | null;
}

interface CombinedGraphModalProps {
  open: boolean;
  onClose: () => void;
  series: CombinedSeries[];
  streaming: boolean;
  onToggleStreaming: () => void;
}

// High-contrast palette readable on both light (#e2e8f0) and dark (#0A0F18) chart canvases
const TRACE_COLORS = [
  '#d97706', // amber
  '#0284c7', // sky
  '#059669', // emerald
  '#e11d48', // rose
  '#7c3aed', // violet
  '#ea580c', // orange
  '#0891b2', // cyan
  '#4f46e5', // indigo
];

function fmtVal(n: number | null | undefined, decimals: number): string {
  if (n === null || n === undefined || Number.isNaN(n)) return '--';
  return decimals === 0 ? Math.round(n).toString() : n.toFixed(decimals);
}

export const CombinedGraphModal: React.FC<CombinedGraphModalProps> = ({
  open,
  onClose,
  series,
  streaming,
  onToggleStreaming,
}) => {
  const sameUnit = React.useMemo(() => {
    const units = new Set(series.map((s) => s.unit.trim()).filter(Boolean));
    return units.size === 1 && series.every((s) => s.unit.trim().length > 0);
  }, [series]);

  const [scaleMode, setScaleMode] = React.useState<'normalized' | 'shared'>('normalized');
  const [hiddenIds, setHiddenIds] = React.useState<Set<string>>(new Set());
  const [hoverFrac, setHoverFrac] = React.useState<number | null>(null);
  const svgRef = React.useRef<SVGSVGElement | null>(null);

  // Auto-select shared scale when all signals share the exact same unit
  React.useEffect(() => {
    if (open) {
      setScaleMode(sameUnit ? 'shared' : 'normalized');
      setHiddenIds(new Set());
      setHoverFrac(null);
    }
  }, [open, sameUnit]);

  if (!open) return null;

  const visibleSeries = series
    .map((s, idx) => ({ ...s, color: TRACE_COLORS[idx % TRACE_COLORS.length] }))
    .filter((s) => !hiddenIds.has(s.id));

  const maxLen = Math.max(0, ...visibleSeries.map((s) => s.samples.length));
  const hoverIdx =
    hoverFrac !== null && maxLen > 1
      ? Math.max(0, Math.min(maxLen - 1, Math.round(hoverFrac * (maxLen - 1))))
      : null;

  // Shared bounds across all visible traces
  let sharedMin = Infinity;
  let sharedMax = -Infinity;
  for (const s of visibleSeries) {
    for (const v of s.samples) {
      if (v < sharedMin) sharedMin = v;
      if (v > sharedMax) sharedMax = v;
    }
  }
  if (!Number.isFinite(sharedMin) || !Number.isFinite(sharedMax)) {
    sharedMin = 0;
    sharedMax = 100;
  }
  const sharedPad =
    sharedMax === sharedMin ? Math.max(Math.abs(sharedMax) * 0.1, 1) : (sharedMax - sharedMin) * 0.08;
  const sMin = sharedMin - sharedPad;
  const sMax = sharedMax + sharedPad;
  const sSpan = sMax - sMin || 1;

  // Chart layout geometry
  const W = 900;
  const H = 320;
  const padLeft = scaleMode === 'shared' ? 54 : 38;
  const padRight = 108; // room for live value tag badges on the right
  const padTop = 18;
  const padBottom = 22;
  const plotW = W - padLeft - padRight;
  const plotH = H - padTop - padBottom;

  // Sample getter right-aligned to maxLen (so shorter traces end at the right edge = "now")
  const getSampleAt = (samples: number[], globalIdx: number): number | null => {
    if (samples.length === 0) return null;
    const offset = maxLen - samples.length;
    const localIdx = globalIdx - offset;
    if (localIdx < 0 || localIdx >= samples.length) return null;
    return samples[localIdx];
  };

  const toX = (globalIdx: number) =>
    maxLen <= 1 ? padLeft + plotW : padLeft + (globalIdx / (maxLen - 1)) * plotW;

  const computedTraces = visibleSeries.map((s) => {
    let lo = sMin;
    let span = sSpan;
    if (scaleMode === 'normalized') {
      const rMin = s.samples.length > 0 ? Math.min(...s.samples) : 0;
      const rMax = s.samples.length > 0 ? Math.max(...s.samples) : 1;
      const pad = rMax === rMin ? Math.max(Math.abs(rMax) * 0.1, 1) : (rMax - rMin) * 0.08;
      lo = rMin - pad;
      span = rMax + pad - lo || 1;
    }
    const toY = (v: number) => padTop + plotH - ((v - lo) / span) * plotH;

    const coords: Array<{ x: number; y: number; v: number; gIdx: number }> = [];
    const offset = maxLen - s.samples.length;
    for (let i = 0; i < s.samples.length; i++) {
      const v = s.samples[i];
      coords.push({ x: toX(offset + i), y: toY(v), v, gIdx: offset + i });
    }
    const polyline = coords.map((c) => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
    const lastCoord = coords.length > 0 ? coords[coords.length - 1] : null;
    const hoverVal = hoverIdx !== null ? getSampleAt(s.samples, hoverIdx) : null;
    const hoverCoord =
      hoverIdx !== null && hoverVal !== null ? { x: toX(hoverIdx), y: toY(hoverVal), v: hoverVal } : null;

    return { ...s, polyline, lastCoord, hoverCoord };
  });

  // Anti-overlap vertical nudging for right-edge value badges
  const rightLabels = computedTraces
    .filter((t) => t.lastCoord !== null)
    .map((t) => ({
      id: t.id,
      color: t.color,
      rawY: t.lastCoord!.y,
      y: t.lastCoord!.y,
      text: `${fmtVal(t.lastCoord!.v, t.decimals)}${t.unit ? ` ${t.unit}` : ''}`,
    }))
    .sort((a, b) => a.rawY - b.rawY);

  const minGap = 20;
  for (let i = 1; i < rightLabels.length; i++) {
    if (rightLabels[i].y - rightLabels[i - 1].y < minGap) {
      rightLabels[i].y = rightLabels[i - 1].y + minGap;
    }
  }
  if (rightLabels.length > 0 && rightLabels[rightLabels.length - 1].y > padTop + plotH) {
    rightLabels[rightLabels.length - 1].y = padTop + plotH;
    for (let i = rightLabels.length - 2; i >= 0; i--) {
      if (rightLabels[i + 1].y - rightLabels[i].y < minGap) {
        rightLabels[i].y = rightLabels[i + 1].y - minGap;
      }
    }
  }

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!svgRef.current || maxLen < 2) return;
    const rect = svgRef.current.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * W;
    const frac = (relX - padLeft) / plotW;
    if (frac < 0 || frac > 1) {
      setHoverFrac(null);
      return;
    }
    setHoverFrac(frac);
  };

  const toggleHidden = (id: string) => {
    setHiddenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const gridTicks = [0, 0.25, 0.5, 0.75, 1];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-5 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex max-h-[92vh] w-full max-w-5xl flex-col rounded-2xl border border-renault-border bg-renault-panel shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-renault-border bg-renault-card px-5 py-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Layers className="h-5 w-5 text-renault-gold shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-white truncate">
                Gráfica Combinada ({series.length} señales)
              </h2>
              <p className="text-[11px] text-slate-400">
                Pase el cursor sobre la gráfica para comparar valores exactos en el mismo instante.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Scale Mode Toggle */}
            <div className="inline-flex rounded-lg border border-renault-border bg-renault-slate p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setScaleMode('normalized')}
                title="Cada señal se ajusta de 0% a 100% según su propio rango (ideal para unidades distintas)"
                className={`rounded-md px-2.5 py-1 font-semibold transition ${
                  scaleMode === 'normalized'
                    ? 'bg-renault-gold text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                Escala independiente
              </button>
              <button
                type="button"
                onClick={() => setScaleMode('shared')}
                title="Todas las señales comparten el mismo eje Y numérico (ideal para misma unidad, ej. real vs consigna)"
                className={`rounded-md px-2.5 py-1 font-semibold transition ${
                  scaleMode === 'shared'
                    ? 'bg-renault-gold text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                Escala compartida
              </button>
            </div>

            <button
              type="button"
              onClick={onToggleStreaming}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-bold transition ${
                streaming
                  ? 'border-rose-500/50 bg-rose-500/20 text-rose-200 hover:bg-rose-500/30'
                  : 'border-emerald-500/50 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
              }`}
            >
              {streaming ? (
                <>
                  <Pause className="h-3 w-3 fill-current" /> Pausar
                </>
              ) : (
                <>
                  <Play className="h-3 w-3 fill-current" /> Reanudar
                </>
              )}
            </button>

            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {/* Interactive Numeric Label Tags */}
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {series.map((s, idx) => {
              const color = TRACE_COLORS[idx % TRACE_COLORS.length];
              const isHidden = hiddenIds.has(s.id);
              const sampledAtHover = hoverIdx !== null ? getSampleAt(s.samples, hoverIdx) : null;
              const shownValue =
                hoverIdx !== null
                  ? sampledAtHover !== null
                    ? fmtVal(sampledAtHover, s.decimals)
                    : '--'
                  : s.latestDisplay;

              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => toggleHidden(s.id)}
                  title={isHidden ? 'Mostrar trazo en la gráfica' : 'Ocultar trazo temporalmente'}
                  className={`flex items-center justify-between gap-2 rounded-xl border border-l-4 px-3 py-2 text-left transition ${
                    isHidden
                      ? 'border-renault-border bg-renault-card/40 opacity-45'
                      : 'border-renault-border bg-renault-card'
                  }`}
                  style={{ borderLeftColor: color }}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className="h-2.5 w-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: color }}
                      />
                      <span className="text-xs font-bold text-white truncate">{s.label}</span>
                    </div>
                    <div className="mt-0.5 font-mono text-[10px] text-slate-400 truncate">
                      {s.shortCode} · Mín {fmtVal(s.min, s.decimals)} / Máx {fmtVal(s.max, s.decimals)}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <span className="font-mono text-base font-black text-white tabular-nums">
                      {shownValue}
                    </span>
                    {s.unit && (
                      <span className="ml-1 text-[11px] font-semibold text-slate-400">
                        {s.unit}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Combined SVG Oscilloscope Plot */}
          <div className="rounded-xl border border-renault-border bg-[#0A0F18] p-3">
            <div className="mb-1.5 flex items-center justify-between text-[10px] font-mono text-slate-400">
              <span>
                {scaleMode === 'normalized'
                  ? 'Eje Y: 0% – 100% relativo al rango de cada señal'
                  : `Eje Y compartido: ${fmtVal(sMin, 1)} – ${fmtVal(sMax, 1)} ${series[0]?.unit ?? ''}`}
              </span>
              <span>
                {hoverIdx !== null
                  ? `Cursor: muestra #${hoverIdx + 1} de ${maxLen}`
                  : `${maxLen} muestras recientes`}
              </span>
            </div>

            {maxLen < 2 ? (
              <div className="flex h-64 items-center justify-center text-xs text-slate-400">
                Esperando al menos 2 muestras en vivo para trazar las curvas combinadas...
              </div>
            ) : (
              <svg
                ref={svgRef}
                viewBox={`0 0 ${W} ${H}`}
                className="w-full h-[300px] sm:h-[340px] select-none cursor-crosshair"
                onMouseMove={handleMouseMove}
                onMouseLeave={() => setHoverFrac(null)}
              >
                {/* Horizontal gridlines + Y labels */}
                {gridTicks.map((t) => {
                  const y = padTop + plotH - t * plotH;
                  const lbl =
                    scaleMode === 'normalized'
                      ? `${Math.round(t * 100)}%`
                      : fmtVal(sMin + t * sSpan, 1);
                  return (
                    <g key={t}>
                      <line
                        x1={padLeft}
                        y1={y}
                        x2={padLeft + plotW}
                        y2={y}
                        stroke="#64748b"
                        strokeOpacity={0.3}
                        strokeDasharray="4 4"
                        strokeWidth={1}
                      />
                      <text
                        x={padLeft - 6}
                        y={y + 3}
                        textAnchor="end"
                        fill="#64748b"
                        fontSize={10}
                        fontFamily="monospace"
                      >
                        {lbl}
                      </text>
                    </g>
                  );
                })}

                {/* Traces */}
                {computedTraces.map((t) =>
                  t.polyline ? (
                    <g key={t.id}>
                      <polyline
                        fill="none"
                        stroke={t.color}
                        strokeWidth={2.5}
                        strokeLinejoin="round"
                        strokeLinecap="round"
                        points={t.polyline}
                      />
                      {t.lastCoord && hoverIdx === null && (
                        <circle
                          cx={t.lastCoord.x}
                          cy={t.lastCoord.y}
                          r={3.8}
                          fill={t.color}
                        />
                      )}
                      {t.hoverCoord && (
                        <circle
                          cx={t.hoverCoord.x}
                          cy={t.hoverCoord.y}
                          r={4.8}
                          fill={t.color}
                          stroke="#ffffff"
                          strokeWidth={1.5}
                        />
                      )}
                    </g>
                  ) : null
                )}

                {/* Hover vertical crosshair */}
                {hoverIdx !== null && (
                  <line
                    x1={toX(hoverIdx)}
                    y1={padTop}
                    x2={toX(hoverIdx)}
                    y2={padTop + plotH}
                    stroke="#64748b"
                    strokeWidth={1.2}
                    strokeDasharray="3 3"
                  />
                )}

                {/* Right-edge floating numeric tag badges */}
                {rightLabels.map((rl) => (
                  <g key={rl.id} transform={`translate(${padLeft + plotW + 6}, ${rl.y})`}>
                    <rect
                      x={0}
                      y={-9}
                      width={padRight - 10}
                      height={18}
                      rx={4}
                      fill={rl.color}
                    />
                    <text
                      x={(padRight - 10) / 2}
                      y={3.5}
                      textAnchor="middle"
                      fill="#ffffff"
                      fontSize={10}
                      fontWeight="bold"
                      fontFamily="monospace"
                    >
                      {rl.text}
                    </text>
                  </g>
                ))}
              </svg>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
