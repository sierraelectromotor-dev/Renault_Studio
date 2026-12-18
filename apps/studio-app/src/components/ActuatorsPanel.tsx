import React from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Flame,
  Info,
  Play,
  Radar,
  RefreshCw,
  Search,
  ShieldAlert,
  Square,
  Sliders,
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

  const actuators = React.useMemo(
    () => getActuatorsForEcu(ecu.txId, ddtDb?.actuators, vehicleContext),
    [ecu.txId, ddtDb?.actuators, vehicleContext]
  );

  const cylinderActuators = React.useMemo(
    () =>
      actuators
        .filter((a) => typeof a.cylinderNumber === 'number')
        .sort((a, b) => (a.cylinderNumber ?? 0) - (b.cylinderNumber ?? 0)),
    [actuators]
  );

  const categories = React.useMemo(() => {
    const set = new Set<ActuatorCategory>();
    for (const a of actuators) set.add(a.category);
    return Array.from(set);
  }, [actuators]);

  const filteredActuators = React.useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return actuators.filter((a) => {
      if (selectedCategory !== 'ALL' && a.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        a.name.toLowerCase().includes(q) ||
        (a.description ?? '').toLowerCase().includes(q) ||
        a.localIdHex.toLowerCase().includes(q) ||
        a.startHex.toLowerCase().includes(q)
      );
    });
  }, [actuators, selectedCategory, searchTerm]);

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
    setErrorMsg(null);
    setProbe30Results(null);
    return () => {
      clearPollTimer();
      const active = runningActuatorRef.current;
      if (active && uds && connected) {
        const ctrl = new ActuatorController(uds);
        ctrl.stopActuator(active).catch(() => undefined);
      }
      setRunningActuator(null);
    };
  }, [ecu.id, connected, uds, clearPollTimer]);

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

  const handleProbeKwp30 = React.useCallback(async () => {
    if (!uds || !connected || busBusy || probing30) return;
    await onPauseLiveIfNeeded();
    setProbing30(true);
    setErrorMsg(null);
    try {
      await onSelectTargetChannel();
      const ctrl = new ActuatorController(uds);
      const res = await ctrl.probeSupportedKwp30Ranges();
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
              <p className="text-[11px] text-slate-400">
                {actuators.length} actuadores filtrados para este vehículo (Servicio 0x30 / 0x31 · Sesión automática 10 C0 + TesterPresent)
              </p>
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
                  El XML oficial DDT2000 de la <strong>JR710E / RE7R01A</strong> (<code className="font-mono text-sky-200">N_H60B_TCM</code>)
                  solo publica rutinas <strong>Work Support (0x31)</strong> y no define IDs <code className="font-mono text-sky-200">0x30</code> de
                  solenoides individuales. Para verificar solenoides en vivo sin adivinar comandos, revise las corrientes{' '}
                  <strong>SOL MON</strong> en <em>Datos en Vivo</em> (resistencia bobinas PWM: 5.0–7.5 Ω · Anti-Interlock: 24–30 Ω).
                </span>
              </div>
              <button
                type="button"
                onClick={handleProbeKwp30}
                disabled={disabled}
                title="Consulta de solo lectura (30 00 / 30 20 / 30 40 / 30 60): no activa ningún solenoide"
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-200 hover:bg-sky-500/25 transition disabled:opacity-40 shrink-0"
              >
                {probing30 ? (
                  <RefreshCw className="h-3 w-3 animate-spin" />
                ) : (
                  <Radar className="h-3 w-3" />
                )}
                Verificar soporte 0x30 (solo lectura)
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

      {/* Dedicated Injector Cut-Off Bar (Cylinders 1..4) for Engine ECMs */}
      {cylinderActuators.length > 0 && (
        <div className="rounded-xl border border-renault-gold/35 bg-renault-panel p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Flame className="h-4 w-4 text-renault-gold" />
              <h4 className="text-xs font-bold uppercase tracking-wider text-white">
                Corte Individual de Inyectores (Cilindros 1–4)
              </h4>
            </div>
            <span className="text-[11px] text-slate-400">
              Pulsa un cilindro para desactivarlo/probarlo; al elegir otro se restaura el anterior automáticamente.
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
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
                    <span className="font-mono text-[10px] text-slate-400">{cyl.startHex}</span>
                  </div>

                  <div className="min-h-[20px]">
                    {isRunning ? (
                      <span className="inline-flex items-center gap-1 rounded bg-rose-500/25 px-1.5 py-0.5 text-[10px] font-bold text-rose-200">
                        <Activity className="h-3 w-3 animate-pulse" />
                        CORTADO / EN PRUEBA
                      </span>
                    ) : res ? (
                      renderStatusBadge(res, false)
                    ) : (
                      <span className="text-[10px] text-emerald-300/80">Inyección normal</span>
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
                      Apagar / Probar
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
        </div>
      )}

      {/* Full Actuator List for Current Module */}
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
              Todos ({actuators.length})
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

          <div className="relative w-full sm:w-56">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Buscar actuador (EGR, FAN...)"
              className="w-full rounded-lg border border-renault-border bg-renault-slate pl-8 pr-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-renault-gold focus:outline-none"
            />
          </div>
        </div>

        <div className="p-3">
          {!connected ? (
            <p className="py-8 text-center text-xs text-slate-500">
              Conecte la interfaz OBD2 para ejecutar pruebas de actuación en este módulo.
            </p>
          ) : filteredActuators.length === 0 ? (
            <p className="py-8 text-center text-xs text-slate-500">
              {actuators.length === 0
                ? 'No hay pruebas de actuación predefinidas para este módulo. Si existe un archivo DDT2000 emparejado con Output Control (0x30), aparecerán aquí automáticamente.'
                : 'Ningún actuador coincide con el filtro actual.'}
            </p>
          ) : (
            <div className="grid gap-2.5 md:grid-cols-2">
              {filteredActuators.map((act) => {
                const isRunning = runningActuator?.id === act.id;
                const isBusy = busyActuatorId === act.id;
                const res = resultsMap[act.id];

                return (
                  <div
                    key={act.id}
                    className={`rounded-xl border p-3 transition flex flex-col justify-between gap-2.5 ${
                      isRunning
                        ? 'border-amber-500/50 bg-amber-500/10'
                        : 'border-renault-border bg-renault-card/45 hover:border-slate-600'
                    }`}
                  >
                    <div className="space-y-1">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-white leading-snug">
                            {act.name}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400">
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-amber-300/90">
                              {act.startHex}
                            </span>
                            <span>{PRECONDITION_LABELS[act.precondition]}</span>
                            {act.source === 'ddt2000' && (
                              <span className="rounded bg-sky-500/15 border border-sky-500/30 px-1.5 py-0.5 text-[9px] font-semibold text-sky-300">
                                DDT2000
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {act.description && (
                        <p className="text-[11px] text-slate-400 leading-snug">{act.description}</p>
                      )}

                      {act.conditionNote && (
                        <div className="mt-1.5 flex items-start gap-1.5 rounded-lg border border-slate-700/80 bg-slate-900/70 px-2 py-1.5 text-[10px] text-slate-200 leading-snug">
                          <ClipboardList className="h-3.5 w-3.5 text-sky-400 shrink-0 mt-0.5" />
                          <span>
                            <strong className="text-sky-300">Condiciones:</strong> {act.conditionNote}
                          </span>
                        </div>
                      )}

                      {act.cautionNote && (
                        <div className="mt-1 flex items-start gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-1.5 text-[10px] text-amber-200 leading-snug">
                          <AlertTriangle className="h-3.5 w-3.5 text-amber-400 shrink-0 mt-0.5" />
                          <span>{act.cautionNote}</span>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-renault-border/50">
                      <div className="min-h-[20px] flex items-center">
                        {renderStatusBadge(res, isRunning)}
                      </div>

                      <div className="flex items-center gap-1.5">
                        {!isRunning ? (
                          <button
                            type="button"
                            onClick={() => handleStartActuator(act)}
                            disabled={disabled}
                            className="inline-flex items-center gap-1 rounded-lg bg-renault-gold px-2.5 py-1 text-[11px] font-bold text-slate-950 hover:bg-yellow-300 transition disabled:opacity-40"
                          >
                            {isBusy ? (
                              <RefreshCw className="h-3 w-3 animate-spin" />
                            ) : (
                              <Play className="h-3 w-3 fill-current" />
                            )}
                            {act.protocol === 'routine_31' ? 'Ejecutar' : 'Activar'}
                          </button>
                        ) : (
                          <>
                            {act.statusHex && (
                              <button
                                type="button"
                                onClick={() => handlePollStatus(act)}
                                disabled={isBusy}
                                title="Consultar estado actual del actuador"
                                className="inline-flex items-center gap-1 rounded-lg border border-renault-border bg-slate-800 px-2 py-1 text-[11px] text-slate-200 hover:border-renault-gold/60 disabled:opacity-40"
                              >
                                <RefreshCw className={`h-3 w-3 ${isBusy ? 'animate-spin' : ''}`} />
                                Estado
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => handleStopActuator(act)}
                              disabled={isBusy}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-500/50 bg-rose-500/20 px-2.5 py-1 text-[11px] font-bold text-rose-200 hover:bg-rose-500/30 transition"
                            >
                              <Square className="h-3 w-3 fill-current" />
                              Detener
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
