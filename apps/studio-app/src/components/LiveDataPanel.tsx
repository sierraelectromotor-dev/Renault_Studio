import React from 'react';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Bookmark,
  Check,
  CheckSquare,
  Circle,
  Download,
  FileCode2,
  Flag,
  Layers,
  LineChart,
  List,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Square,
  Trash2,
  Upload,
  X,
  Zap,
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
import {
  loadCustomParamAliases,
  makeAliasStorageKey,
  persistCustomParamAliases,
  resolveParamDisplay,
  type CustomAliasMap,
} from '../services/param_aliases';
import { CombinedGraphModal } from './CombinedGraphModal';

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
const MAX_DATALOG_FRAMES = 3000;
const DEFAULT_POLL_WINDOW = 15;
const CUSTOM_LISTS_STORAGE_KEY = 'renault_studio_custom_live_lists_v1';

interface DatalogFrame {
  t: number;
  event?: string;
  values: Record<string, string>;
}

const WORKSHOP_PRESETS: Array<{ id: string; label: string; regex: RegExp }> = [
  {
    id: 'no_start',
    label: 'No arranca diésel',
    regex:
      /engine speed|rpm|r[eé]gimen|rail|riel|sync|sincron|cam|crank|immo|inmovil|battery|bater|coolant|refrigerante|key|ignition|010c|0123|0105|22200e|22202d|22f405|atrv/i,
  },
  {
    id: 'turbo_egr',
    label: 'Turbo / EGR',
    regex:
      /egr|turbo|boost|sobrealiment|map|maf|air flow|airflow|intake|admisi|throttle|mariposa|010b|0110|012c|010f/i,
  },
  {
    id: 'injection',
    label: 'Inyección',
    regex:
      /inject|inyect|rail|riel|fuel|combust|correction|correcci|balance|flow|caudal|imv|0123|010c/i,
  },
  {
    id: 'dpf',
    label: 'Salud DPF',
    regex:
      /dpf|fap|soot|holl|particle|part[ií]cula|differential|diferencial|regen|exhaust|escape|csf|22242c|222542|222442|22f405/i,
  },
];

interface SavedLiveList {
  id: string;
  name: string;
  ecuTxId: string;
  dataSource: 'ddt' | 'obd';
  paramIds: string[];
  updatedAt: number;
}

function loadSavedLiveLists(): SavedLiveList[] {
  try {
    const raw = localStorage.getItem(CUSTOM_LISTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as SavedLiveList[]) : [];
  } catch {
    return [];
  }
}

