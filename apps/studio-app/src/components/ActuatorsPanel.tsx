import React from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  Flame,
  Gauge,
  Info,
  Play,
  Radar,
  RefreshCw,
  Search,
  ShieldAlert,
  Square,
  Sliders,
  X,
  Zap,
} from 'lucide-react';
import {
  ActuatorController,
  getActuatorsForEcu,
  inferVehicleFuelType,
  isNissanPlatformTcm,
  type ActuatorCategory,
  type ActuatorDefinition,
  type ActuatorExecutionResult,
  type DdtEcuDatabase,
  type EcuDefinition,
  type Kwp30RangeProbeResult,
  type UdsEngine,
} from '@renault-studio/core-uds';
import { LiveMiniMonitor, type MiniMonitorPreset } from './LiveMiniMonitor';
import { Jr710eRoadTestPanel } from './Jr710eRoadTestPanel';

interface ActuatorsPanelProps {
  ecu: EcuDefinition;
  uds: UdsEngine | null;
  connected: boolean;
  busBusy?: boolean;
  modelCode?: string;
  hardwareHint?: string;
  ddtDb: DdtEcuDatabase | null;
  onSelectTargetChannel: () => Promise<void>;
  onPauseLiveIfNeeded: () => Promise<void>;
  onSessionLabelChange: (label: string) => void;
}

const PRECONDITION_LABELS: Record<ActuatorDefinition['precondition'], string> = {
  key_on_engine_off: 'Contacto ON · Motor apagado',
  engine_running_idle: 'Motor en ralentí',
  key_on_any: 'Contacto ON (apagado o ralentí)',
};

