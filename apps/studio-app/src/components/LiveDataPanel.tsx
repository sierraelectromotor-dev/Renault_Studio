import React from 'react';
import {
  Activity,
  FileCode2,
  LineChart,
  List,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Upload,
} from 'lucide-react';
import {
  LiveDataReader,
  type DdtEcuDatabase,
  type DdtMatchCandidate,
  type EcuDefinition,
  type LiveParameterDef,
  type LiveReading,
  type UdsEngine,
} from '@renault-studio/core-uds';

interface LiveDataPanelProps {
  ecu: EcuDefinition;
  uds: UdsEngine | null;
  connected: boolean;
  busBusy?: boolean;
  embedded?: boolean;
  pauseSignal?: number;
  onStreamingChange?: (streaming: boolean) => void;
  ddtDb?: DdtEcuDatabase | null;
  ddtCandidates?: DdtMatchCandidate[];
  ddtLoading?: boolean;
  onSelectDdtFile?: (fileName: string) => void;
  onImportDdtXml?: (xmlText: string, fileName: string) => void;
}

interface ParamHistory {
  reading: LiveReading;
  min: number | null;
  max: number | null;
  samples: number[];
  errorText?: string;
}

const MAX_GRAPH_SAMPLES = 60;
const DEFAULT_POLL_WINDOW = 15;
const GRAPH_COLORS = [
  '#FFCC00',
  '#38BDF8',
  '#34D399',
  '#FB7185',
  '#A78BFA',
  '#FB923C',
];