function persistSavedLiveLists(lists: SavedLiveList[]): void {
  try {
    localStorage.setItem(CUSTOM_LISTS_STORAGE_KEY, JSON.stringify(lists));
  } catch {
    // Ignore storage quota errors
  }
}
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
  const [viewMode, setViewMode] = React.useState<'list' | 'custom' | 'graph'>('list');
  const [intervalMs, setIntervalMs] = React.useState<number>(350);
  const [searchText, setSearchText] = React.useState('');
  const [selectedCategory, setSelectedCategory] = React.useState<string>('ALL');
  const [onlyWithReading, setOnlyWithReading] = React.useState<boolean>(false);
  const [visibleLimit, setVisibleLimit] = React.useState<number>(150);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const [recording, setRecording] = React.useState<boolean>(false);
  const [recordedFrames, setRecordedFrames] = React.useState<DatalogFrame[]>([]);
  const [replayIndex, setReplayIndex] = React.useState<number | null>(null);
  const [recordedMeta, setRecordedMeta] = React.useState<Array<{ id: string; label: string; unit: string }>>([]);
  const recordingRef = React.useRef(false);
  const pendingEventRef = React.useRef<string | null>(null);
  const eventSeqRef = React.useRef(0);

  const [obdParams, setObdParams] = React.useState<LiveParameterDef[]>([]);
  const [graphIds, setGraphIds] = React.useState<string[]>([]);
  const [savedLists, setSavedLists] = React.useState<SavedLiveList[]>(() => loadSavedLiveLists());
  const [activeSavedListId, setActiveSavedListId] = React.useState<string>('');
  const [savingListName, setSavingListName] = React.useState<string>('');
  const [showSaveInput, setShowSaveInput] = React.useState<boolean>(false);
  const [customAliases, setCustomAliases] = React.useState<CustomAliasMap>(() =>
    loadCustomParamAliases()
  );
  const [editingAliasId, setEditingAliasId] = React.useState<string | null>(null);
  const [editingAliasDraft, setEditingAliasDraft] = React.useState<string>('');
  const [historyMap, setHistoryMap] = React.useState<Record<string, ParamHistory>>({});
  const [hz, setHz] = React.useState<number | null>(null);
  const [combineIds, setCombineIds] = React.useState<string[]>([]);
  const [combineModalOpen, setCombineModalOpen] = React.useState<boolean>(false);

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
      setActiveSavedListId('');
      setViewMode('list');
    } else if (!ddtLoading) {
      setDataSource('obd');
    }
  }, [ddtDb, ddtLoading]);

  const activeCatalog = dataSource === 'ddt' && ddtParams.length > 0 ? ddtParams : obdParams;

  const catalogById = React.useMemo(() => {
    const map = new Map<string, LiveParameterDef>();
    for (const p of activeCatalog) map.set(p.id, p);
    return map;
  }, [activeCatalog]);

  const orderedSelectedParams = React.useMemo(() => {
    const out: LiveParameterDef[] = [];
    for (const id of graphIds) {
      const found = catalogById.get(id);
      if (found) out.push(found);
    }
    return out;
  }, [graphIds, catalogById]);

  const matchingSavedLists = React.useMemo(() => {
    const tx = ecu.txId.toUpperCase();
    return savedLists.filter(
      (l) => l.ecuTxId.toUpperCase() === tx && l.dataSource === dataSource
    );
  }, [savedLists, ecu.txId, dataSource]);

  const categories = React.useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of activeCatalog) {
      counts.set(p.category, (counts.get(p.category) ?? 0) + 1);
    }
    return Array.from(counts.entries());
  }, [activeCatalog]);

  const getParamDisplay = React.useCallback(
    (p: LiveParameterDef) => resolveParamDisplay(p, ecu.txId, customAliases),
    [ecu.txId, customAliases]
  );

  const handleStartEditAlias = (p: LiveParameterDef, e: React.MouseEvent) => {
    e.stopPropagation();
    const resolved = getParamDisplay(p);
    setEditingAliasId(p.id);
    setEditingAliasDraft(resolved.displayName);
  };

  const handleSaveAlias = (p: LiveParameterDef) => {
    const key = makeAliasStorageKey(ecu.txId, p.id);
    const trimmed = editingAliasDraft.trim();
    const next = { ...customAliases };
    if (!trimmed) {
      delete next[key];
    } else {
      next[key] = trimmed;
    }
    setCustomAliases(next);
    persistCustomParamAliases(next);
    setEditingAliasId(null);
    setEditingAliasDraft('');
  };

  const handleCancelEditAlias = () => {
    setEditingAliasId(null);
    setEditingAliasDraft('');
  };

  const filteredList = React.useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return activeCatalog.filter((p) => {
      if (selectedCategory !== 'ALL' && p.category !== selectedCategory) return false;
      if (onlyWithReading) {
        const h = historyMap[p.id];
        if (!h || h.errorText || !h.reading.ok) return false;
      }
      if (!q) return true;
      const disp = resolveParamDisplay(p, ecu.txId, customAliases);
      return (
        disp.displayName.toLowerCase().includes(q) ||
        (disp.hint?.toLowerCase().includes(q) ?? false) ||
        p.name.toLowerCase().includes(q) ||
        (p.comment?.toLowerCase().includes(q) ?? false) ||
        p.shortCode.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q)
      );
    });
  }, [activeCatalog, searchText, selectedCategory, onlyWithReading, historyMap, ecu.txId, customAliases]);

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
      const seedSlice = ddtParams.slice(0, 12);
      const seedKwp21 = new Set(
        seedSlice
          .filter((p) => p.source === 'ddt2000' && p.commandHex.startsWith('21'))
          .map((p) => p.commandHex)
      );
      const initialSlice = [...seedSlice];
      const seen = new Set(seedSlice.map((p) => p.id));
      for (const p of ddtParams) {
        if (!seen.has(p.id) && p.source === 'ddt2000' && seedKwp21.has(p.commandHex)) {
          initialSlice.push(p);
          seen.add(p.id);
        }
      }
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
    // If user marked checkboxes / custom review list, always poll ONLY those params in exact chosen order!
    if (graphIdsRef.current.length > 0) {
      const byId = new Map(activeCatalogRef.current.map((p) => [p.id, p]));
      const ordered: LiveParameterDef[] = [];
      for (const id of graphIdsRef.current) {
        const found = byId.get(id);
        if (found) ordered.push(found);
      }
      if (ordered.length > 0) return ordered;
    }
    // Otherwise poll up to DEFAULT_POLL_WINDOW currently visible/filtered rows,
    // plus any sibling KWP 21 XX block parameters decoded for free from the same CAN frame!
    const seed = filteredListRef.current.slice(0, DEFAULT_POLL_WINDOW);
    const seedKwp21 = new Set(
      seed
        .filter((p) => p.source === 'ddt2000' && p.commandHex.startsWith('21'))
        .map((p) => p.commandHex)
    );
    if (seedKwp21.size === 0) return seed;
    const expanded = [...seed];
    const seen = new Set(seed.map((p) => p.id));
    for (const p of activeCatalogRef.current) {
      if (!seen.has(p.id) && p.source === 'ddt2000' && seedKwp21.has(p.commandHex)) {
        expanded.push(p);
        seen.add(p.id);
      }
    }
    return expanded;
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
        const cycleValues: Record<string, string> = {};
        await reader.pollParameters(
          ecu,
          targets,
          () => stopFlagRef.current,
          (r) => {
            if (!stopFlagRef.current) {
              mergeReading(r);
              if (r.ok && recordingRef.current) {
                cycleValues[r.id] = r.displayValue;
              }
            }
          }
        );
        if (stopFlagRef.current) break;

        if (recordingRef.current && Object.keys(cycleValues).length > 0) {
          const ev = pendingEventRef.current ?? undefined;
          pendingEventRef.current = null;
          setRecordedFrames((prev) =>
            prev.length >= MAX_DATALOG_FRAMES
              ? [...prev.slice(1), { t: cycleStart, event: ev, values: cycleValues }]
              : [...prev, { t: cycleStart, event: ev, values: cycleValues }]
          );
        }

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
    if (recordingRef.current) {
      recordingRef.current = false;
      setRecording(false);
      setRecordedFrames((prev) => {
        if (prev.length > 0) setReplayIndex(prev.length - 1);
        return prev;
      });
    }
  };

  const handleApplyPreset = (presetId: string) => {
    const preset = WORKSHOP_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    const matched = activeCatalog
      .filter((p) => {
        const disp = getParamDisplay(p);
        const hay = `${disp.displayName} ${p.name} ${p.shortCode} ${p.commandHex}`;
        return preset.regex.test(hay);
      })
      .slice(0, 14)
      .map((p) => p.id);
    if (matched.length === 0) return;
    setGraphIds(matched);
    setActiveSavedListId('');
    setViewMode('custom');
  };

  const handleToggleRecording = () => {
    if (recording) {
      recordingRef.current = false;
      setRecording(false);
      setRecordedFrames((prev) => {
        if (prev.length > 0) setReplayIndex(prev.length - 1);
        return prev;
      });
    } else {
      const cols = (orderedSelectedParams.length > 0 ? orderedSelectedParams : filteredList.slice(0, DEFAULT_POLL_WINDOW)).map((p) => ({
        id: p.id,
        label: getParamDisplay(p).displayName,
        unit: p.unit,
      }));
      setRecordedMeta(cols);
      setRecordedFrames([]);
      setReplayIndex(null);
      eventSeqRef.current = 0;
      pendingEventRef.current = null;
      recordingRef.current = true;
      setRecording(true);
      if (!streaming && connected && uds && !busBusy) {
        void handleStartStreaming();
      }
    }
  };

  const handleMarkEvent = () => {
    if (!recording) return;
    eventSeqRef.current += 1;
    pendingEventRef.current = `Evento #${eventSeqRef.current}`;
  };

  const handleExportCsv = () => {
    if (recordedFrames.length === 0) return;
    const t0 = recordedFrames[0].t;
    const idSet = new Set<string>(recordedMeta.map((m) => m.id));
    for (const f of recordedFrames) {
      for (const k of Object.keys(f.values)) idSet.add(k);
    }
    const cols = Array.from(idSet).map((id) => {
      const meta = recordedMeta.find((m) => m.id === id);
      const p = catalogById.get(id);
      const label = meta?.label ?? (p ? getParamDisplay(p).displayName : id);
      const unit = meta?.unit ?? p?.unit ?? '';
      return { id, header: unit ? `${label} (${unit})` : label };
    });
    const esc = (s: string) => `"${String(s ?? '').replace(/"/g, '""')}"`;
    const headerRow = ['timestamp_iso', 'elapsed_s', 'event', ...cols.map((c) => c.header)]
      .map(esc)
      .join(',');
    const lines = [headerRow];
    for (const f of recordedFrames) {
      const row = [
        new Date(f.t).toISOString(),
        ((f.t - t0) / 1000).toFixed(2),
        f.event ?? '',
        ...cols.map((c) => f.values[c.id] ?? ''),
      ]
        .map(esc)
        .join(',');
      lines.push(row);
    }
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Datalog_${ecu.txId}_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSingleSnapshot = async () => {
    if (!uds || !connected || busBusy || streaming) return;
    const targets =
      orderedSelectedParams.length > 0
        ? orderedSelectedParams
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

  const graphIdSet = React.useMemo(() => new Set(graphIds), [graphIds]);

  const selectedInFilteredCount = React.useMemo(() => {
    let count = 0;
    for (const p of filteredList) {
      if (graphIdSet.has(p.id)) count++;
    }
    return count;
  }, [filteredList, graphIdSet]);

  const allFilteredSelected =
    filteredList.length > 0 && selectedInFilteredCount === filteredList.length;
  const someFilteredSelected =
    selectedInFilteredCount > 0 && selectedInFilteredCount < filteredList.length;
  const isListFiltered =
    searchText.trim().length > 0 || selectedCategory !== 'ALL' || onlyWithReading;

  const selectAllCheckboxRef = React.useRef<HTMLInputElement | null>(null);
  React.useEffect(() => {
    if (selectAllCheckboxRef.current) {
      selectAllCheckboxRef.current.indeterminate = someFilteredSelected;
    }
  }, [someFilteredSelected, viewMode]);

  const toggleSelectAllFiltered = () => {
    if (filteredList.length === 0) return;
    setActiveSavedListId('');
    setGraphIds((prev) => {
      const filteredIdSet = new Set(filteredList.map((p) => p.id));
      if (allFilteredSelected) {
        return prev.filter((id) => !filteredIdSet.has(id));
      }
      const next = [...prev];
      const existing = new Set(prev);
      for (const p of filteredList) {
        if (!existing.has(p.id)) {
          next.push(p.id);
          existing.add(p.id);
        }
      }
      return next;
    });
  };

  const toggleGraphParam = (id: string) => {
    setGraphIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const moveSelectedParam = (id: string, direction: -1 | 1) => {
    setGraphIds((prev) => {
      const idx = prev.indexOf(id);
      if (idx < 0) return prev;
      const targetIdx = idx + direction;
      if (targetIdx < 0 || targetIdx >= prev.length) return prev;
      const next = [...prev];
      const [item] = next.splice(idx, 1);
      next.splice(targetIdx, 0, item);
      return next;
    });
  };

  const handleSaveCustomList = () => {
    const cleanName = savingListName.trim();
    if (!cleanName || graphIds.length === 0) return;
    const newEntry: SavedLiveList = {
      id: `list_${Date.now()}`,
      name: cleanName,
      ecuTxId: ecu.txId.toUpperCase(),
      dataSource,
      paramIds: [...graphIds],
      updatedAt: Date.now(),
    };
    const next = [
      newEntry,
      ...savedLists.filter(
        (l) =>
          !(
            l.name.toLowerCase() === cleanName.toLowerCase() &&
            l.ecuTxId === newEntry.ecuTxId &&
            l.dataSource === newEntry.dataSource
          )
      ),
    ];
    setSavedLists(next);
    persistSavedLiveLists(next);
    setActiveSavedListId(newEntry.id);
    setSavingListName('');
    setShowSaveInput(false);
  };

  const handleLoadCustomList = (listId: string) => {
    setActiveSavedListId(listId);
    if (!listId) return;
    const found = savedLists.find((l) => l.id === listId);
    if (!found) return;
    const validIds = found.paramIds.filter((id) => catalogById.has(id));
    setGraphIds(validIds);
    if (validIds.length > 0) {
      setViewMode('custom');
    }
  };

  const handleDeleteCustomList = (listId: string) => {
    const next = savedLists.filter((l) => l.id !== listId);
    setSavedLists(next);
    persistSavedLiveLists(next);
    if (activeSavedListId === listId) {
      setActiveSavedListId('');
    }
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

  const graphParams = orderedSelectedParams;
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
            {/* List / Custom Review List / Graph Mode Switcher */}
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
                Todos
              </button>
              <button
                type="button"
                onClick={() => setViewMode('custom')}
                disabled={orderedSelectedParams.length === 0 && viewMode !== 'custom'}
                title={
                  orderedSelectedParams.length === 0
                    ? 'Marque parámetros en Todos para armar su lista de revisión personalizada'
                    : 'Ver solo los parámetros seleccionados en su orden personalizado'
                }
                className={`inline-flex items-center gap-1 rounded px-2 py-1 font-semibold transition disabled:opacity-35 ${
                  viewMode === 'custom'
                    ? 'bg-emerald-500 text-slate-950'
                    : orderedSelectedParams.length > 0
                    ? 'text-emerald-300 hover:bg-emerald-500/15'
                    : 'text-slate-400'
                }`}
              >
                <CheckSquare className="h-3 w-3" />
                Mi lista ({orderedSelectedParams.length})
              </button>
              <button
                type="button"
                onClick={() => setViewMode('graph')}
                disabled={orderedSelectedParams.length === 0}
                title={
                  orderedSelectedParams.length === 0
                    ? 'Marque uno o más parámetros con el checkbox para graficar'
                    : 'Ver parámetros seleccionados en modo gráfico'
                }
                className={`inline-flex items-center gap-1 rounded px-2 py-1 font-semibold transition disabled:opacity-35 ${
                  viewMode === 'graph'
                    ? 'bg-renault-gold text-slate-950'
                    : orderedSelectedParams.length > 0
                    ? 'text-renault-gold hover:bg-renault-gold/15'
                    : 'text-slate-400'
                }`}
              >
                <LineChart className="h-3 w-3" />
                Gráfico ({orderedSelectedParams.length})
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

            <button
              type="button"
              onClick={handleToggleRecording}
              disabled={controlsDisabled || activeCatalog.length === 0}
              title={recording ? 'Detener grabación de datalogger' : 'Grabar sesión en vivo para exportar .CSV / Replay'}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-semibold transition disabled:opacity-35 ${
                recording
                  ? 'border-rose-500 bg-rose-500/25 text-rose-200 animate-pulse'
                  : 'border-renault-border bg-renault-card text-slate-200 hover:border-rose-400/60'
              }`}
            >
              {recording ? (
                <Square className="h-3 w-3 fill-current" />
              ) : (
                <Circle className="h-3 w-3 fill-rose-500 text-rose-500" />
              )}
              <span className="hidden sm:inline">{recording ? `Grabando (${recordedFrames.length})` : 'Grabar'}</span>
            </button>

            {recording && (
              <button
                type="button"
                onClick={handleMarkEvent}
                title="Marcar un evento/fallo en el instante actual de la grabación"
                className="inline-flex items-center gap-1 rounded-lg border border-amber-500/50 bg-amber-500/20 px-2 py-1 text-xs font-semibold text-amber-200 hover:bg-amber-500/30"
              >
                <Flag className="h-3 w-3" />
                <span className="hidden sm:inline">Evento</span>
              </button>
            )}

            {!recording && recordedFrames.length > 0 && (
              <button
                type="button"
                onClick={handleExportCsv}
                title="Descargar grabación en formato .CSV compatible con Excel"
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25"
              >
                <Download className="h-3 w-3" />
                .CSV ({recordedFrames.length})
              </button>
            )}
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
                  setActiveSavedListId('');
                  setViewMode('list');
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
                  setActiveSavedListId('');
                  setViewMode('list');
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
              <div className="flex flex-wrap items-center gap-1 min-w-0">
                <FileCode2 className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                <select
                  aria-label="Seleccionar definición DDT2000 ECU"
                  value={ddtDb?.fileName ?? ''}
                  onChange={(e) => onSelectDdtFile(e.target.value)}
                  title={
                    ddtCandidates[0]
                      ? `Sugerida: ${ddtCandidates[0].entry.targetName} (${ddtCandidates[0].compatibilityPct}% · ${ddtCandidates[0].matchReason})`
                      : undefined
                  }
                  className="max-w-[270px] truncate rounded border border-renault-border bg-renault-slate px-2 py-0.5 font-mono text-[10px] text-emerald-200 focus:border-renault-gold focus:outline-none"
                >
                  <optgroup label="★ Sugerida (mayor compatibilidad)">
                    <option value={ddtCandidates[0].entry.fileName}>
                      ★ {ddtCandidates[0].entry.targetName} ({ddtCandidates[0].compatibilityPct ?? 90}%)
                    </option>
                  </optgroup>
                  {ddtCandidates.length > 1 && (
                    <optgroup label={`Otras listas disponibles (${ddtCandidates.length - 1})`}>
                      {ddtCandidates.slice(1).map((c) => (
                        <option key={c.entry.fileName} value={c.entry.fileName}>
                          {c.entry.targetName} ({c.compatibilityPct ?? Math.round((c.score / 150) * 100)}%)
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
                {ddtDb?.fileName === ddtCandidates[0].entry.fileName ? (
                  <span
                    title={`Mayor compatibilidad: ${ddtCandidates[0].matchReason}`}
                    className="rounded bg-emerald-500/15 border border-emerald-500/35 px-1.5 py-0.5 text-[9px] font-bold text-emerald-300"
                  >
                    ★ Sugerida
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => onSelectDdtFile(ddtCandidates[0].entry.fileName)}
                    className="rounded border border-emerald-500/30 bg-slate-800 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-300 hover:bg-emerald-500/20"
                  >
                    Usar sugerida
                  </button>
                )}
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
                  placeholder="Buscar por alias, nombre o código (ej: ATF, OSS, P0720, solenoide, 21 01...)"
                  className="w-full rounded-lg border border-renault-border bg-renault-slate py-1 pl-8 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-renault-gold focus:outline-none"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                <label className="inline-flex items-center gap-1.5 cursor-pointer select-none text-slate-300">
                  <input
                    type="checkbox"
                    checked={onlyWithReading}
                    onChange={(e) => setOnlyWithReading(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-500 bg-slate-800 accent-renault-gold"
                  />
                  Solo con lectura
                </label>
                <span>
                  {orderedSelectedParams.length > 0
                    ? `${orderedSelectedParams.length} en tu lista`
                    : `Mostrando ${filteredList.length}`}
                </span>
                {filteredList.length > 0 && (
                  <button
                    type="button"
                    onClick={toggleSelectAllFiltered}
                    className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold transition ${
                      allFilteredSelected
                        ? 'border-amber-500/40 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                        : 'border-renault-border bg-renault-card text-slate-200 hover:border-renault-gold/60 hover:text-white'
                    }`}
                  >
                    {allFilteredSelected
                      ? isListFiltered
                        ? `Quitar filtrados (${filteredList.length})`
                        : 'Deseleccionar todos'
                      : isListFiltered
                      ? `Seleccionar filtrados (${filteredList.length})`
                      : `Seleccionar todos (${filteredList.length})`}
                  </button>
                )}
                {orderedSelectedParams.length > 0 && (
                  <>
                    <button
                      type="button"
                      onClick={() => setViewMode('custom')}
                      className="rounded-md bg-emerald-500/20 border border-emerald-500/40 px-2 py-0.5 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/30"
                    >
                      Ver solo mi lista ({orderedSelectedParams.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setGraphIds([]);
                        setActiveSavedListId('');
                      }}
                      className="text-slate-300 hover:text-white underline"
                    >
                      Limpiar
                    </button>
                  </>
                )}
              </div>
            </div>

            {ecu.txId.toUpperCase() === '7E0' && (
              <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                <span className="inline-flex items-center gap-1 font-semibold text-slate-400">
                  <Zap className="h-3 w-3 text-renault-gold" />
                  Plantillas rápidas:
                </span>
                {WORKSHOP_PRESETS.map((pr) => (
                  <button
                    key={pr.id}
                    type="button"
                    onClick={() => handleApplyPreset(pr.id)}
                    className="rounded-md border border-renault-gold/35 bg-renault-gold/10 px-2 py-0.5 font-semibold text-amber-200 hover:bg-renault-gold/20 transition"
                  >
                    {pr.label}
                  </button>
                ))}
              </div>
            )}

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

        {/* Saved Custom Lists Bar (visible when in Custom view or when saved lists exist for this ECU) */}
        {(viewMode === 'custom' || matchingSavedLists.length > 0) && activeCatalog.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-renault-border/70 bg-renault-slate/70 px-2.5 py-1.5 text-[11px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <Bookmark className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
              <select
                aria-label="Cargar lista de revisión guardada"
                value={activeSavedListId}
                onChange={(e) => handleLoadCustomList(e.target.value)}
                className="rounded border border-renault-border bg-renault-card px-2 py-0.5 text-[11px] text-slate-200 focus:border-emerald-400 focus:outline-none"
              >
                <option value="">
                  {matchingSavedLists.length > 0
                    ? `Listas guardadas (${matchingSavedLists.length})...`
                    : 'Sin listas guardadas para esta ECU'}
                </option>
                {matchingSavedLists.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name} ({l.paramIds.length})
                  </option>
                ))}
              </select>
              {activeSavedListId && (
                <button
                  type="button"
                  onClick={() => handleDeleteCustomList(activeSavedListId)}
                  title="Eliminar lista guardada seleccionada"
                  className="rounded p-1 text-slate-400 hover:bg-rose-500/20 hover:text-rose-300"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {showSaveInput ? (
                <div className="flex items-center gap-1">
                  <input
                    type="text"
                    value={savingListName}
                    onChange={(e) => setSavingListName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleSaveCustomList();
                      if (e.key === 'Escape') setShowSaveInput(false);
                    }}
                    placeholder="Nombre (ej. Inyección)"
                    autoFocus
                    className="w-40 rounded border border-emerald-500/50 bg-renault-card px-2 py-0.5 text-[11px] text-white placeholder:text-slate-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleSaveCustomList}
                    disabled={!savingListName.trim()}
                    className="inline-flex items-center gap-1 rounded bg-emerald-500 px-2 py-0.5 text-[11px] font-bold text-slate-950 hover:bg-emerald-400 disabled:opacity-40"
                  >
                    <Save className="h-3 w-3" />
                    Guardar
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowSaveInput(false)}
                    className="rounded p-0.5 text-slate-400 hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : (
                orderedSelectedParams.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowSaveInput(true)}
                    className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25"
                  >
                    <Save className="h-3 w-3" />
                    Guardar lista
                  </button>
                )
              )}

              {viewMode === 'custom' && (
                <button
                  type="button"
                  onClick={() => setViewMode('list')}
                  className="inline-flex items-center gap-1 rounded border border-renault-border bg-renault-card px-2 py-0.5 text-[11px] font-medium text-slate-200 hover:border-renault-gold/60"
                >
                  <Plus className="h-3 w-3" />
                  Agregar / Editar
                </button>
              )}
            </div>
          </div>
        )}

        {/* Datalogger Replay Scrubber (when stopped with recorded frames) */}
        {!recording && recordedFrames.length > 0 && replayIndex !== null && (() => {
          const frame = recordedFrames[Math.min(replayIndex, recordedFrames.length - 1)];
          const t0 = recordedFrames[0].t;
          const elapsed = ((frame.t - t0) / 1000).toFixed(1);
          const entries = Object.entries(frame.values);
          const eventIndices = recordedFrames
            .map((f, i) => (f.event ? { i, label: f.event } : null))
            .filter((x): x is { i: number; label: string } => x !== null);
          return (
            <div className="rounded-lg border border-sky-500/35 bg-[#0A0F18] p-2.5 space-y-2 text-[11px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-sky-300">
                    Replay #{replayIndex + 1}/{recordedFrames.length}
                  </span>
                  <span className="font-mono text-slate-400">
                    +{elapsed}s · {new Date(frame.t).toLocaleTimeString('es-ES')}
                  </span>
                  {frame.event && (
                    <span className="inline-flex items-center gap-1 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-200">
                      <Flag className="h-2.5 w-2.5" /> {frame.event}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setReplayIndex(null)}
                  className="text-[10px] text-slate-400 hover:text-white underline"
                >
                  Ocultar replay
                </button>
              </div>
              <input
                type="range"
                min={0}
                max={recordedFrames.length - 1}
                value={replayIndex}
                onChange={(e) => setReplayIndex(Number(e.target.value))}
                className="w-full accent-renault-gold"
              />
              {eventIndices.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {eventIndices.map((ev) => (
                    <button
                      key={ev.i}
                      type="button"
                      onClick={() => setReplayIndex(ev.i)}
                      className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.2 text-[9px] text-amber-200 hover:bg-amber-500/25"
                    >
                      ⚑ {ev.label} (#{ev.i + 1})
                    </button>
                  ))}
                </div>
              )}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 max-h-28 overflow-y-auto">
                {entries.map(([id, val]) => {
                  const meta = recordedMeta.find((m) => m.id === id);
                  const p = catalogById.get(id);
                  return (
                    <div key={id} className="rounded border border-slate-800 bg-renault-card/60 px-2 py-1">
                      <div className="text-[9px] text-slate-400 truncate">
                        {meta?.label ?? p?.name ?? id}
                      </div>
                      <div className="font-mono text-xs font-bold text-white">
                        {val} <span className="text-[9px] font-normal text-slate-400">{meta?.unit ?? p?.unit ?? ''}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })()}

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
        <div className="max-h-[calc(100vh-250px)] min-h-[360px] overflow-y-auto">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 z-10 bg-renault-card text-[10px] font-bold uppercase tracking-wider text-slate-300 border-b border-renault-border">
              <tr>
                <th className="w-10 px-3 py-2 text-center">
                  <input
                    ref={selectAllCheckboxRef}
                    type="checkbox"
                    checked={allFilteredSelected}
                    disabled={filteredList.length === 0}
                    onChange={toggleSelectAllFiltered}
                    aria-label={
                      isListFiltered
                        ? 'Seleccionar todos los parámetros filtrados'
                        : 'Seleccionar todos los parámetros'
                    }
                    title={
                      allFilteredSelected
                        ? 'Deseleccionar todos los visibles'
                        : isListFiltered
                        ? `Seleccionar todos los filtrados (${filteredList.length})`
                        : `Seleccionar todos (${filteredList.length})`
                    }
                    className="h-4 w-4 rounded border-slate-500 bg-slate-800 accent-renault-gold cursor-pointer disabled:opacity-35"
                  />
                </th>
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
                  const checked = graphIdSet.has(param.id);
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
                          ? 'bg-renault-gold/15 hover:bg-renault-gold/20'
                          : 'even:bg-white/[0.025] hover:bg-slate-700/40'
                      }`}
                    >
                      <td className="px-3 py-2.5 text-center" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleGraphParam(param.id)}
                          aria-label={`Seleccionar ${param.name} para graficar`}
                          className="h-4 w-4 rounded border-slate-500 bg-slate-800 accent-renault-gold cursor-pointer"
                        />
                      </td>
                      <td className="px-2.5 py-2.5 group">
                        {(() => {
                          const disp = getParamDisplay(param);
                          const isEditing = editingAliasId === param.id;
                          return (
                            <>
                              <div className="flex items-center gap-1.5">
                                {checked && (
                                  <span className="rounded bg-emerald-500/20 border border-emerald-500/40 px-1 py-0.2 font-mono text-[9px] font-bold text-emerald-300 shrink-0">
                                    #{graphIds.indexOf(param.id) + 1}
                                  </span>
                                )}
                                {isEditing ? (
                                  <div
                                    className="flex flex-1 items-center gap-1"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <input
                                      type="text"
                                      value={editingAliasDraft}
                                      onChange={(e) => setEditingAliasDraft(e.target.value)}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Enter') handleSaveAlias(param);
                                        if (e.key === 'Escape') handleCancelEditAlias();
                                      }}
                                      placeholder="Alias (vacío = predeterminado)"
                                      autoFocus
                                      className="flex-1 min-w-0 rounded border border-renault-gold/60 bg-slate-950 px-1.5 py-0.5 text-xs text-white focus:outline-none"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => handleSaveAlias(param)}
                                      title="Guardar alias"
                                      className="rounded bg-emerald-500/20 p-0.5 text-emerald-300 hover:bg-emerald-500/30"
                                    >
                                      <Check className="h-3 w-3" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={handleCancelEditAlias}
                                      title="Cancelar"
                                      className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                                    >
                                      <X className="h-3 w-3" />
                                    </button>
                                  </div>
                                ) : (
                                  <>
                                    <span className="font-semibold text-[#F3F6FA] leading-snug">
                                      {disp.displayName}
                                    </span>
                                    {disp.isCustom && (
                                      <span className="rounded bg-sky-500/15 px-1 text-[9px] font-semibold text-sky-300 shrink-0">
                                        alias
                                      </span>
                                    )}
                                    {disp.hint && (
                                      <span className="rounded bg-amber-500/15 px-1 text-[9px] font-mono text-amber-300 shrink-0">
                                        {disp.hint}
                                      </span>
                                    )}
                                    <button
                                      type="button"
                                      onClick={(e) => handleStartEditAlias(param, e)}
                                      title="Editar alias de este parámetro"
                                      className="ml-auto rounded p-1 text-slate-400 opacity-50 group-hover:opacity-100 hover:bg-slate-700 hover:text-renault-gold transition shrink-0"
                                    >
                                      <Pencil className="h-3.5 w-3.5" />
                                    </button>
                                  </>
                                )}
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500">
                                <span className="font-mono text-amber-300/80">{param.shortCode}</span>
                                <span>· {param.category}</span>
                                {disp.displayName !== disp.originalName && (
                                  <span className="truncate max-w-[260px] font-mono text-[9px] text-slate-500/80" title={disp.originalName}>
                                    · {disp.originalName}
                                  </span>
                                )}
                              </div>
                            </>
                          );
                        })()}
                      </td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        {hist?.errorText && hist.reading.displayValue === '--' ? (
                          <span className="font-mono text-[10px] text-amber-400/90">
                            {hist.errorText}
                          </span>
                        ) : (
                          <>
                            <span className="font-mono text-base font-extrabold text-white tabular-nums">
                              {hist?.reading.displayValue ?? '--'}
                            </span>
                            {param.unit && (
                              <span className="ml-1 text-xs font-bold text-renault-gold">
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
      ) : viewMode === 'custom' ? (
        /* CUSTOM ORDERED REVIEW LIST (ONLY SELECTED PARAMETERS) */
        <div className="max-h-[calc(100vh-250px)] min-h-[360px] overflow-y-auto">
          {orderedSelectedParams.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 space-y-2">
              <p>Tu lista de revisión personalizada está vacía.</p>
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className="inline-flex items-center gap-1 rounded-lg bg-renault-gold px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-yellow-300"
              >
                <Plus className="h-3.5 w-3.5" />
                Elegir parámetros
              </button>
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 z-10 bg-renault-card text-[10px] font-bold uppercase tracking-wider text-slate-300 border-b border-renault-border">
                <tr>
                  <th className="w-16 px-2.5 py-2 text-center">Orden</th>
                  <th className="px-2 py-2">Parámetro seleccionado</th>
                  <th className="px-3 py-2 text-right">Valor</th>
                  <th className="hidden sm:table-cell px-3 py-2 text-right">Mín / Máx</th>
                  <th className="w-8 px-2 py-2 text-center" />
                </tr>
              </thead>
              <tbody className="divide-y divide-renault-border/40">
                {orderedSelectedParams.map((param, idx) => {
                  const hist = historyMap[param.id];
                  const dec = param.decimals ?? 0;
                  const fmtBound = (n: number | null | undefined) =>
                    n === null || n === undefined
                      ? '--'
                      : dec === 0
                      ? Math.round(n).toString()
                      : n.toFixed(dec);

                  return (
                    <tr key={param.id} className="bg-emerald-500/[0.03] hover:bg-emerald-500/[0.08] transition">
                      <td className="px-2 py-2">
                        <div className="flex items-center justify-center gap-0.5">
                          <span className="w-4 text-center font-mono text-[10px] font-bold text-emerald-300">
                            {idx + 1}
                          </span>
                          <button
                            type="button"
                            onClick={() => moveSelectedParam(param.id, -1)}
                            disabled={idx === 0}
                            title="Subir"
                            className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-20"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveSelectedParam(param.id, 1)}
                            disabled={idx === orderedSelectedParams.length - 1}
                            title="Bajar"
                            className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white disabled:opacity-20"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                        </div>
                      </td>
                      <td className="px-2 py-2 group">
                        {(() => {
                          const disp = getParamDisplay(param);
                          const isEditing = editingAliasId === param.id;
                          return (
                            <>
                              {isEditing ? (
                                <div className="flex items-center gap-1">
                                  <input
                                    type="text"
                                    value={editingAliasDraft}
                                    onChange={(e) => setEditingAliasDraft(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Enter') handleSaveAlias(param);
                                      if (e.key === 'Escape') handleCancelEditAlias();
                                    }}
                                    placeholder="Alias (vacío = predeterminado)"
                                    autoFocus
                                    className="flex-1 min-w-0 rounded border border-renault-gold/60 bg-slate-950 px-1.5 py-0.5 text-xs text-white focus:outline-none"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => handleSaveAlias(param)}
                                    className="rounded bg-emerald-500/20 p-0.5 text-emerald-300 hover:bg-emerald-500/30"
                                  >
                                    <Check className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={handleCancelEditAlias}
                                    className="rounded p-0.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                                  >
                                    <X className="h-3 w-3" />
                                  </button>
                                </div>
                              ) : (
                                <div className="flex items-center gap-1.5">
                                  <span className="font-semibold text-white leading-tight">
                                    {disp.displayName}
                                  </span>
                                  {disp.hint && (
                                    <span className="rounded bg-amber-500/15 px-1 text-[9px] font-mono text-amber-300 shrink-0">
                                      {disp.hint}
                                    </span>
                                  )}
                                  <button
                                    type="button"
                                    onClick={(e) => handleStartEditAlias(param, e)}
                                    title="Editar alias"
                                    className="ml-auto rounded p-0.5 text-slate-600 opacity-0 group-hover:opacity-100 hover:bg-slate-800 hover:text-renault-gold transition shrink-0"
                                  >
                                    <Pencil className="h-3 w-3" />
                                  </button>
                                </div>
                              )}
                              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500">
                                <span className="font-mono text-amber-300/80">{param.shortCode}</span>
                                <span>· {param.category}</span>
                                {disp.displayName !== disp.originalName && (
                                  <span className="truncate max-w-[260px] font-mono text-[9px] text-slate-500/80" title={disp.originalName}>
                                    · {disp.originalName}
                                  </span>
                                )}
                              </div>
                            </>
                          );
                        })()}
                      </td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        {hist?.errorText && hist.reading.displayValue === '--' ? (
                          <span className="font-mono text-[10px] text-amber-400/90">
                            {hist.errorText}
                          </span>
                        ) : (
                          <>
                            <span className="font-mono text-base font-bold text-emerald-200 tabular-nums">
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
                      <td className="hidden sm:table-cell px-3 py-2 text-right font-mono text-[10px] text-slate-400 whitespace-nowrap">
                        {param.numeric
                          ? `${fmtBound(hist?.min)} / ${fmtBound(hist?.max)}`
                          : hist?.reading.rawHex || '--'}
                      </td>
                      <td className="px-2 py-2 text-center">
                        <button
                          type="button"
                          onClick={() => toggleGraphParam(param.id)}
                          title="Quitar de mi lista"
                          className="rounded p-1 text-slate-500 hover:bg-rose-500/20 hover:text-rose-300"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      ) : (
        /* REAL-TIME GRAPH MODE FOR CHECKED PARAMETERS */
        <div className="p-3.5 space-y-3 max-h-[calc(100vh-250px)] min-h-[360px] overflow-y-auto">
          {graphParams.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500">
              No hay parámetros marcados. Vuelva a <strong>Lista</strong> y seleccione los sensores a graficar.
            </div>
          ) : (
            <>
              {graphParams.filter((p) => p.numeric).length >= 2 && (() => {
                const numericGraphParams = graphParams.filter((p) => p.numeric);
                const validCombineIds = combineIds.filter((id) =>
                  numericGraphParams.some((p) => p.id === id)
                );
                const allCombined = validCombineIds.length === numericGraphParams.length;
                return (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-renault-border bg-renault-card px-3 py-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2 text-slate-300">
                      <Layers className="h-4 w-4 text-renault-gold shrink-0" />
                      <span>
                        Marca los checkboxes para superponer señales ({validCombineIds.length} seleccionada
                        {validCombineIds.length === 1 ? '' : 's'})
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setCombineIds(allCombined ? [] : numericGraphParams.map((p) => p.id))
                        }
                        className="rounded-lg border border-renault-border bg-renault-panel px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:border-renault-gold/60"
                      >
                        {allCombined ? 'Quitar todas' : 'Seleccionar todas'}
                      </button>
                      <button
                        type="button"
                        disabled={validCombineIds.length < 2}
                        onClick={() => {
                          setCombineIds(validCombineIds);
                          setCombineModalOpen(true);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-renault-gold px-3 py-1 text-[11px] font-bold text-slate-950 hover:bg-yellow-300 disabled:opacity-40"
                      >
                        <Layers className="h-3.5 w-3.5" />
                        Combinar gráficas ({validCombineIds.length})
                      </button>
                    </div>
                  </div>
                );
              })()}

              {graphParams.map((param, idx) => {
                const hist = historyMap[param.id];
                const color = GRAPH_COLORS[idx % GRAPH_COLORS.length];
                const isCombined = combineIds.includes(param.id);
                return (
                  <div
                    key={param.id}
                    className={`rounded-xl border p-3 space-y-2 transition ${
                      isCombined
                        ? 'border-renault-gold/70 bg-renault-gold/5'
                        : 'border-renault-border bg-renault-card/60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        {param.numeric && (
                          <input
                            type="checkbox"
                            checked={isCombined}
                            onChange={() =>
                              setCombineIds((prev) =>
                                prev.includes(param.id)
                                  ? prev.filter((id) => id !== param.id)
                                  : [...prev, param.id]
                              )
                            }
                            aria-label={`Incluir ${param.name} en gráfica combinada`}
                            title="Seleccionar para combinar en una sola gráfica"
                            className="h-4 w-4 rounded border-slate-500 bg-slate-800 accent-renault-gold cursor-pointer shrink-0"
                          />
                        )}
                        <span
                          className="h-2.5 w-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: color }}
                        />
                        <span className="text-xs font-bold text-white truncate">
                          {getParamDisplay(param).displayName}
                        </span>
                        <span className="font-mono text-[10px] text-slate-500 shrink-0">
                          {param.shortCode}
                        </span>
                      </div>
                      <div className="flex items-baseline gap-1 shrink-0">
                        <span
                          className="font-mono text-lg font-bold tabular-nums text-white"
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
              })}
            </>
          )}
        </div>
      )}

      <CombinedGraphModal
        open={combineModalOpen}
        onClose={() => setCombineModalOpen(false)}
        streaming={streaming}
        onToggleStreaming={() => {
          if (streaming) handleStopStreaming();
          else void handleStartStreaming();
        }}
        series={combineIds
          .map((id) => graphParams.find((p) => p.id === id && p.numeric))
          .filter((p): p is LiveParameterDef => Boolean(p))
          .map((p) => {
            const h = historyMap[p.id];
            return {
              id: p.id,
              label: getParamDisplay(p).displayName,
              shortCode: p.shortCode,
              unit: p.unit,
              decimals: p.decimals ?? 0,
              samples: h?.samples ?? [],
              latestDisplay: h?.reading.displayValue ?? '--',
              min: h?.min ?? null,
              max: h?.max ?? null,
            };
          })}
      />
    </div>
  );
};