export const ActuatorsPanel: React.FC<ActuatorsPanelProps> = ({
  ecu,
  uds,
  connected,
  busBusy = false,
  modelCode,
  hardwareHint,
  ddtDb,
  onSelectTargetChannel,
  onPauseLiveIfNeeded,
  onSessionLabelChange,
}) => {
  const [selectedCategory, setSelectedCategory] = React.useState<'ALL' | ActuatorCategory>('ALL');
  const [searchTerm, setSearchTerm] = React.useState('');
  const [includeGenericFallback, setIncludeGenericFallback] = React.useState(false);
  const [activeModal, setActiveModal] = React.useState<
    { kind: 'injectors' } | { kind: 'actuator'; actuatorId: string } | null
  >(null);
  const [runningActuator, setRunningActuator] = React.useState<ActuatorDefinition | null>(null);
  const [busyActuatorId, setBusyActuatorId] = React.useState<string | null>(null);
  const [resultsMap, setResultsMap] = React.useState<Record<string, ActuatorExecutionResult>>({});
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [probing30, setProbing30] = React.useState(false);
  const [probe30Results, setProbe30Results] = React.useState<Kwp30RangeProbeResult[] | null>(null);
  const pollTimerRef = React.useRef<ReturnType<typeof setInterval> | null>(null);
  const runningActuatorRef = React.useRef<ActuatorDefinition | null>(null);
  runningActuatorRef.current = runningActuator;

  const vehicleContext = React.useMemo(
    () => ({ modelCode, ecuId: ecu.id, ddtTargetName: ddtDb?.targetName, hardwareHint }),
    [modelCode, ecu.id, ddtDb?.targetName, hardwareHint]
  );

  const inferredFuel = React.useMemo(
    () => (ecu.txId.toUpperCase() === '7E0' ? inferVehicleFuelType(vehicleContext) : 'any'),
    [ecu.txId, vehicleContext]
  );

  const isTcm = ecu.txId.trim().toUpperCase() === '7E1';
  const isJr710eTcm = isTcm && isNissanPlatformTcm(vehicleContext);
  const [tcmMode, setTcmMode] = React.useState<'road_test' | 'routines'>(
    isJr710eTcm ? 'road_test' : 'routines'
  );
  const hasDdtActuators = (ddtDb?.actuators?.length ?? 0) > 0;

  const actuators = React.useMemo(
    () =>
      getActuatorsForEcu(ecu.txId, ddtDb?.actuators, vehicleContext, {
        strictDdtOnly: hasDdtActuators && !includeGenericFallback,
      }),
    [ecu.txId, ddtDb?.actuators, vehicleContext, hasDdtActuators, includeGenericFallback]
  );

  const cylinderActuators = React.useMemo(
    () =>
      actuators
        .filter((a) => typeof a.cylinderNumber === 'number')
        .sort((a, b) => (a.cylinderNumber ?? 0) - (b.cylinderNumber ?? 0)),
    [actuators]
  );

  const nonCylinderActuators = React.useMemo(
    () => actuators.filter((a) => typeof a.cylinderNumber !== 'number'),
    [actuators]
  );

  const categories = React.useMemo(() => {
    const set = new Set<ActuatorCategory>();
    if (cylinderActuators.length > 0) set.add('Inyectores');
    for (const a of nonCylinderActuators) set.add(a.category);
    return Array.from(set);
  }, [cylinderActuators.length, nonCylinderActuators]);

  const showInjectorsOption = React.useMemo(() => {
    if (cylinderActuators.length === 0) return false;
    if (selectedCategory !== 'ALL' && selectedCategory !== 'Inyectores') return false;
    const q = searchTerm.trim().toLowerCase();
    if (!q) return true;
    return (
      'corte individual de inyectores cilindros'.includes(q) ||
      cylinderActuators.some(
        (c) => c.name.toLowerCase().includes(q) || c.startHex.toLowerCase().includes(q)
      )
    );
  }, [cylinderActuators, searchTerm, selectedCategory]);

  const filteredActuators = React.useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return nonCylinderActuators.filter((a) => {
      if (selectedCategory !== 'ALL' && a.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        a.name.toLowerCase().includes(q) ||
        (a.description ?? '').toLowerCase().includes(q) ||
        a.localIdHex.toLowerCase().includes(q) ||
        a.startHex.toLowerCase().includes(q)
      );
    });
  }, [nonCylinderActuators, selectedCategory, searchTerm]);

  const totalMenuOptions = nonCylinderActuators.length + (cylinderActuators.length > 0 ? 1 : 0);
  const modalActuator =
    activeModal?.kind === 'actuator'
      ? actuators.find((a) => a.id === activeModal.actuatorId) ?? null
      : null;

  const clearPollTimer = React.useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  // Reset filters and safely stop any running actuator when switching ECU or disconnecting
  React.useEffect(() => {
    setSelectedCategory('ALL');
    setSearchTerm('');
    setIncludeGenericFallback(false);
    setActiveModal(null);
    setErrorMsg(null);
    setProbe30Results(null);
    setTcmMode(isJr710eTcm ? 'road_test' : 'routines');
    return () => {
      clearPollTimer();
      const active = runningActuatorRef.current;
      if (active && uds && connected) {
        const ctrl = new ActuatorController(uds);
        ctrl.stopActuator(active).catch(() => undefined);
      }
      setRunningActuator(null);
    };
  }, [ecu.id, connected, uds, clearPollTimer, isJr710eTcm]);

  const syncSessionLabel = React.useCallback(() => {
    if (!uds) return;
    const sess = uds.getActiveSession();
    onSessionLabelChange(
      sess === 0xc0 ? 'Renault (C0)' : sess === 0x03 ? 'Extendida (03)' : 'Default (01)'
    );
  }, [uds, onSessionLabelChange]);

  const handleStopActuator = React.useCallback(
    async (actuator: ActuatorDefinition) => {
      if (!uds || !connected) return;
      clearPollTimer();
      setBusyActuatorId(actuator.id);
      setErrorMsg(null);
      try {
        await onSelectTargetChannel();
        const ctrl = new ActuatorController(uds);
        const res = await ctrl.stopActuator(actuator);
        setResultsMap((prev) => ({ ...prev, [actuator.id]: res }));
        if (runningActuatorRef.current?.id === actuator.id) {
          setRunningActuator(null);
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
        setRunningActuator(null);
      } finally {
        setBusyActuatorId(null);
      }
    },
    [clearPollTimer, connected, onSelectTargetChannel, uds]
  );

  const handleStartActuator = React.useCallback(
    async (actuator: ActuatorDefinition) => {
      if (!uds || !connected || busBusy) return;
      if (actuator.requiresConfirm) {
        const msg = [
          `¿Ejecutar "${actuator.name}" (${actuator.startHex})?`,
          actuator.conditionNote ? `\nCondiciones:\n${actuator.conditionNote}` : '',
          actuator.cautionNote ? `\nAdvertencia:\n${actuator.cautionNote}` : '',
        ]
          .filter(Boolean)
          .join('\n');
        if (!window.confirm(msg)) return;
      }
      await onPauseLiveIfNeeded();
      clearPollTimer();
      setBusyActuatorId(actuator.id);
      setErrorMsg(null);

      try {
        await onSelectTargetChannel();
        const ctrl = new ActuatorController(uds);

        // If another actuator is currently running (e.g. switching Injector 1 -> Injector 2), stop it cleanly first
        if (runningActuatorRef.current && runningActuatorRef.current.id !== actuator.id) {
          await ctrl.stopActuator(runningActuatorRef.current).catch(() => undefined);
          setRunningActuator(null);
        }

        const res = await ctrl.startActuator(actuator);
        syncSessionLabel();
        setResultsMap((prev) => ({ ...prev, [actuator.id]: res }));

        if (res.statusCode === 'running') {
          setRunningActuator(actuator);

          // Automatically poll Output Control Status for temporary controls so UI reflects completion
          if (actuator.statusHex) {
            let pollCount = 0;
            pollTimerRef.current = setInterval(async () => {
              pollCount++;
              if (pollCount > 20 || runningActuatorRef.current?.id !== actuator.id) {
                clearPollTimer();
                return;
              }
              try {
                const statusRes = await ctrl.pollActuatorStatus(actuator);
                setResultsMap((prev) => ({ ...prev, [actuator.id]: statusRes }));
                if (statusRes.statusCode !== 'running') {
                  clearPollTimer();
                  setRunningActuator(null);
                }
              } catch {
                clearPollTimer();
              }
            }, 1200);
          }
        } else {
          setRunningActuator(null);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/0x22|conditionsNotCorrect/i.test(msg)) {
          setErrorMsg(
            `${msg} — Condiciones no cumplidas para "${actuator.name}". Verifique si la ECU exige contacto ON con motor detenido o motor en ralentí (y temperatura / voltaje > 12V).`
          );
        } else if (/0x11|0x12|0x31/i.test(msg)) {
          setErrorMsg(
            `${msg} — Esta ECU no dispone del actuador "${actuator.name}" (LID 0x${actuator.localIdHex}) o requiere otra variante de motorización.`
          );
        } else {
          setErrorMsg(msg);
        }
        setRunningActuator(null);
      } finally {
        setBusyActuatorId(null);
      }
    },
    [
      busBusy,
      clearPollTimer,
      connected,
      onPauseLiveIfNeeded,
      onSelectTargetChannel,
      syncSessionLabel,
      uds,
    ]
  );

  const handlePollStatus = React.useCallback(
    async (actuator: ActuatorDefinition) => {
      if (!uds || !connected || busBusy) return;
      setBusyActuatorId(actuator.id);
      setErrorMsg(null);
      try {
        const ctrl = new ActuatorController(uds);
        const res = await ctrl.pollActuatorStatus(actuator);
        setResultsMap((prev) => ({ ...prev, [actuator.id]: res }));
        if (res.statusCode !== 'running' && runningActuatorRef.current?.id === actuator.id) {
          clearPollTimer();
          setRunningActuator(null);
        }
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyActuatorId(null);
      }
    },
    [busBusy, clearPollTimer, connected, uds]
  );

  const handleProbeKwpTcm = React.useCallback(async () => {
    if (!uds || !connected || busBusy || probing30) return;
    await onPauseLiveIfNeeded();
    setProbing30(true);
    setErrorMsg(null);
    try {
      await onSelectTargetChannel();
      const ctrl = new ActuatorController(uds);
      const res = await ctrl.probeSupportedKwpTcmWorkSupport();
      syncSessionLabel();
      setProbe30Results(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setProbing30(false);
    }
  }, [busBusy, connected, onPauseLiveIfNeeded, onSelectTargetChannel, probing30, syncSessionLabel, uds]);

  const disabled = !connected || busBusy || busyActuatorId !== null || probing30;

  const renderStatusBadge = (res?: ActuatorExecutionResult, isRunning?: boolean) => {
    if (isRunning || res?.statusCode === 'running') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/20 px-2 py-0.5 text-[10px] font-bold text-amber-200">
          <span className="h-1.5 w-1.5 rounded-full bg-amber-400 animate-pulse" />
          {res?.statusLabel ?? 'En progreso'}
        </span>
      );
    }
    if (!res) return null;
    if (res.statusCode === 'completed') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
          <CheckCircle2 className="h-3 w-3" />
          {res.statusLabel}
        </span>
      );
    }
    if (res.statusCode === 'stopped') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-slate-600 bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-300">
          {res.statusLabel}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/15 px-2 py-0.5 text-[10px] font-semibold text-rose-200">
        <AlertTriangle className="h-3 w-3" />
        {res.statusLabel}
      </span>
    );
  };

  return (
    <div className="space-y-4">
      {/* TCM Mode Switcher: Road Test Mode (JR710E ATSG Pages 5-6) vs Work Support Routines */}
      {isTcm && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-renault-border bg-renault-panel px-3.5 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setTcmMode('road_test')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-extrabold transition ${
                tcmMode === 'road_test'
                  ? 'bg-renault-gold text-slate-950 shadow-sm'
                  : 'border border-renault-border bg-renault-card text-slate-300 hover:border-renault-gold/60'
              }`}
            >
              <Gauge className="h-3.5 w-3.5" />
              Modo Pruebas en Ruta (JR710E)
            </button>
            <button
              type="button"
              onClick={() => setTcmMode('routines')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                tcmMode === 'routines'
                  ? 'bg-renault-gold text-slate-950 shadow-sm'
                  : 'border border-renault-border bg-renault-card text-slate-300 hover:border-renault-gold/60'
              }`}
            >
              <Sliders className="h-3.5 w-3.5" />
              Rutinas Work Support (0x31)
              <span className="rounded-full bg-slate-950/20 px-1.5 py-0.2 font-mono text-[10px]">
                {totalMenuOptions}
              </span>
            </button>
          </div>
          <span className="text-[11px] text-slate-400">
            {tcmMode === 'road_test'
              ? 'Tablas ATSG Pág. 5–6 en vivo · Velocidad MTR/OSS · Solenoides SOL MON'
              : 'Calibraciones y reseteos en parado (contacto ON · 0 km/h · P)'}
          </span>
        </div>
      )}

      {isTcm && tcmMode === 'road_test' ? (
        <Jr710eRoadTestPanel
          uds={uds}
          connected={connected}
          busBusy={busBusy}
          onSelectTargetChannel={onSelectTargetChannel}
          onPauseLiveIfNeeded={onPauseLiveIfNeeded}
          onSessionLabelChange={onSessionLabelChange}
        />
      ) : (
      <>
      {/* Active Test Banner + Safety Notice */}
      <div className="rounded-xl border border-renault-border bg-renault-panel p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-renault-gold/15 border border-renault-gold/30 text-renault-gold">
              <Sliders className="h-4 w-4" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-bold text-white">
                  Pruebas de Actuación — {ecu.displayName}
                </h3>
                {modelCode && modelCode !== 'ALL' && (
                  <span className="rounded bg-slate-800 border border-slate-700 px-1.5 py-0.5 font-mono text-[10px] text-renault-gold">
                    Perfil {modelCode}
                    {inferredFuel !== 'any'
                      ? ` · ${inferredFuel === 'diesel' ? 'Diésel' : 'Gasolina'}`
                      : ''}
                  </span>
                )}
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                <span>
                  {totalMenuOptions} {totalMenuOptions === 1 ? 'opción' : 'opciones'} · selecciona una para abrir su control
                </span>
                {hasDdtActuators && !includeGenericFallback ? (
                  <span className="rounded bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                    Solo XML exacto ({ddtDb?.targetName})
                  </span>
                ) : (
                  <span className="rounded bg-slate-800 border border-slate-700 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                    {hasDdtActuators ? 'XML + respaldo genérico' : 'Catálogo base ECU'}
                  </span>
                )}
              </div>
            </div>
          </div>

          {runningActuator && (
            <button
              type="button"
              onClick={() => handleStopActuator(runningActuator)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/60 bg-rose-500/25 px-3 py-1.5 text-xs font-bold text-rose-100 hover:bg-rose-500/35 transition animate-pulse"
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              Detener: {runningActuator.name}
            </button>
          )}
        </div>

        <div className="flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/5 px-3 py-2 text-[11px] text-amber-200/90">
          <ShieldAlert className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
          {isTcm ? (
            <span>
              <strong>Condiciones generales TCM:</strong> vehículo completamente detenido (<strong>0 km/h</strong>),
              palanca selectora en <strong>P</strong>, freno de estacionamiento puesto, batería{' '}
              <strong>&gt; 12 V</strong> y, para calibraciones/resets, <strong>contacto ON con motor apagado (KOEO)</strong>.
              Si existe un DTC activo en modo emergencia (o en ABS/VDC), el TCM puede rechazar la prueba con{' '}
              <code className="font-mono text-amber-100">NRC 0x22</code>.
            </span>
          ) : (
            <span>
              Verifique las condiciones de seguridad antes de accionar actuadores (freno de mano puesto, punto muerto).
              Para <strong>EGR, mariposa, bomba o electroválvulas</strong> use contacto ON con motor apagado; para{' '}
              <strong>corte de inyectores por cilindro</strong> puede operarlo en ralentí o apagado.
            </span>
          )}
        </div>

        {isJr710eTcm && (
          <div className="rounded-lg border border-sky-500/25 bg-sky-500/5 px-3 py-2.5 text-[11px] text-sky-100/90 space-y-2">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex items-start gap-2 min-w-0 flex-1">
                <Info className="h-4 w-4 text-sky-400 shrink-0 mt-0.5" />
                <span>
                  En la <strong>JR710E / RE7R01A</strong> (<code className="font-mono text-sky-200">N_H60B_TCM</code>),
                  a diferencia de las CVT Nissan, muchas calibraciones <strong>no llevan contador de degradación ATF</strong>
                  (solo adaptaciones de embrague que se reajustan o borran con rutina <code className="font-mono text-sky-200">0x31</code>).
                  Pulsa el botón de la derecha para consultar en solo lectura qué rutinas <code className="font-mono text-sky-200">0x31</code>,
                  escrituras <code className="font-mono text-sky-200">0x3B</code> y contador ATF (<code className="font-mono text-sky-200">21 03</code>) soporta exactamente tu TCM.
                </span>
              </div>
              <button
                type="button"
                onClick={handleProbeKwpTcm}
                disabled={disabled}
                title="Consulta de solo lectura (31 00 / 31 E0 / 3B 00 / 21 03): no borra ni activa nada"
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-200 hover:bg-sky-500/25 transition disabled:opacity-40 shrink-0"
              >
                {probing30 ? (
                  <RefreshCw className="h-3 w-3 animate-spin" />
                ) : (
                  <Radar className="h-3 w-3" />
                )}
                Detectar Rutinas 0x31 / 0x3B / ATF
              </button>
            </div>
            {probe30Results && (
              <div className="rounded-md border border-sky-500/20 bg-slate-950/60 px-2.5 py-1.5 font-mono text-[10px] space-y-0.5">
                {probe30Results.map((r) => (
                  <div key={r.requestHex} className="flex flex-wrap items-center gap-2">
                    <span className="text-amber-300">{r.requestHex}</span>
                    <span className="text-slate-400">({r.rangeLabel})</span>
                    <span className={r.supported ? 'text-emerald-300' : 'text-slate-300'}>
                      → {r.note}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {errorMsg && (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}
      </div>

      {/* Clean Actuator Option Menu (clicking any option opens its dedicated Modal) */}
      <div className="rounded-xl border border-renault-border bg-renault-panel overflow-hidden">
        <div className="border-b border-renault-border bg-renault-card/50 p-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setSelectedCategory('ALL')}
              className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                selectedCategory === 'ALL'
                  ? 'bg-renault-gold text-slate-950'
                  : 'bg-slate-800/80 text-slate-300 hover:text-white'
              }`}
            >
              Todos ({totalMenuOptions})
            </button>
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                  selectedCategory === cat
                    ? 'bg-renault-gold text-slate-950'
                    : 'bg-slate-800/80 text-slate-300 hover:text-white'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            {hasDdtActuators && (
              <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={includeGenericFallback}
                  onChange={(e) => setIncludeGenericFallback(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-500 bg-slate-800 accent-renault-gold"
                />
                Incluir genéricos
              </label>
            )}
            <div className="relative flex-1 sm:w-56">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Buscar prueba (EGR, FAN, inyector...)"
                className="w-full rounded-lg border border-renault-border bg-renault-slate pl-8 pr-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-renault-gold focus:outline-none"
              />
            </div>
          </div>
        </div>

        <div className="p-3">
          {!connected ? (
            <p className="py-8 text-center text-xs text-slate-500">
              Conecte la interfaz OBD2 para ejecutar pruebas de actuación en este módulo.
            </p>
          ) : !showInjectorsOption && filteredActuators.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500">
              {totalMenuOptions === 0
                ? 'No hay pruebas de actuación definidas para este módulo.'
                : 'Ninguna prueba coincide con el filtro actual.'}
            </p>
          ) : (
            <div className="grid gap-2 md:grid-cols-2">
              {/* Single grouped option for Cylinder Cut-Off (opens 4-cylinder modal on click) */}
              {showInjectorsOption && (() => {
                const activeCyl = cylinderActuators.find((c) => runningActuator?.id === c.id);
                return (
                  <button
                    type="button"
                    onClick={() => {
                      setErrorMsg(null);
                      setActiveModal({ kind: 'injectors' });
                    }}
                    className={`w-full text-left rounded-xl border px-3.5 py-3 transition flex items-center justify-between gap-3 ${
                      activeCyl
                        ? 'border-rose-500/60 bg-rose-500/10'
                        : 'border-renault-border bg-renault-card/55 hover:border-renault-gold/60 hover:bg-renault-card'
                    }`}
                  >
                    <div className="flex items-start gap-2.5 min-w-0">
                      <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-renault-gold/15 border border-renault-gold/30 text-renault-gold">
                        <Flame className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-white">
                          Corte Individual de Inyectores (Cilindros 1–{cylinderActuators.length})
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                          <span>Inyectores</span>
                          <span>·</span>
                          <span>Motor en ralentí</span>
                          {activeCyl && (
                            <span className="rounded bg-rose-500/25 px-1.5 py-0.5 font-bold text-rose-200 animate-pulse">
                              Cil. {activeCyl.cylinderNumber} CORTADO
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
                  </button>
                );
              })()}

              {/* Individual actuator option buttons */}
              {filteredActuators.map((act) => {
                const isRunning = runningActuator?.id === act.id;
                const res = resultsMap[act.id];
                return (
                  <button
                    key={act.id}
                    type="button"
                    onClick={() => {
                      setErrorMsg(null);
                      setActiveModal({ kind: 'actuator', actuatorId: act.id });
                    }}
                    className={`w-full text-left rounded-xl border px-3.5 py-3 transition flex items-center justify-between gap-3 ${
                      isRunning
                        ? 'border-amber-500/60 bg-amber-500/10'
                        : 'border-renault-border bg-renault-card/45 hover:border-renault-gold/60 hover:bg-renault-card'
                    }`}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-xs font-bold text-white truncate">{act.name}</div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-amber-300/90">
                          {act.startHex}
                        </span>
                        <span>{act.category}</span>
                        <span>· {PRECONDITION_LABELS[act.precondition]}</span>
                        {act.source === 'ddt2000' && (
                          <span className="rounded bg-sky-500/15 border border-sky-500/30 px-1 py-0.2 text-[9px] font-semibold text-sky-300">
                            DDT
                          </span>
                        )}
                      </div>
                      {(isRunning || res) && (
                        <div className="pt-1">{renderStatusBadge(res, isRunning)}</div>
                      )}
                    </div>
                    <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Dedicated Modal for Selected Actuator / Cylinder Cut-Off */}
      {activeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <div className="flex max-h-[88vh] w-full max-w-2xl flex-col rounded-2xl border border-renault-border bg-renault-panel shadow-2xl overflow-hidden">
            {/* Modal Header */}
            <div className="flex items-start justify-between gap-3 border-b border-renault-border bg-renault-card px-5 py-3.5">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-bold text-white">
                    {activeModal.kind === 'injectors'
                      ? `Corte Individual de Inyectores (Cilindros 1–${cylinderActuators.length})`
                      : modalActuator?.name ?? 'Prueba de Actuación'}
                  </h3>
                  {activeModal.kind === 'actuator' && modalActuator && (
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                      {modalActuator.startHex}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-[11px] text-slate-400">
                  {ecu.displayName} (TX {ecu.txId}) ·{' '}
                  {activeModal.kind === 'injectors'
                    ? 'Motor en ralentí'
                    : modalActuator
                    ? PRECONDITION_LABELS[modalActuator.precondition]
                    : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={async () => {
                  const active = runningActuatorRef.current;
                  const belongsHere =
                    active &&
                    (activeModal.kind === 'injectors'
                      ? typeof active.cylinderNumber === 'number'
                      : active.id === activeModal.actuatorId);
                  if (belongsHere && active) {
                    await handleStopActuator(active);
                  }
                  setActiveModal(null);
                }}
                title="Cerrar (detiene automáticamente el actuador si está activo)"
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {errorMsg && (
                <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                  {errorMsg}
                </div>
              )}

              {ecu.txId.toUpperCase() === '7E0' && (() => {
                let preset: MiniMonitorPreset = 'general';
                if (activeModal.kind === 'injectors') {
                  preset = 'injectors';
                } else if (modalActuator) {
                  const n = `${modalActuator.name} ${modalActuator.category}`.toLowerCase();
                  if (/caudal|vcv|imv|mprop|meun|dosificad|bomba|riel|rail|pcv|regulador de presi/.test(n)) {
                    preset = 'fuel_regulator';
                  } else if (/dpf|fap|holl|escape|5\.?[oº]/.test(n)) {
                    preset = 'dpf_fuel';
                  } else if (/egr|turbo|boost|admisi|mariposa|maf|map/.test(n)) {
                    preset = 'egr_turbo';
                  } else if (/inyect|cilind/.test(n)) {
                    preset = 'injectors';
                  }
                }
                return (
                  <LiveMiniMonitor
                    uds={uds}
                    connected={connected}
                    active={true}
                    paused={busyActuatorId !== null || busBusy}
                    preset={preset}
                  />
                );
              })()}

              {activeModal.kind === 'injectors' ? (
                <>
                  <p className="text-xs text-slate-300">
                    Pulsa un cilindro para cortar su inyección y comparar la caída de RPM. Al activar otro cilindro, el anterior se restaura automáticamente. Al cerrar esta ventana también se restaurará cualquier cilindro cortado.
                  </p>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {cylinderActuators.map((cyl) => {
                      const isRunning = runningActuator?.id === cyl.id;
                      const isBusy = busyActuatorId === cyl.id;
                      const res = resultsMap[cyl.id];

                      return (
                        <div
                          key={cyl.id}
                          className={`rounded-xl border p-3 transition flex flex-col justify-between gap-2.5 ${
                            isRunning
                              ? 'border-rose-500/60 bg-rose-500/10'
                              : 'border-renault-border bg-renault-card/70'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-xs font-bold text-white">
                              Cilindro {cyl.cylinderNumber}
                            </span>
                            <span className="font-mono text-[10px] text-slate-400">
                              {cyl.startHex}
                            </span>
                          </div>

                          <div className="min-h-[22px]">
                            {isRunning ? (
                              <span className="inline-flex items-center gap-1 rounded bg-rose-500/25 px-1.5 py-0.5 text-[10px] font-bold text-rose-200">
                                <Activity className="h-3 w-3 animate-pulse" />
                                CORTADO
                              </span>
                            ) : res ? (
                              renderStatusBadge(res, false)
                            ) : (
                              <span className="text-[10px] text-emerald-300/80">
                                Inyección normal
                              </span>
                            )}
                          </div>

                          {!isRunning ? (
                            <button
                              type="button"
                              onClick={() => handleStartActuator(cyl)}
                              disabled={disabled}
                              className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-renault-gold px-2.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-yellow-300 transition disabled:opacity-40"
                            >
                              {isBusy ? (
                                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Zap className="h-3.5 w-3.5" />
                              )}
                              Apagar
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleStopActuator(cyl)}
                              disabled={isBusy}
                              className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-emerald-500/50 bg-emerald-500/20 px-2.5 py-1.5 text-xs font-bold text-emerald-200 hover:bg-emerald-500/30 transition"
                            >
                              <Square className="h-3 w-3 fill-current" />
                              Restaurar
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              ) : modalActuator ? (() => {
                const isRunning = runningActuator?.id === modalActuator.id;
                const isBusy = busyActuatorId === modalActuator.id;
                const res = resultsMap[modalActuator.id];

                return (
                  <div className="space-y-3">
                    {modalActuator.description && (
                      <p className="text-xs text-slate-200 leading-relaxed">
                        {modalActuator.description}
                      </p>
                    )}

                    {modalActuator.conditionNote && (
                      <div className="flex items-start gap-2 rounded-lg border border-slate-700/80 bg-slate-900/70 p-3 text-xs text-slate-200 leading-snug">
                        <ClipboardList className="h-4 w-4 text-sky-400 shrink-0 mt-0.5" />
                        <span>
                          <strong className="text-sky-300">Condiciones:</strong>{' '}
                          {modalActuator.conditionNote}
                        </span>
                      </div>
                    )}

                    {modalActuator.cautionNote && (
                      <div className="flex items-start gap-2 rounded-lg border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-200 leading-snug">
                        <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
                        <span>{modalActuator.cautionNote}</span>
                      </div>
                    )}

                    <div className="rounded-xl border border-renault-border bg-[#0A0F18] p-3.5 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="text-slate-400 font-semibold">Estado de ejecución</span>
                        {renderStatusBadge(res, isRunning) ?? (
                          <span className="text-[11px] text-slate-500">En espera</span>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-3 font-mono text-[10px] text-slate-400">
                        <span>Inicio: {modalActuator.startHex}</span>
                        {modalActuator.stopHex && <span>Parada: {modalActuator.stopHex}</span>}
                        {res?.rawResponseHex && (
                          <span className="text-emerald-300">RX: {res.rawResponseHex}</span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                      {!isRunning ? (
                        <button
                          type="button"
                          onClick={() => handleStartActuator(modalActuator)}
                          disabled={disabled}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-renault-gold px-4 py-2 text-xs font-bold text-slate-950 hover:bg-yellow-300 transition disabled:opacity-40"
                        >
                          {isBusy ? (
                            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Play className="h-3.5 w-3.5 fill-current" />
                          )}
                          {modalActuator.protocol === 'routine_31'
                            ? 'Ejecutar Rutina'
                            : modalActuator.protocol === 'kwp_3b'
                            ? 'Ejecutar Reinicio'
                            : 'Activar Actuador'}
                        </button>
                      ) : (
                        <>
                          {modalActuator.statusHex && (
                            <button
                              type="button"
                              onClick={() => handlePollStatus(modalActuator)}
                              disabled={isBusy}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-renault-border bg-slate-800 px-3 py-2 text-xs text-slate-200 hover:border-renault-gold/60 disabled:opacity-40"
                            >
                              <RefreshCw className={`h-3.5 w-3.5 ${isBusy ? 'animate-spin' : ''}`} />
                              Consultar Estado
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleStopActuator(modalActuator)}
                            disabled={isBusy}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/50 bg-rose-500/20 px-4 py-2 text-xs font-bold text-rose-200 hover:bg-rose-500/30 transition"
                          >
                            <Square className="h-3.5 w-3.5 fill-current" />
                            Detener / Restaurar
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })() : null}
            </div>
          </div>
        </div>
      )}
      </>
      )}
    </div>
  );
};
