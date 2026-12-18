import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  Flame,
  KeyRound,
  Loader2,
  Play,
  RefreshCw,
  ShieldAlert,
  Sliders,
  Sparkles,
  Square,
  Compass,
  Syringe,
  Wrench,
  X,
  XCircle,
} from 'lucide-react';
import {
  AirbagWizard,
  ClusterUchWizard,
  computeRenaultVinCrc16,
  EDC17C42_WORKSHOP_ROUTINES,
  Edc17RoutinesWizard,
  EpsWizard,
  getSpecialRoutinesForEcu,
  InjectorsDpfWizard,
  RENAULT_ECU_CAPABILITIES,
  UchKeysWizard,
  validateImaCode,
  type AirbagStatusReport,
  type BackupManager,
  type CodingFeatureState,
  type DpfRegenTick,
  type DpfTelemetry,
  type DynamicRoutineStatus,
  type EcuDefinition,
  type Edc17WorkshopRoutine,
  type EpsStatusReport,
  type InjectorCodeEntry,
  type SpecialRoutineId,
  type UchImmoStatus,
  type UdsEngine,
  type WizardStepProgress,
} from '@renault-studio/core-uds';

import { LiveMiniMonitor } from './LiveMiniMonitor';

type WizardTab = SpecialRoutineId;

interface WizardsPanelProps {
  selectedEcu: EcuDefinition;
  modelCode?: string;
  hardwareHint?: string;
  uds: UdsEngine | null;
  backupManager: BackupManager;
  connected: boolean;
  onBackupsChanged: () => void;
}

const StepChecklist: React.FC<{ steps: WizardStepProgress[] }> = ({ steps }) => {
  if (steps.length === 0) return null;
  return (
    <div className="mt-4 rounded-lg border border-renault-border bg-[#0A0F18] p-3 space-y-2">
      <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
        Progreso del Asistente Guiado
      </div>
      {steps.map((s) => (
        <div key={s.stepId} className="flex items-start gap-2 text-xs">
          {s.status === 'running' && (
            <Loader2 className="h-4 w-4 text-renault-gold animate-spin shrink-0 mt-0.5" />
          )}
          {s.status === 'done' && (
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
          )}
          {s.status === 'error' && (
            <XCircle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
          )}
          {s.status === 'warning' && (
            <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
          )}
          <div className="min-w-0">
            <div className="font-medium text-slate-100">{s.label}</div>
            {s.detail && <div className="text-[11px] text-slate-400 font-mono">{s.detail}</div>}
          </div>
        </div>
      ))}
    </div>
  );
};