const LiveWaveformChart: React.FC<{
  samples: number[];
  color: string;
  decimals: number;
  unit: string;
  errorText?: string;
}> = ({ samples, color, decimals, unit, errorText }) => {
  const fmt = (n: number) => (decimals === 0 ? Math.round(n).toString() : n.toFixed(decimals));

  if (samples.length < 2) {
    return (
      <div className="flex h-28 items-center justify-center rounded-lg border border-renault-border/50 bg-[#080C13] px-3 text-center text-[11px] text-slate-400">
        {errorText ? (
          <span className="text-amber-300">ECU respondió: {errorText}</span>
        ) : (
          <span>Esperando muestras en vivo...</span>
        )}
      </div>
    );
  }

  const rawMin = Math.min(...samples);
  const rawMax = Math.max(...samples);
  const pad = rawMax === rawMin ? Math.max(Math.abs(rawMax) * 0.1, 1) : (rawMax - rawMin) * 0.1;
  const yMin = rawMin - pad;
  const yMax = rawMax + pad;
  const span = yMax - yMin || 1;

  const w = 520;
  const h = 112;
  const pts = samples
    .map((v, i) => {
      const x = (i / Math.max(samples.length - 1, 1)) * w;
      const y = h - 8 - ((v - yMin) / span) * (h - 16);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const areaPts = `0,${h} ${pts} ${w},${h}`;

  return (
    <div className="relative rounded-lg border border-renault-border/60 bg-[#080C13] px-2.5 py-2">
      <div className="mb-1 flex items-center justify-between font-mono text-[10px] text-slate-500">
        <span>
          Máx: {fmt(rawMax)} {unit}
        </span>
        <span>{samples.length} muestras</span>
        <span>
          Mín: {fmt(rawMin)} {unit}
        </span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" className="h-24 w-full">
        <line x1="0" y1={h * 0.25} x2={w} y2={h * 0.25} stroke="#1E293B" strokeDasharray="3 3" />
        <line x1="0" y1={h * 0.5} x2={w} y2={h * 0.5} stroke="#1E293B" strokeDasharray="3 3" />
        <line x1="0" y1={h * 0.75} x2={w} y2={h * 0.75} stroke="#1E293B" strokeDasharray="3 3" />
        <polygon fill={color} fillOpacity="0.10" points={areaPts} />
        <polyline
          fill="none"
          stroke={color}
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          points={pts}
        />
      </svg>
    </div>
  );
};

export const LiveDataPanel: React.FC<LiveDataPanelProps> = ({
  ecu,
  uds,
  connected,
  busBusy = false,
  embedded = false,
  pauseSignal = 0,
  onStreamingChange,
  ddtDb = null,
  ddtCandidates = [],
  ddtLoading = false,
  onSelectDdtFile,
  onImportDdtXml,
}) => {
  const [discovering, setDiscovering] = React.useState(false);
  const [streaming, setStreaming] = React.useState(false);
  const [dataSource, setDataSource] = React.useState<'ddt' | 'obd'>('ddt');
  const [viewMode, setViewMode] = React.useState<'list' | 'graph'>('list');
  const [intervalMs, setIntervalMs] = React.useState<number>(350);
  const [searchText, setSearchText] = React.useState('');
  const [selectedCategory, setSelectedCategory] = React.useState<string>('ALL');
  const [visibleLimit, setVisibleLimit] = React.useState<number>(150);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const [obdParams, setObdParams] = React.useState<LiveParameterDef[]>([]);
  const [graphIds, setGraphIds] = React.useState<string[]>([]);
  const [historyMap, setHistoryMap] = React.useState<Record<string, ParamHistory>>({});
  const [hz, setHz] = React.useState<number | null>(null);

  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const stopFlagRef = React.useRef(false);
  const discoveredObdEcuRef = React.useRef<string | null>(null);
  const preReadDdtFileRef = React.useRef<string | null>(null);
  const discoverSeqRef = React.useRef(0);

  const ddtParams = React.useMemo<LiveParameterDef[]>(() => {
    if (!ddtDb) return [];
    const vbat: LiveParameterDef = {
      id: 'adapter_vbat',
      name: 'Voltaje Batería (OBD)',
      shortCode: 'ATRV',
      source: 'adapter_rv',
      commandHex: 'ATRV',
      unit: 'V',
      category: 'Eléctrico',
      numeric: true,
      decimals: 1,
    };
    return [vbat, ...LiveDataReader.fromDdtParameters(ddtDb.parameters)];
  }, [ddtDb]);

  // Automatically prefer Renault DDT2000 when a matching ECU XML is loaded
  React.useEffect(() => {
    if (ddtDb && ddtDb.parameters.length > 0) {
      setDataSource('ddt');
      setSelectedCategory('ALL');
      setGraphIds([]);
    } else if (!ddtLoading) {
      setDataSource('obd');
    }
  }, [ddtDb, ddtLoading]);

  const activeCatalog = dataSource === 'ddt' && ddtParams.length > 0 ? ddtParams : obdParams;

  const categories = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of activeCatalog) {
      counts.set(p.category, (counts.get(p.category) ?? 0) + 1);
    }
    return Array.from(counts.entries());
  }, [activeCatalog]);

  const filteredList = React.useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return activeCatalog.filter((p) => {
      if (selectedCategory !== 'ALL' && p.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.comment?.toLowerCase().includes(q) ?? false) ||
        p.shortCode.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q)
      );
    });
  }, [activeCatalog, searchText, selectedCategory]);

  const activeCatalogRef = React.useRef<LiveParameterDef[]>(activeCatalog);
  activeCatalogRef.current = activeCatalog;
  const filteredListRef = React.useRef<LiveParameterDef[]>(filteredList);
  filteredListRef.current = filteredList;
  const graphIdsRef = React.useRef<string[]>(graphIds);
  graphIdsRef.current = graphIds;
  const intervalMsRef = React.useRef<number>(intervalMs);
  intervalMsRef.current = intervalMs;

  const onStreamingChangeRef = React.useRef(onStreamingChange);
  onStreamingChangeRef.current = onStreamingChange;

  const setStreamingSafe = React.useCallback((next: boolean) => {
    setStreaming(next);
    onStreamingChangeRef.current?.(next);
  }, []);

  React.useEffect(() => {
    if (pauseSignal > 0) {
      stopFlagRef.current = true;
      setStreamingSafe(false);
    }
  }, [pauseSignal, setStreamingSafe]);

  const mergeReading = React.useCallback((r: LiveReading) => {
    setHistoryMap((prev) => {
      const existing = prev[r.id];
      if (!r.ok) {
        return {
          ...prev,
          [r.id]: {
            reading: existing?.reading ?? r,
            min: existing?.min ?? null,
            max: existing?.max ?? null,
            samples: existing?.samples ?? [],
            errorText: r.errorText ?? 'Sin respuesta',
          },
        };
      }
      const num = r.numericValue;
      const nextSamples =
        num !== null
          ? [...(existing?.samples ?? []), num].slice(-MAX_GRAPH_SAMPLES)
          : existing?.samples ?? [];
      return {
        ...prev,
        [r.id]: {
          reading: r,
          min:
            num !== null
              ? existing?.min !== null && existing?.min !== undefined
                ? Math.min(existing.min, num)
                : num
              : existing?.min ?? null,
          max:
            num !== null
              ? existing?.max !== null && existing?.max !== undefined
                ? Math.max(existing.max, num)
                : num
              : existing?.max ?? null,
          samples: nextSamples,
          errorText: undefined,
        },
      };
    });
  }, []);

  // Discover OBD-II Mode 01 + static DIDs once per ECU (only when OBD mode is active or no DDT db)
  const discoverObdForEcu = React.useCallback(async () => {
    if (!uds || !connected || busBusy) return;
    const mySeq = ++discoverSeqRef.current;
    stopFlagRef.current = true;
    setStreamingSafe(false);
    setDiscovering(true);
    setErrorMsg(null);

    try {
      const reader = new LiveDataReader(uds);
      const { parameters, initialReadings } = await reader.discoverParameters(ecu);
      if (discoverSeqRef.current !== mySeq) return;
      setObdParams(parameters);
      for (const r of Object.values(initialReadings)) {
        mergeReading(r);
      }
      for (const p of parameters) {
        if (discoverSeqRef.current !== mySeq) return;
        if (initialReadings[p.id]) continue;
        const r = await reader.readSingleParameter(p);
        if (discoverSeqRef.current !== mySeq) return;
        mergeReading(r);
      }
    } catch (err) {
      if (discoverSeqRef.current === mySeq) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (discoverSeqRef.current === mySeq) {
        setDiscovering(false);
      }
    }
  }, [busBusy, connected, ecu, mergeReading, setStreamingSafe, uds]);

  // Reset on disconnect / pause on busBusy
  React.useEffect(() => {
    if (!connected) {
      discoveredObdEcuRef.current = null;
      preReadDdtFileRef.current = null;
      stopFlagRef.current = true;
      setStreamingSafe(false);
      setObdParams([]);
      setGraphIds([]);
      setHistoryMap({});
      setHz(null);
      return;
    }
    if (busBusy) {
      stopFlagRef.current = true;
      setStreamingSafe(false);
      return;
    }
    if (dataSource === 'obd' && !ddtLoading && discoveredObdEcuRef.current !== ecu.id) {
      discoveredObdEcuRef.current = ecu.id;
      discoverObdForEcu();
    }
    return () => {
      stopFlagRef.current = true;
    };
  }, [connected, busBusy, dataSource, ddtLoading, ecu.id, discoverObdForEcu, setStreamingSafe]);

  // Quick initial snapshot of first 12 DDT2000 parameters when a DDT2000 ECU file loads
  React.useEffect(() => {
    if (!connected || busBusy || !uds || dataSource !== 'ddt' || !ddtDb || ddtParams.length === 0) {
      return;
    }
    const key = `${ecu.id}:${ddtDb.fileName}`;
    if (preReadDdtFileRef.current === key) return;
    preReadDdtFileRef.current = key;

    let cancelled = false;
    (async () => {
      const reader = new LiveDataReader(uds);
      const initialSlice = ddtParams.slice(0, 12);
      await reader
        .pollParameters(
          ecu,
          initialSlice,
          () => cancelled,
          (r) => {
            if (!cancelled) mergeReading(r);
          }
        )
        .catch(() => undefined);
    })();

    return () => {
      cancelled = true;
    };
  }, [busBusy, connected, dataSource, ddtDb, ddtParams, ecu, mergeReading, uds]);

  const resolvePollTargets = (): LiveParameterDef[] => {
    // If user marked checkboxes, always poll ONLY checked params (super fast in both List & Graph!)
    if (graphIdsRef.current.length > 0) {
      return activeCatalogRef.current.filter((p) => graphIdsRef.current.includes(p.id));
    }
    // Otherwise poll up to DEFAULT_POLL_WINDOW currently visible/filtered rows
    return filteredListRef.current.slice(0, DEFAULT_POLL_WINDOW);
  };

  const handleStartStreaming = async () => {
    if (!uds || !connected || busBusy || streaming) return;
    const reader = new LiveDataReader(uds);
    stopFlagRef.current = false;
    setStreamingSafe(true);
    setErrorMsg(null);

    try {
      while (!stopFlagRef.current) {
        const targets = resolvePollTargets();
        if (targets.length === 0) break;

        const cycleStart = Date.now();
        await reader.pollParameters(
          ecu,
          targets,
          () => stopFlagRef.current,
          (r) => {
            if (!stopFlagRef.current) mergeReading(r);
          }
        );
        if (stopFlagRef.current) break;

        const elapsed = Date.now() - cycleStart;
        const waitMs = Math.max(40, intervalMsRef.current - elapsed);
        const totalCycle = Math.max(elapsed + waitMs, 1);
        setHz(Number((1000 / totalCycle).toFixed(1)));

        await new Promise((r) => setTimeout(r, waitMs));
      }
    } catch (err) {
      if (!stopFlagRef.current) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setStreamingSafe(false);
    }
  };

  const handleStopStreaming = () => {
    stopFlagRef.current = true;
    setStreamingSafe(false);
  };

  const handleSingleSnapshot = async () => {
    if (!uds || !connected || busBusy || streaming) return;
    const targets =
      graphIds.length > 0
        ? activeCatalog.filter((p) => graphIds.includes(p.id))
        : filteredList.slice(0, 20);
    if (targets.length === 0) return;

    setErrorMsg(null);
    try {
      const reader = new LiveDataReader(uds);
      await reader.pollParameters(ecu, targets, undefined, mergeReading);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const toggleGraphParam = (id: string) => {
    setGraphIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleResetHistory = () => {
    setHistoryMap((prev) => {
      const reset: Record<string, ParamHistory> = {};
      for (const [k, v] of Object.entries(prev)) {
        reset[k] = {
          reading: v.reading,
          min: v.reading.numericValue,
          max: v.reading.numericValue,
          samples: v.reading.numericValue !== null ? [v.reading.numericValue] : [],
        };
      }
      return reset;
    });
  };

  const handleXmlFileChosen = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !onImportDdtXml) return;
    try {
      const text = await file.text();
      onImportDdtXml(text, file.name);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      e.target.value = '';
    }
  };

  React.useEffect(() => {
    setVisibleLimit(150);
  }, [searchText, selectedCategory, dataSource, ddtDb?.fileName]);

  const displayedRows = React.useMemo(
    () => filteredList.slice(0, visibleLimit),
    [filteredList, visibleLimit]
  );

  const graphParams = activeCatalog.filter((p) => graphIds.includes(p.id));
  const controlsDisabled = !connected || busBusy || discovering || ddtLoading;

  return (
    <div className="rounded-xl border border-renault-border bg-renault-panel overflow-hidden">
      {/* Toolbar */}
      <div className="border-b border-renault-border bg-renault-card/50 px-4 py-2.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <Activity
              className={`h-4 w-4 shrink-0 ${
                streaming ? 'text-emerald-400 animate-pulse' : 'text-renault-gold'
              }`}
            />
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200 truncate">
              {embedded ? 'Datos en Vivo' : `Datos en Vivo — ${ecu.displayName}`}
            </h3>
            <span className="rounded-full bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-300">
              {activeCatalog.length}
            </span>
            {streaming && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 border border-emerald-500/35 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-ping" />
                En vivo{hz ? ` · ${hz} Hz` : ''}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {/* List / Graph Mode Switcher */}
            <div className="inline-flex rounded-lg border border-renault-border bg-renault-slate p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className={`inline-flex items-center gap-1 rounded px-2 py-1 font-semibold transition ${
                  viewMode === 'list'
                    ? 'bg-renault-card text-white'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                <List className="h-3 w-3" />
                Lista
              </button>
              <button
                type="button"
                onClick={() => setViewMode('graph')}
                disabled={graphIds.length === 0}
                title={
                  graphIds.length === 0
                    ? 'Marque uno o más parámetros con el checkbox para graficar'
                    : 'Ver parámetros seleccionados en modo gráfico'
                }
                className={`inline-flex items-center gap-1 rounded px-2 py-1 font-semibold transition disabled:opacity-35 ${
                  viewMode === 'graph'
                    ? 'bg-renault-gold text-slate-950'
                    : graphIds.length > 0
                    ? 'text-renault-gold hover:bg-renault-gold/15'
                    : 'text-slate-400'
                }`}
              >
                <LineChart className="h-3 w-3" />
                Gráfico ({graphIds.length})
              </button>
            </div>

            <select
              aria-label="Intervalo de muestreo"
              value={intervalMs}
              onChange={(e) => setIntervalMs(Number(e.target.value))}
              className="rounded-lg border border-renault-border bg-renault-card px-2 py-1 text-[11px] text-slate-200 focus:border-renault-gold focus:outline-none"
            >
              <option value={200}>200 ms</option>
              <option value={350}>350 ms</option>
              <option value={500}>500 ms</option>
              <option value={1000}>1 s</option>
            </select>

            {!streaming ? (
              <button
                onClick={handleStartStreaming}
                disabled={controlsDisabled || activeCatalog.length === 0}
                className="inline-flex items-center gap-1 rounded-lg bg-renault-gold px-3 py-1 text-xs font-bold text-slate-950 hover:bg-yellow-300 transition disabled:opacity-40"
              >
                <Play className="h-3 w-3 fill-current" />
                Iniciar
              </button>
            ) : (
              <button
                onClick={handleStopStreaming}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-500/50 bg-rose-500/20 px-3 py-1 text-xs font-bold text-rose-200 hover:bg-rose-500/30 transition"
              >
                <Pause className="h-3 w-3 fill-current" />
                Detener
              </button>
            )}

            <button
              onClick={handleSingleSnapshot}
              disabled={controlsDisabled || streaming || activeCatalog.length === 0}
              title="Leer parámetros seleccionados o visibles"
              className="inline-flex items-center gap-1 rounded-lg border border-renault-border bg-renault-card px-2 py-1 text-xs text-slate-200 hover:border-renault-gold/60 disabled:opacity-40"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${discovering || ddtLoading ? 'animate-spin' : ''}`} />
            </button>

            <button
              onClick={handleResetHistory}
              disabled={Object.keys(historyMap).length === 0}
              title="Reiniciar mínimos, máximos y gráficas"
              className="inline-flex items-center gap-1 rounded-lg border border-renault-border bg-renault-card px-2 py-1 text-xs text-slate-300 hover:border-renault-gold/60 disabled:opacity-35"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Native Renault DDT2000 vs OBD-II Source Selector + Matched XML Picker */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <div className="inline-flex rounded-lg border border-renault-border bg-renault-slate p-0.5">
              <button
                type="button"
                disabled={ddtParams.length === 0}
                onClick={() => {
                  setDataSource('ddt');
                  setSelectedCategory('ALL');
                  setGraphIds([]);
                }}
                className={`rounded px-2 py-0.5 font-semibold transition disabled:opacity-35 ${
                  dataSource === 'ddt' && ddtParams.length > 0
                    ? 'bg-emerald-500/20 text-emerald-300'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Renault DDT ({ddtDb?.parameters.length ?? 0})
              </button>
              <button
                type="button"
                onClick={() => {
                  setDataSource('obd');
                  setSelectedCategory('ALL');
                  setGraphIds([]);
                }}
                className={`rounded px-2 py-0.5 font-semibold transition ${
                  dataSource === 'obd' || ddtParams.length === 0
                    ? 'bg-sky-500/20 text-sky-300'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                OBD-II M01
              </button>
            </div>

            {ddtCandidates.length > 0 && onSelectDdtFile ? (
              <div className="flex items-center gap-1 min-w-0">
                <FileCode2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                <select
                  aria-label="Seleccionar definición DDT2000 ECU"
                  value={ddtDb?.fileName ?? ''}
                  onChange={(e) => onSelectDdtFile(e.target.value)}
                  className="max-w-[230px] truncate rounded border border-renault-border bg-renault-slate px-2 py-0.5 font-mono text-[10px] text-emerald-200 focus:border-renault-gold focus:outline-none"
                >
                  {ddtCandidates.map((c) => (
                    <option key={c.entry.fileName} value={c.entry.fileName}>
                      {c.entry.targetName}
                    </option>
                  ))}
                </select>
              </div>
            ) : ddtDb ? (
              <span className="font-mono text-[10px] text-emerald-300 truncate max-w-[220px]">
                {ddtDb.targetName}
              </span>
            ) : null}
          </div>

          {onImportDdtXml && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept=".xml"
                onChange={handleXmlFileChosen}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="Cargar manualmente un archivo .xml de DDT2000 / Renolink"
                className="inline-flex items-center gap-1 rounded border border-renault-border bg-renault-card px-2 py-0.5 text-[10px] text-slate-300 hover:border-renault-gold/60"
              >
                <Upload className="h-3 w-3" />
                .XML
              </button>
            </>
          )}
        </div>

        {/* Search + Category Filter Pills (in List Mode) */}
        {viewMode === 'list' && activeCatalog.length > 0 && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="relative flex-1 min-w-[180px]">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  type="text"
                  value={searchText}
                  onChange={(e) => setSearchText(e.target.value)}
                  placeholder="Buscar parámetro (ej: rail, coolant, speed, 2001, DPF, EGR...)"
                  className="w-full rounded-lg border border-renault-border bg-renault-slate py-1 pl-8 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-renault-gold focus:outline-none"
                />
              </div>
              <div className="flex items-center gap-2 text-[11px] text-slate-400">
                <span>
                  {graphIds.length > 0
                    ? `Sondeando ${graphIds.length} marcados`
                    : `Mostrando ${filteredList.length}`}
                </span>
                {graphIds.length > 0 && (
                  <button
                    onClick={() => setGraphIds([])}
                    className="text-slate-300 hover:text-white underline"
                  >
                    Limpiar
                  </button>
                )}
              </div>
            </div>

            {categories.length > 1 && (
              <div className="flex flex-wrap gap-1">
                <button
                  type="button"
                  onClick={() => setSelectedCategory('ALL')}
                  className={`rounded-md px-2 py-0.5 text-[10px] font-semibold transition ${
                    selectedCategory === 'ALL'
                      ? 'bg-renault-gold text-slate-950'
                      : 'bg-renault-slate text-slate-400 hover:text-white'
                  }`}
                >
                  Todos ({activeCatalog.length})
                </button>
                {categories.map(([cat, count]) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setSelectedCategory(cat)}
                    className={`rounded-md px-2 py-0.5 text-[10px] font-semibold transition ${
                      selectedCategory === cat
                        ? 'bg-renault-gold text-slate-950'
                        : 'bg-renault-slate text-slate-400 hover:text-white'
                    }`}
                  >
                    {cat} ({count})
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {errorMsg && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}
      </div>

      {/* Body */}
      {!connected ? (
        <div className="p-8 text-center text-xs text-slate-500">
          Conecte la interfaz OBD2 para consultar los datos en vivo de la ECU.
        </div>
      ) : discovering || ddtLoading ? (
        <div className="p-8 text-center text-xs text-slate-400 flex items-center justify-center gap-2">
          <RefreshCw className="h-4 w-4 animate-spin text-renault-gold" />
          {ddtLoading
            ? `Cargando base Renault DDT2000 para ${ecu.displayName}...`
            : `Descubriendo parámetros soportados en ${ecu.displayName}...`}
        </div>
      ) : viewMode === 'list' ? (
        /* COMPLETE LIVE DATA CHECKLIST */
        <div className="max-h-[540px] overflow-y-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 z-10 bg-[#0F1623] text-[10px] uppercase tracking-wider text-slate-400 border-b border-renault-border">
              <tr>
                <th className="w-9 px-3 py-2 text-center">Sel.</th>
                <th className="px-2 py-2">Parámetro</th>
                <th className="px-3 py-2 text-right">Valor</th>
                <th className="hidden sm:table-cell px-3 py-2 text-right">Mín / Máx</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-renault-border/40">
              {filteredList.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                    Sin parámetros que coincidan con el filtro.
                  </td>
                </tr>
              ) : (
                displayedRows.map((param) => {
                  const hist = historyMap[param.id];
                  const checked = graphIds.includes(param.id);
                  const dec = param.decimals ?? 0;
                  const fmtBound = (n: number | null | undefined) =>
                    n === null || n === undefined
                      ? '--'
                      : dec === 0
                      ? Math.round(n).toString()
                      : n.toFixed(dec);

                  return (
                    <tr
                      key={param.id}
                      onClick={() => toggleGraphParam(param.id)}
                      className={`cursor-pointer transition ${
                        checked
                          ? 'bg-renault-gold/10 hover:bg-renault-gold/15'
                          : 'hover:bg-slate-800/40'
                      }`}
                    >
                      <td className="px-3 py-2 text-center" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleGraphParam(param.id)}
                          aria-label={`Seleccionar ${param.name} para graficar`}
                          className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-800 accent-renault-gold cursor-pointer"
                        />
                      </td>
                      <td className="px-2 py-2">
                        <div className="font-medium text-slate-100 leading-tight">{param.name}</div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-[10px] text-slate-500">
                          <span className="font-mono text-amber-300/80">{param.shortCode}</span>
                          <span>· {param.category}</span>
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        {hist?.errorText && hist.reading.displayValue === '--' ? (
                          <span className="font-mono text-[10px] text-amber-400/90">
                            {hist.errorText}
                          </span>
                        ) : (
                          <>
                            <span className="font-mono text-sm font-bold text-white tabular-nums">
                              {hist?.reading.displayValue ?? '--'}
                            </span>
                            {param.unit && (
                              <span className="ml-1 text-[11px] font-semibold text-renault-gold">
                                {param.unit}
                              </span>
                            )}
                          </>
                        )}
                      </td>
                      <td className="hidden sm:table-cell px-3 py-2 text-right font-mono text-[10px] text-slate-500 whitespace-nowrap">
                        {param.numeric
                          ? `${fmtBound(hist?.min)} / ${fmtBound(hist?.max)}`
                          : hist?.reading.rawHex || '--'}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
          {filteredList.length > displayedRows.length && (
            <div className="border-t border-renault-border/50 p-2.5 text-center">
              <button
                type="button"
                onClick={() => setVisibleLimit((n) => n + 200)}
                className="rounded-lg border border-renault-border bg-renault-card px-3 py-1 text-xs font-medium text-slate-200 hover:border-renault-gold/60"
              >
                Mostrar más ({displayedRows.length} de {filteredList.length})
              </button>
            </div>
          )}
        </div>
      ) : (
        /* REAL-TIME GRAPH MODE FOR CHECKED PARAMETERS */
        <div className="p-3.5 space-y-3 max-h-[540px] overflow-y-auto">
          {graphParams.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">
              No hay parámetros marcados. Vuelva a <strong>Lista</strong> y seleccione los sensores a graficar.
            </div>
          ) : (
            graphParams.map((param, idx) => {
              const hist = historyMap[param.id];
              const color = GRAPH_COLORS[idx % GRAPH_COLORS.length];
              return (
                <div
                  key={param.id}
                  className="rounded-xl border border-renault-border bg-renault-card/60 p-3 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="h-2.5 w-2.5 rounded-full shrink-0"
                        style={{ backgroundColor: color }}
                      />
                      <span className="text-xs font-bold text-white truncate">{param.name}</span>
                      <span className="font-mono text-[10px] text-slate-500 shrink-0">
                        {param.shortCode}
                      </span>
                    </div>
                    <div className="flex items-baseline gap-1 shrink-0">
                      <span
                        className="font-mono text-lg font-bold tabular-nums"
                        style={{ color }}
                      >
                        {hist?.reading.displayValue ?? '--'}
                      </span>
                      {param.unit && (
                        <span className="text-[11px] font-semibold text-slate-300">
                          {param.unit}
                        </span>
                      )}
                    </div>
                  </div>

                  {param.numeric ? (
                    <LiveWaveformChart
                      samples={hist?.samples ?? []}
                      color={color}
                      decimals={param.decimals ?? 0}
                      unit={param.unit}
                      errorText={hist?.errorText}
                    />
                  ) : (
                    <div className="rounded-lg border border-renault-border/50 bg-[#080C13] px-3 py-2 font-mono text-xs text-slate-300">
                      {hist?.errorText && hist.reading.displayValue === '--'
                        ? `ECU respondió: ${hist.errorText}`
                        : `Estado actual: ${hist?.reading.displayValue ?? '--'} (Raw: ${hist?.reading.rawHex || '--'})`}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};