export const WizardsPanel: React.FC<WizardsPanelProps> = ({
  selectedEcu,
  modelCode,
  hardwareHint,
  uds,
  backupManager,
  connected,
  onBackupsChanged,
}) => {
  const [showAllModules, setShowAllModules] = React.useState(false);

  const ecuRoutines = React.useMemo(
    () =>
      getSpecialRoutinesForEcu(selectedEcu.txId, {
        modelCode,
        ecuId: selectedEcu.id,
        hardwareHint,
      }),
    [hardwareHint, modelCode, selectedEcu.id, selectedEcu.txId]
  );

  const visibleRoutines = showAllModules ? RENAULT_ECU_CAPABILITIES.routines : ecuRoutines;
  const [tab, setTab] = React.useState<WizardTab>(ecuRoutines[0]?.id ?? 'injectors_dpf');

  // Whenever the user switches ECU or toggles scope, keep the active tab locked to an applicable routine
  React.useEffect(() => {
    setShowAllModules(false);
  }, [selectedEcu.id]);

  React.useEffect(() => {
    if (visibleRoutines.length > 0 && !visibleRoutines.some((r) => r.id === tab)) {
      setTab(visibleRoutines[0].id);
    }
  }, [tab, visibleRoutines]);
  const [busy, setBusy] = React.useState(false);
  const [steps, setSteps] = React.useState<WizardStepProgress[]>([]);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  // EPS state
  const [epsStatus, setEpsStatus] = React.useState<EpsStatusReport | null>(null);

  // Airbag state
  const [airbagStatus, setAirbagStatus] = React.useState<AirbagStatusReport | null>(null);

  // UCH Keys state
  const [uchStatus, setUchStatus] = React.useState<UchImmoStatus | null>(null);
  const [customPin, setCustomPin] = React.useState('');

  // Injectors & DPF state
  const [injectors, setInjectors] = React.useState<InjectorCodeEntry[]>([]);
  const [injectorProtocolLabel, setInjectorProtocolLabel] = React.useState<string | null>(null);
  const [injectorCodeLength, setInjectorCodeLength] = React.useState<6 | 7 | undefined>(undefined);
  const [dpfTelemetry, setDpfTelemetry] = React.useState<DpfTelemetry | null>(null);
  const [dpfTick, setDpfTick] = React.useState<DpfRegenTick | null>(null);
  const injWizardRef = React.useRef<InjectorsDpfWizard | null>(null);

  // EDC17 Maintenance / Workshop Routines state
  const [selectedEdc17Routine, setSelectedEdc17Routine] =
    React.useState<Edc17WorkshopRoutine | null>(null);
  const [edc17DynamicStatus, setEdc17DynamicStatus] =
    React.useState<DynamicRoutineStatus | null>(null);
  const [rvlvState, setRvlvState] = React.useState<{ enabled: boolean; rawHex: string } | null>(null);
  const [vinDraft, setVinDraft] = React.useState('');
  const [vinCrcOverride, setVinCrcOverride] = React.useState('');
  const [edc17CodingMsg, setEdc17CodingMsg] = React.useState<string | null>(null);

  // Cluster / UCH coding state
  const [codingFeatures, setCodingFeatures] = React.useState<CodingFeatureState[]>([]);
  const [draftToggles, setDraftToggles] = React.useState<Record<string, boolean>>({});

  const pushStep = (update: WizardStepProgress) => {
    setSteps((prev) => {
      const idx = prev.findIndex((p) => p.stepId === update.stepId);
      if (idx >= 0) {
        const clone = [...prev];
        clone[idx] = update;
        return clone;
      }
      return [...prev, update];
    });
  };

  const resetRunFeedback = () => {
    setSteps([]);
    setErrorMsg(null);
  };

  // --- EPS ---
  const handleReadEps = async () => {
    if (!uds || !connected) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const w = new EpsWizard(uds, backupManager);
      setEpsStatus(await w.readStatus());
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleVirginizeEps = async () => {
    if (!uds || !connected) return;
    setBusy(true);
    resetRunFeedback();
    try {
      const w = new EpsWizard(uds, backupManager);
      const res = await w.runVirginizeAndClearImmo(pushStep);
      setEpsStatus(res.after);
      onBackupsChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  // --- Airbag ---
  const handleReadAirbag = async () => {
    if (!uds || !connected) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const w = new AirbagWizard(uds, backupManager);
      setAirbagStatus(await w.readStatus());
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleClearCrash = async () => {
    if (!uds || !connected) return;
    setBusy(true);
    resetRunFeedback();
    try {
      const w = new AirbagWizard(uds, backupManager);
      const res = await w.runClearCrashData(pushStep);
      setAirbagStatus(res.after);
      onBackupsChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  // --- UCH Keys ---
  const handleReadUch = async () => {
    if (!uds || !connected) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const w = new UchKeysWizard(uds, backupManager);
      const st = await w.readImmoStatus();
      setUchStatus(st);
      setCustomPin(st.derivedPinHex);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleLearnKey = async () => {
    if (!uds || !connected) return;
    setBusy(true);
    resetRunFeedback();
    try {
      const w = new UchKeysWizard(uds, backupManager);
      await w.runLearnTransponderKey(pushStep, { customPinHex: customPin });
      setUchStatus(await w.readImmoStatus());
      onBackupsChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  // --- Injectors & DPF ---
  const handleReadInjectorsAndDpf = async () => {
    if (!uds || !connected) return;
    setBusy(true);
    setErrorMsg(null);
    setInjectorProtocolLabel(null);
    try {
      const w = new InjectorsDpfWizard(uds, backupManager);
      injWizardRef.current = w;
      const inj = await w.readInjectors();
      setInjectors(inj.injectors);
      setInjectorProtocolLabel(inj.protocolLabel);
      setInjectorCodeLength(inj.codeLength);
      // Do not fail injector read if the ECM does not expose DPF DIDs (e.g. bench EDC16)
      setDpfTelemetry(await w.readDpfTelemetry().catch(() => null));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleWriteInjectors = async () => {
    if (!uds || !connected || injectors.length === 0) return;
    setBusy(true);
    resetRunFeedback();
    try {
      const w = new InjectorsDpfWizard(uds, backupManager);
      const res = await w.writeInjectors(injectors, pushStep);
      setInjectors(res.verified);
      onBackupsChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRunDpfRegen = async () => {
    if (!uds || !connected) return;
    setBusy(true);
    resetRunFeedback();
    setDpfTick(null);
    try {
      const w = new InjectorsDpfWizard(uds, backupManager);
      injWizardRef.current = w;
      const res = await w.runForcedDpfRegeneration(
        (tick) => {
          setDpfTick(tick);
          setDpfTelemetry(tick.telemetry);
        },
        pushStep,
        550
      );
      setDpfTelemetry(res.finalTelemetry);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  // --- Cluster & UCH Coding ---
  const handleReadCoding = async () => {
    if (!uds || !connected) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const w = new ClusterUchWizard(uds, backupManager);
      const list = await w.readAllCodingFeatures();
      setCodingFeatures(list);
      const nextDraft: Record<string, boolean> = {};
      for (const f of list) {
        nextDraft[`${f.ecuId}:${f.did}`] = f.enabled;
      }
      setDraftToggles(nextDraft);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const pendingCodingChanges = React.useMemo(() => {
    return codingFeatures
      .filter((f) => draftToggles[`${f.ecuId}:${f.did}`] !== f.enabled)
      .map((f) => ({
        ecuId: f.ecuId,
        did: f.did,
        enabled: Boolean(draftToggles[`${f.ecuId}:${f.did}`]),
      }));
  }, [codingFeatures, draftToggles]);

  const handleApplyCoding = async () => {
    if (!uds || !connected || pendingCodingChanges.length === 0) return;
    setBusy(true);
    resetRunFeedback();
    try {
      const w = new ClusterUchWizard(uds, backupManager);
      const res = await w.applyCodingChanges(pendingCodingChanges, pushStep);
      setCodingFeatures(res.updatedFeatures);
      const nextDraft: Record<string, boolean> = {};
      for (const f of res.updatedFeatures) {
        nextDraft[`${f.ecuId}:${f.did}`] = f.enabled;
      }
      setDraftToggles(nextDraft);
      onBackupsChanged();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const routineIcons: Record<WizardTab, React.ReactNode> = {
    eps: <Compass className="h-3.5 w-3.5" />,
    airbag: <ShieldAlert className="h-3.5 w-3.5" />,
    uch_keys: <KeyRound className="h-3.5 w-3.5" />,
    injectors_dpf: <Syringe className="h-3.5 w-3.5" />,
    edc17_maintenance: <Wrench className="h-3.5 w-3.5" />,
    cluster_uch: <Sliders className="h-3.5 w-3.5" />,
  };

  const hasActiveRoutine = visibleRoutines.some((r) => r.id === tab);

  return (
    <div className="space-y-4">
      {/* Selected ECU Context + Filtered Routine Tabs */}
      <div className="rounded-xl border border-renault-border bg-renault-panel p-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-bold text-white">
              Rutinas Especiales — {selectedEcu.displayName}
            </span>
            <span className="rounded bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
              TX {selectedEcu.txId}
            </span>
            <span className="text-[11px] text-slate-400">
              {ecuRoutines.length === 1
                ? '1 rutina disponible para esta ECU'
                : `${ecuRoutines.length} rutinas disponibles para esta ECU`}
            </span>
          </div>
          {RENAULT_ECU_CAPABILITIES.routines.length > ecuRoutines.length && (
            <button
              type="button"
              onClick={() => setShowAllModules((prev) => !prev)}
              className="rounded-lg border border-renault-border bg-renault-card px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:border-renault-gold/60 hover:text-white transition"
            >
              {showAllModules
                ? `Solo ${selectedEcu.txId} (${ecuRoutines.length})`
                : `Ver otros módulos (${RENAULT_ECU_CAPABILITIES.routines.length})`}
            </button>
          )}
        </div>

        {visibleRoutines.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {visibleRoutines.map((r) => (
              <button
                key={r.id}
                onClick={() => {
                  setTab(r.id);
                  resetRunFeedback();
                }}
                title={r.shortDescription}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition ${
                  tab === r.id
                    ? 'bg-renault-gold text-slate-950 shadow-sm'
                    : 'bg-renault-card text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                {routineIcons[r.id]}
                {r.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {visibleRoutines.length === 0 && (
        <div className="rounded-xl border border-renault-border bg-renault-panel p-6 text-center space-y-2">
          <p className="text-sm font-semibold text-white">
            No hay rutinas especiales configuradas para {selectedEcu.displayName} (TX {selectedEcu.txId}).
          </p>
          <p className="text-xs text-slate-400">
            Seleccione otro módulo en el árbol de topología (por ejemplo ECM, UCH, EPS, Airbag o Cuadro) o use la pestaña <strong>Actuadores</strong>.
          </p>
        </div>
      )}

      {!connected && visibleRoutines.length > 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
          Conecte el Simulador de Banco o una interfaz vLinker FS/FD en la barra superior para ejecutar los asistentes guiados.
        </div>
      )}

      {errorMsg && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}

      {/* 1. EPS / DAE Wizard */}
      {hasActiveRoutine && tab === 'eps' && (
        <div className="rounded-xl border border-renault-border bg-renault-panel p-4 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-white">
                Dirección Asistida Eléctrica (EPS / DAE) — Virginización & Clear Immo Code
              </h3>
              <p className="mt-0.5 text-xs text-slate-400">
                Respaldo automático obligatorio (.json + .bin), verificación de batería ≥ 12.2V, sesión 10 C0, Security Access 27 y rutina Clear Immo (31 01 F010).
              </p>
            </div>
            <div className="flex gap-2">
              <button
                onClick={handleReadEps}
                disabled={!connected || busy}
                className="rounded-lg border border-renault-border bg-renault-card px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-renault-gold/60 disabled:opacity-40"
              >
                Leer Estado EPS
              </button>
              <button
                onClick={handleVirginizeEps}
                disabled={!connected || busy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-renault-gold px-3.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-yellow-300 disabled:opacity-40"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Ejecutar Virginización EPS
              </button>
            </div>
          </div>

          {epsStatus && (
            <div className="grid gap-3 sm:grid-cols-4">
              <div className="rounded-lg border border-renault-border bg-renault-card p-3">
                <div className="text-[11px] text-slate-400">Estado Inmovilizador</div>
                <div
                  className={`mt-1 text-sm font-bold ${
                    epsStatus.isVirgin ? 'text-emerald-400' : 'text-amber-300'
                  }`}
                >
                  {epsStatus.isVirgin ? 'VIRGEN (0x00)' : 'CODIFICADO (0x01)'}
                </div>
              </div>
              <div className="rounded-lg border border-renault-border bg-renault-card p-3">
                <div className="text-[11px] text-slate-400">Referencia EPS</div>
                <div className="mt-1 font-mono text-sm text-white">{epsStatus.partNumber}</div>
              </div>
              <div className="rounded-lg border border-renault-border bg-renault-card p-3">
                <div className="text-[11px] text-slate-400">Voltaje Batería</div>
                <div className="mt-1 font-mono text-sm text-emerald-300">
                  {epsStatus.batteryVoltage.toFixed(1)} V
                </div>
              </div>
              <div className="rounded-lg border border-renault-border bg-renault-card p-3">
                <div className="text-[11px] text-slate-400">DTCs en EPS</div>
                <div className="mt-1 font-mono text-sm text-white">{epsStatus.dtcCount}</div>
              </div>
            </div>
          )}

          <StepChecklist steps={steps} />
        </div>
      )}

      {/* 2. Airbag SRS Wizard */}
      {hasActiveRoutine && tab === 'airbag' && (
        <div className="rounded-xl border border-renault-border bg-renault-panel p-4 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-white">
                Airbag / SRS Continental RC5 — Limpieza de Crash Data y Desbloqueo
              </h3>
              <p className="mt-0.5 text-xs text-slate-400">
                Lee contador de impactos y DTCs SRS, crea respaldo obligatorio, desbloquea memoria de choque (31 01 F020) y borra averías (14 FF FF FF).
              </p>
            </div>
            <div className="flex gap-2">
              <button
                onClick={handleReadAirbag}
                disabled={!connected || busy}
                className="rounded-lg border border-renault-border bg-renault-card px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-renault-gold/60 disabled:opacity-40"
              >
                Diagnosticar Airbag
              </button>
              <button
                onClick={handleClearCrash}
                disabled={!connected || busy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-500 px-3.5 py-1.5 text-xs font-bold text-white hover:bg-rose-400 disabled:opacity-40"
              >
                <ShieldAlert className="h-3.5 w-3.5" />
                Limpiar Crash Data SRS
              </button>
            </div>
          </div>

          {airbagStatus && (
            <div className="grid gap-3 sm:grid-cols-4">
              <div className="rounded-lg border border-renault-border bg-renault-card p-3">
                <div className="text-[11px] text-slate-400">Crash Data</div>
                <div
                  className={`mt-1 text-sm font-bold ${
                    airbagStatus.crashDetected ? 'text-rose-400' : 'text-emerald-400'
                  }`}
                >
                  {airbagStatus.crashDetected ? 'IMPACTO ACTIVO' : 'LIMPIO'}
                </div>
              </div>
              <div className="rounded-lg border border-renault-border bg-renault-card p-3">
                <div className="text-[11px] text-slate-400">Bloqueo ECU</div>
                <div className="mt-1 text-sm font-bold text-white">
                  {airbagStatus.isLocked ? 'BLOQUEADA' : 'DESBLOQUEADA'}
                </div>
              </div>
              <div className="rounded-lg border border-renault-border bg-renault-card p-3">
                <div className="text-[11px] text-slate-400">Eventos Registrados</div>
                <div className="mt-1 font-mono text-sm text-white">{airbagStatus.crashCounter}</div>
              </div>
              <div className="rounded-lg border border-renault-border bg-renault-card p-3">
                <div className="text-[11px] text-slate-400">DTCs Activos</div>
                <div className="mt-1 font-mono text-sm text-amber-300">
                  {airbagStatus.dtcs.length}
                </div>
              </div>
            </div>
          )}

          <StepChecklist steps={steps} />
        </div>
      )}

      {/* 3. UCH / Keys Wizard */}
      {hasActiveRoutine && tab === 'uch_keys' && (
        <div className="rounded-xl border border-renault-border bg-renault-panel p-4 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-white">
                UCH / HFM Inmovilizador — Extracción ISK / PIN y Asistente de Llaves
              </h3>
              <p className="mt-0.5 text-xs text-slate-400">
                Lee ISK (12 bytes), deriva PIN mediante módulo criptográfico desacoplado, guarda respaldo UCH y abre rutina de aprendizaje de transponder (31 01 F030).
              </p>
            </div>
            <div className="flex gap-2">
              <button
                onClick={handleReadUch}
                disabled={!connected || busy}
                className="rounded-lg border border-renault-border bg-renault-card px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-renault-gold/60 disabled:opacity-40"
              >
                Leer UCH e ISK
              </button>
              <button
                onClick={handleLearnKey}
                disabled={!connected || busy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-renault-gold px-3.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-yellow-300 disabled:opacity-40"
              >
                <KeyRound className="h-3.5 w-3.5" />
                Aprender Nueva Llave
              </button>
            </div>
          </div>

          {uchStatus && (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border border-renault-border bg-renault-card p-3">
                <div className="text-[11px] text-slate-400">Llaves Programadas</div>
                <div className="mt-1 font-mono text-lg font-bold text-renault-gold">
                  {uchStatus.learnedKeyCount}
                </div>
              </div>
              <div className="rounded-lg border border-renault-border bg-renault-card p-3">
                <div className="text-[11px] text-slate-400">Estado Inmovilizador</div>
                <div className="mt-1 text-xs font-semibold text-emerald-300">
                  {uchStatus.immoStatusLabel}
                </div>
              </div>
              <div className="rounded-lg border border-renault-border bg-renault-card p-3 sm:col-span-2">
                <div className="text-[11px] text-slate-400">ISK (12 Bytes — DID 0x0110)</div>
                <div className="mt-1 font-mono text-xs text-sky-300 break-all">
                  {uchStatus.iskHex}
                </div>
              </div>
              <div className="rounded-lg border border-renault-border bg-renault-card p-3 sm:col-span-2">
                <label className="block text-[11px] text-slate-400 mb-1">
                  PIN de Sesión (12 hex — auto-derivado o manual)
                </label>
                <input
                  type="text"
                  value={customPin}
                  onChange={(e) => setCustomPin(e.target.value.toUpperCase())}
                  className="w-full rounded border border-renault-border bg-renault-slate px-2.5 py-1.5 font-mono text-xs text-amber-300 focus:border-renault-gold focus:outline-none"
                />
              </div>
            </div>
          )}

          <StepChecklist steps={steps} />
        </div>
      )}

      {/* 4. Injectors IMA & Forced DPF Regen */}
      {hasActiveRoutine && tab === 'injectors_dpf' && (
        <div className="grid gap-4 lg:grid-cols-2">
          {/* Injectors IMA Card */}
          <div className="rounded-xl border border-renault-border bg-renault-panel p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-white">
                  Codificación de Inyectores Diésel (IMA / C2I)
                </h3>
                <p className="text-[11px] text-slate-400">
                  EDC17 (22 FDC4/FDC5·FD0E·FD0F·FD10), EDC16C36 (21 AD) y EDC16C3 (21 DA) con respaldo previo.
                </p>
              </div>
              <button
                onClick={handleReadInjectorsAndDpf}
                disabled={!connected || busy}
                className="rounded-lg border border-renault-border bg-renault-card px-2.5 py-1.5 text-xs text-slate-200 hover:border-renault-gold/60 disabled:opacity-40"
              >
                Leer ECM
              </button>
            </div>

            {injectorProtocolLabel && (
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1.5 font-mono text-[10px] text-emerald-300">
                Protocolo detectado: {injectorProtocolLabel}
              </div>
            )}

            {injectors.length > 0 ? (
              <div className="space-y-2">
                {injectors.map((inj, idx) => {
                  const check = validateImaCode(inj.code, injectorCodeLength);
                  return (
                    <div
                      key={inj.did}
                      className="flex items-center justify-between gap-3 rounded-lg border border-renault-border bg-renault-card px-3 py-2"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-white">
                          Cilindro {inj.cylinder}
                        </div>
                        <div className="font-mono text-[10px] text-slate-400 truncate">
                          {inj.did.startsWith('21') ? `KWP ${inj.did}` : `DID 0x${inj.did}`}
                          {inj.rawHex ? ` · ${inj.rawHex}` : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          maxLength={injectorCodeLength ?? 7}
                          value={inj.code}
                          onChange={(e) => {
                            const val = e.target.value.toUpperCase();
                            setInjectors((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, code: val } : item))
                            );
                          }}
                          className={`w-28 rounded border px-2 py-1 font-mono text-xs text-center uppercase bg-renault-slate focus:outline-none ${
                            check.valid
                              ? 'border-renault-border text-emerald-300 focus:border-renault-gold'
                              : 'border-rose-500 text-rose-300'
                          }`}
                        />
                      </div>
                    </div>
                  );
                })}
                <button
                  onClick={handleWriteInjectors}
                  disabled={!connected || busy}
                  className="w-full mt-2 rounded-lg bg-renault-gold py-2 text-xs font-bold text-slate-950 hover:bg-yellow-300 disabled:opacity-40"
                >
                  Guardar Códigos IMA (Respaldo Automático)
                </button>
              </div>
            ) : (
              <p className="text-xs text-slate-500 py-4">
                Presione &quot;Leer ECM&quot; para cargar los códigos IMA actuales y telemetría DPF.
              </p>
            )}
          </div>

          {/* Forced DPF Regeneration Card */}
          <div className="rounded-xl border border-renault-border bg-renault-panel p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-white">Regeneración Forzada de DPF</h3>
                <p className="text-[11px] text-slate-400">
                  Rutina oficial EDC17 31 0D 00 + sondeo 31 0D 01 con parada segura (32 0D 00).
                </p>
              </div>
              <Flame className="h-5 w-5 text-orange-400" />
            </div>

            {dpfTelemetry && (
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg border border-renault-border bg-renault-card p-2.5">
                  <div className="text-[10px] text-slate-400">Masa de Hollín</div>
                  <div className="font-mono text-base font-bold text-amber-300">
                    {dpfTelemetry.sootMassGrams} g
                  </div>
                </div>
                <div className="rounded-lg border border-renault-border bg-renault-card p-2.5">
                  <div className="text-[10px] text-slate-400">Presión Diferencial</div>
                  <div className="font-mono text-base font-bold text-sky-300">
                    {dpfTelemetry.differentialPressureHpa} hPa
                  </div>
                </div>
                <div className="rounded-lg border border-renault-border bg-renault-card p-2.5">
                  <div className="text-[10px] text-slate-400">Temp. Refrigerante</div>
                  <div className="font-mono text-base font-bold text-white">
                    {dpfTelemetry.coolantTempC} °C
                  </div>
                </div>
                <div className="rounded-lg border border-renault-border bg-renault-card p-2.5">
                  <div className="text-[10px] text-slate-400">Temp. Gases Pre-DPF</div>
                  <div className="font-mono text-base font-bold text-orange-300">
                    {dpfTelemetry.exhaustTempPreDpfC} °C
                  </div>
                </div>
              </div>
            )}

            {dpfTick && (
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-slate-300">
                    Estado: <strong className="uppercase text-amber-300">{dpfTick.state}</strong>
                  </span>
                  <span className="font-mono text-white">{dpfTick.progressPercent}%</span>
                </div>
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
                  <div
                    className="h-full bg-gradient-to-r from-amber-500 to-emerald-400 transition-all duration-300"
                    style={{ width: `${dpfTick.progressPercent}%` }}
                  />
                </div>
              </div>
            )}

            <div className="flex gap-2 pt-1">
              <button
                onClick={handleRunDpfRegen}
                disabled={!connected || busy}
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-lg bg-orange-500 py-2 text-xs font-bold text-slate-950 hover:bg-orange-400 disabled:opacity-40"
              >
                <Flame className="h-3.5 w-3.5" />
                Iniciar Regeneración DPF
              </button>
              {busy && (
                <button
                  onClick={() => injWizardRef.current?.requestAbortDpfRegen()}
                  className="rounded-lg border border-rose-500/50 bg-rose-500/20 px-3 py-2 text-xs font-bold text-rose-200 hover:bg-rose-500/30"
                >
                  Abortar
                </button>
              )}
            </div>
          </div>

          <div className="lg:col-span-2">
            <StepChecklist steps={steps} />
          </div>
        </div>
      )}

      {/* 4b. EDC17C42 Maintenance & Workshop Resets (Option Menu -> Modal) */}
      {hasActiveRoutine && tab === 'edc17_maintenance' && (
        <div className="space-y-4">
          {(['Pruebas Dinámicas', 'Resets Post-Reparación'] as const).map((cat) => {
            const items = EDC17C42_WORKSHOP_ROUTINES.filter((r) => r.category === cat);
            return (
              <div
                key={cat}
                className="rounded-xl border border-renault-border bg-renault-panel p-4 space-y-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                    {cat} — Bosch EDC17C42 ({items.length})
                  </h3>
                  <span className="text-[10px] text-slate-400 font-mono">
                    {cat === 'Pruebas Dinámicas' ? 'Servicio 0x31 / 0x32' : 'Servicio 0x2E + Respaldo'}
                  </span>
                </div>
                <div className="grid gap-2 md:grid-cols-2">
                  {items.map((r) => (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => {
                        setSelectedEdc17Routine(r);
                        setEdc17DynamicStatus(null);
                        resetRunFeedback();
                      }}
                      className="w-full text-left rounded-xl border border-renault-border bg-renault-card/55 px-3.5 py-3 hover:border-renault-gold/60 hover:bg-renault-card transition flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="text-xs font-bold text-white truncate">{r.name}</div>
                        <div className="text-[11px] text-slate-400 line-clamp-1">
                          {r.shortDescription}
                        </div>
                        <div className="pt-0.5 font-mono text-[10px] text-amber-300/90">
                          {r.kind === 'dynamic_31'
                            ? `31 ${r.routineLidHex} 00 · ${r.minBatteryVolts}V mín.`
                            : `${r.writes?.length ?? 0} DID(s) 0x2E · Respaldo automático`}
                        </div>
                      </div>
                      <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
                    </button>
                  ))}
                </div>
              </div>
            );
          })}

          {/* EDC17C42 Coding Card: Cruise Control RV/LV (2E 22 2F) & VIN Write (3B 81) */}
          <div className="rounded-xl border border-renault-border bg-renault-panel p-4 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                Codificación EDC17C42 — Crucero (RV/LV) y Escritura de VIN
              </h3>
              <span className="text-[10px] text-slate-400 font-mono">2E 22 2F · 3B 81 + CRC</span>
            </div>

            <div className="grid gap-3 lg:grid-cols-2">
              {/* RV/LV Cruise Control */}
              <div className="rounded-xl border border-renault-border bg-renault-card/55 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold text-white">Regulador / Limitador (RV/LV)</div>
                    <div className="text-[11px] text-slate-400">DID 0x222F · 00=Desactivado, 01=Activado</div>
                  </div>
                  {rvlvState && (
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                        rvlvState.enabled
                          ? 'border-emerald-500/40 bg-emerald-500/20 text-emerald-300'
                          : 'border-slate-500/40 bg-slate-700 text-slate-200'
                      }`}
                    >
                      {rvlvState.enabled ? 'ACTIVO (01)' : 'INACTIVO (00)'}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={!connected || busy}
                    onClick={async () => {
                      if (!uds || !connected) return;
                      setBusy(true);
                      setErrorMsg(null);
                      setEdc17CodingMsg(null);
                      try {
                        const w = new Edc17RoutinesWizard(uds, backupManager);
                        setRvlvState(await w.readCruiseControlState());
                      } catch (err) {
                        setErrorMsg(err instanceof Error ? err.message : String(err));
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="rounded-lg border border-renault-border bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:border-renault-gold/60 disabled:opacity-40"
                  >
                    Leer estado
                  </button>
                  <button
                    type="button"
                    disabled={!connected || busy}
                    onClick={async () => {
                      if (!uds || !connected) return;
                      setBusy(true);
                      setErrorMsg(null);
                      setEdc17CodingMsg(null);
                      try {
                        const w = new Edc17RoutinesWizard(uds, backupManager);
                        await w.setCruiseControlState(true);
                        setRvlvState({ enabled: true, rawHex: '01' });
                        setEdc17CodingMsg('Crucero / Limitador ACTIVADO (respaldo guardado).');
                        onBackupsChanged();
                      } catch (err) {
                        setErrorMsg(err instanceof Error ? err.message : String(err));
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/25 disabled:opacity-40"
                  >
                    Activar
                  </button>
                  <button
                    type="button"
                    disabled={!connected || busy}
                    onClick={async () => {
                      if (!uds || !connected) return;
                      setBusy(true);
                      setErrorMsg(null);
                      setEdc17CodingMsg(null);
                      try {
                        const w = new Edc17RoutinesWizard(uds, backupManager);
                        await w.setCruiseControlState(false);
                        setRvlvState({ enabled: false, rawHex: '00' });
                        setEdc17CodingMsg('Crucero / Limitador DESACTIVADO (respaldo guardado).');
                        onBackupsChanged();
                      } catch (err) {
                        setErrorMsg(err instanceof Error ? err.message : String(err));
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/25 disabled:opacity-40"
                  >
                    Desactivar
                  </button>
                </div>
              </div>

              {/* VIN Write 3B 81 */}
              <div className="rounded-xl border border-renault-border bg-renault-card/55 p-3.5 space-y-2">
                <div>
                  <div className="text-xs font-bold text-white">Escritura de VIN (KWP 3B 81)</div>
                  <div className="text-[11px] text-slate-400">
                    17 caracteres ISO 3779 + CRC-16/X-25 automático (mín. 12.2V, respaldo previo).
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    maxLength={17}
                    value={vinDraft}
                    onChange={(e) => setVinDraft(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
                    placeholder="93YMAF4CEJJ161087"
                    className="flex-1 min-w-[160px] rounded-lg border border-renault-border bg-renault-slate px-2.5 py-1.5 font-mono text-xs uppercase text-white focus:border-renault-gold focus:outline-none"
                  />
                  <input
                    type="text"
                    maxLength={4}
                    value={vinCrcOverride}
                    onChange={(e) => setVinCrcOverride(e.target.value.toUpperCase().replace(/[^0-9A-F]/g, ''))}
                    placeholder={vinDraft.length === 17 ? computeRenaultVinCrc16(vinDraft) : 'CRC'}
                    title="CRC-16 manual opcional (4 hex). Dejar vacío para CRC-16/X-25 automático."
                    className="w-16 rounded-lg border border-renault-border bg-renault-slate px-2 py-1.5 font-mono text-xs text-center uppercase text-amber-300 focus:border-renault-gold focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={!connected || busy || vinDraft.length !== 17}
                    onClick={async () => {
                      if (!uds || !connected) return;
                      setBusy(true);
                      resetRunFeedback();
                      setEdc17CodingMsg(null);
                      try {
                        const w = new Edc17RoutinesWizard(uds, backupManager);
                        const res = await w.writeVin3B81(vinDraft, vinCrcOverride || undefined, pushStep);
                        setEdc17CodingMsg(`VIN ${res.vin} escrito OK (CRC 0x${res.crcHex}).`);
                        onBackupsChanged();
                      } catch (err) {
                        setErrorMsg(err instanceof Error ? err.message : String(err));
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="rounded-lg bg-renault-gold px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-yellow-300 disabled:opacity-40"
                  >
                    Escribir VIN
                  </button>
                </div>
                {vinDraft.length === 17 && (
                  <div className="font-mono text-[10px] text-slate-400">
                    CRC-16/X-25 calculado:{' '}
                    <span className="text-amber-300">0x{computeRenaultVinCrc16(vinDraft)}</span>
                  </div>
                )}
              </div>
            </div>

            {edc17CodingMsg && (
              <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
                {edc17CodingMsg}
              </div>
            )}
            {errorMsg && !selectedEdc17Routine && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                {errorMsg}
              </div>
            )}
          </div>

          {/* Dedicated Modal for Selected EDC17 Routine */}
          {selectedEdc17Routine && (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
              <div className="flex max-h-[88vh] w-full max-w-xl flex-col rounded-2xl border border-renault-border bg-renault-panel shadow-2xl overflow-hidden">
                <div className="flex items-start justify-between gap-3 border-b border-renault-border bg-renault-card px-5 py-3.5">
                  <div className="min-w-0">
                    <h3 className="text-sm font-bold text-white">{selectedEdc17Routine.name}</h3>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      {selectedEdc17Routine.category} · Sesión 10 C0 · Bosch EDC17C42 (TX 7E0)
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      if (
                        selectedEdc17Routine.kind === 'dynamic_31' &&
                        edc17DynamicStatus?.state === 'running' &&
                        uds &&
                        connected
                      ) {
                        const w = new Edc17RoutinesWizard(uds, backupManager);
                        await w.stopDynamicRoutine(selectedEdc17Routine).catch(() => undefined);
                      }
                      setSelectedEdc17Routine(null);
                      setEdc17DynamicStatus(null);
                    }}
                    className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                <div className="flex-1 overflow-y-auto p-5 space-y-3">
                  <p className="text-xs text-slate-200">{selectedEdc17Routine.shortDescription}</p>

                  <div className="rounded-lg border border-slate-700/80 bg-slate-900/70 p-3 text-xs text-slate-200">
                    <strong className="text-sky-300">Condiciones:</strong>{' '}
                    {selectedEdc17Routine.precondition}
                  </div>

                  {selectedEdc17Routine.cautionNote && (
                    <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-200">
                      {selectedEdc17Routine.cautionNote}
                    </div>
                  )}

                  {selectedEdc17Routine.kind === 'dynamic_31' && (
                    <LiveMiniMonitor
                      uds={uds}
                      connected={connected}
                      active={true}
                      paused={busy}
                      preset={
                        selectedEdc17Routine.id.includes('rail')
                          ? 'fuel_regulator'
                          : selectedEdc17Routine.id.includes('fuel')
                          ? 'injectors'
                          : selectedEdc17Routine.id.includes('exhaust')
                          ? 'dpf_fuel'
                          : 'general'
                      }
                    />
                  )}

                  {selectedEdc17Routine.kind === 'reset_2e' && selectedEdc17Routine.writes && (
                    <div className="rounded-lg border border-renault-border bg-[#0A0F18] p-2.5 font-mono text-[10px] text-slate-300 space-y-0.5">
                      <div className="text-slate-400 font-sans font-semibold mb-1">
                        Comandos 0x2E a enviar (con respaldo previo):
                      </div>
                      {selectedEdc17Routine.writes.map((w) => (
                        <div key={w.did}>
                          <span className="text-amber-300">2E {w.did} {w.valueHex}</span>{' '}
                          <span className="text-slate-500">— {w.label}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  {errorMsg && (
                    <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                      {errorMsg}
                    </div>
                  )}

                  {selectedEdc17Routine.kind === 'dynamic_31' && edc17DynamicStatus && (
                    <div className="rounded-lg border border-renault-border bg-[#0A0F18] p-3 text-xs flex items-center justify-between gap-2">
                      <span className="font-semibold text-white">{edc17DynamicStatus.label}</span>
                      <span className="font-mono text-[10px] text-emerald-300">
                        RX: {edc17DynamicStatus.rawResponseHex}
                      </span>
                    </div>
                  )}

                  <StepChecklist steps={steps} />

                  <div className="flex flex-wrap justify-end gap-2 pt-2">
                    {selectedEdc17Routine.kind === 'dynamic_31' ? (
                      edc17DynamicStatus?.state !== 'running' ? (
                        <button
                          type="button"
                          disabled={!connected || busy}
                          onClick={async () => {
                            if (!uds || !connected) return;
                            setBusy(true);
                            setErrorMsg(null);
                            try {
                              const w = new Edc17RoutinesWizard(uds, backupManager);
                              setEdc17DynamicStatus(await w.startDynamicRoutine(selectedEdc17Routine));
                            } catch (err) {
                              setErrorMsg(err instanceof Error ? err.message : String(err));
                            } finally {
                              setBusy(false);
                            }
                          }}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-renault-gold px-4 py-2 text-xs font-bold text-slate-950 hover:bg-yellow-300 disabled:opacity-40"
                        >
                          <Play className="h-3.5 w-3.5 fill-current" />
                          Iniciar (31 {selectedEdc17Routine.routineLidHex} 00)
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={async () => {
                              if (!uds) return;
                              setBusy(true);
                              try {
                                const w = new Edc17RoutinesWizard(uds, backupManager);
                                setEdc17DynamicStatus(await w.pollDynamicRoutine(selectedEdc17Routine));
                              } catch (err) {
                                setErrorMsg(err instanceof Error ? err.message : String(err));
                              } finally {
                                setBusy(false);
                              }
                            }}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-renault-border bg-slate-800 px-3 py-2 text-xs text-slate-200 hover:border-renault-gold/60 disabled:opacity-40"
                          >
                            <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
                            Consultar Estado
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={async () => {
                              if (!uds) return;
                              setBusy(true);
                              try {
                                const w = new Edc17RoutinesWizard(uds, backupManager);
                                setEdc17DynamicStatus(await w.stopDynamicRoutine(selectedEdc17Routine));
                              } catch (err) {
                                setErrorMsg(err instanceof Error ? err.message : String(err));
                              } finally {
                                setBusy(false);
                              }
                            }}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/50 bg-rose-500/20 px-4 py-2 text-xs font-bold text-rose-200 hover:bg-rose-500/30 disabled:opacity-40"
                          >
                            <Square className="h-3.5 w-3.5 fill-current" />
                            Detener (32 {selectedEdc17Routine.routineLidHex} 00)
                          </button>
                        </>
                      )
                    ) : (
                      <button
                        type="button"
                        disabled={!connected || busy}
                        onClick={async () => {
                          if (!uds || !connected) return;
                          setBusy(true);
                          resetRunFeedback();
                          try {
                            const w = new Edc17RoutinesWizard(uds, backupManager);
                            await w.executeResetRoutine(selectedEdc17Routine, pushStep);
                            onBackupsChanged();
                          } catch (err) {
                            setErrorMsg(err instanceof Error ? err.message : String(err));
                          } finally {
                            setBusy(false);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-renault-gold px-4 py-2 text-xs font-bold text-slate-950 hover:bg-yellow-300 disabled:opacity-40"
                      >
                        <Wrench className="h-3.5 w-3.5" />
                        Ejecutar Reset (con Respaldo)
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 5. Cluster & UCH Visual ON/OFF Configurator */}
      {hasActiveRoutine && tab === 'cluster_uch' && (
        <div className="rounded-xl border border-renault-border bg-renault-panel p-4 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-white">
                Configuración Visual ON/OFF — Cuadro de Instrumentos (TdB) y UCH
              </h3>
              <p className="mt-0.5 text-xs text-slate-400">
                Activa o desactiva funciones de confort y tablero con respaldo obligatorio automático antes de escribir por UDS 0x2E y reinicio (11 01).
              </p>
            </div>
            <div className="flex gap-2">
              <button
                onClick={handleReadCoding}
                disabled={!connected || busy}
                className="rounded-lg border border-renault-border bg-renault-card px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-renault-gold/60 disabled:opacity-40"
              >
                Leer Configuración Actual
              </button>
              <button
                onClick={handleApplyCoding}
                disabled={!connected || busy || pendingCodingChanges.length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg bg-renault-gold px-3.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-yellow-300 disabled:opacity-40"
              >
                <Sliders className="h-3.5 w-3.5" />
                Aplicar ({pendingCodingChanges.length}) con Respaldo
              </button>
            </div>
          </div>

          {codingFeatures.length === 0 ? (
            <p className="text-xs text-slate-500 py-4">
              Presione &quot;Leer Configuración Actual&quot; para consultar los parámetros codificables de Cuadro (743) y UCH (745).
            </p>
          ) : (
            <div className="grid gap-2.5 sm:grid-cols-2">
              {codingFeatures.map((feat) => {
                const key = `${feat.ecuId}:${feat.did}`;
                const checked = Boolean(draftToggles[key]);
                const modified = checked !== feat.enabled;
                return (
                  <label
                    key={key}
                    className={`flex items-center justify-between gap-3 rounded-lg border p-3 cursor-pointer transition ${
                      modified
                        ? 'border-renault-gold bg-renault-gold/10'
                        : 'border-renault-border bg-renault-card/80 hover:border-slate-600'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
                          {feat.ecuLabel}
                        </span>
                        <span className="font-mono text-[10px] text-slate-500">0x{feat.did}</span>
                        {modified && (
                          <span className="text-[10px] font-bold text-renault-gold">MODIFICADO</span>
                        )}
                      </div>
                      <div className="mt-1 text-xs font-medium text-white">{feat.name}</div>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={checked}
                      onClick={() =>
                        setDraftToggles((prev) => ({ ...prev, [key]: !prev[key] }))
                      }
                      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition ${
                        checked ? 'bg-emerald-500' : 'bg-slate-700'
                      }`}
                    >
                      <span
                        className={`inline-block h-4 w-4 transform rounded-full bg-white transition ${
                          checked ? 'translate-x-6' : 'translate-x-1'
                        }`}
                      />
                    </button>
                  </label>
                );
              })}
            </div>
          )}

          <StepChecklist steps={steps} />
        </div>
      )}
    </div>
  );
};
