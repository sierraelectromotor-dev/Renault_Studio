import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Flame,
  KeyRound,
  Loader2,
  ShieldAlert,
  Sliders,
  Sparkles,
  Compass,
  Syringe,
  XCircle,
} from 'lucide-react';
import {
  AirbagWizard,
  ClusterUchWizard,
  EpsWizard,
  InjectorsDpfWizard,
  UchKeysWizard,
  validateImaCode,
  type AirbagStatusReport,
  type BackupManager,
  type CodingFeatureState,
  type DpfRegenTick,
  type DpfTelemetry,
  type EpsStatusReport,
  type InjectorCodeEntry,
  type UchImmoStatus,
  type UdsEngine,
  type WizardStepProgress,
} from '@renault-studio/core-uds';

type WizardTab = 'eps' | 'airbag' | 'uch_keys' | 'injectors_dpf' | 'cluster_uch';

interface WizardsPanelProps {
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
  uds,
  backupManager,
  connected,
  onBackupsChanged,
}) => {
  const [tab, setTab] = React.useState<WizardTab>('eps');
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
  const [dpfTelemetry, setDpfTelemetry] = React.useState<DpfTelemetry | null>(null);
  const [dpfTick, setDpfTick] = React.useState<DpfRegenTick | null>(null);
  const injWizardRef = React.useRef<InjectorsDpfWizard | null>(null);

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
    try {
      const w = new InjectorsDpfWizard(uds, backupManager);
      injWizardRef.current = w;
      const inj = await w.readInjectors();
      setInjectors(inj.injectors);
      setDpfTelemetry(await w.readDpfTelemetry());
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

  const tabs: Array<{ id: WizardTab; label: string; icon: React.ReactNode }> = [
    { id: 'eps', label: 'EPS / DAE', icon: <Compass className="h-3.5 w-3.5" /> },
    { id: 'airbag', label: 'Airbag SRS', icon: <ShieldAlert className="h-3.5 w-3.5" /> },
    { id: 'uch_keys', label: 'UCH / Llaves', icon: <KeyRound className="h-3.5 w-3.5" /> },
    { id: 'injectors_dpf', label: 'Inyectores & DPF', icon: <Syringe className="h-3.5 w-3.5" /> },
    { id: 'cluster_uch', label: 'Codificación ON/OFF', icon: <Sliders className="h-3.5 w-3.5" /> },
  ];

  return (
    <div className="space-y-4">
      {/* Sub-navigation for the 5 Wizards */}
      <div className="flex flex-wrap gap-1.5 rounded-xl border border-renault-border bg-renault-panel p-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => {
              setTab(t.id);
              resetRunFeedback();
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition ${
              tab === t.id
                ? 'bg-renault-gold text-slate-950 shadow-sm'
                : 'bg-renault-card text-slate-300 hover:bg-slate-800 hover:text-white'
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {!connected && (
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
      {tab === 'eps' && (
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
      {tab === 'airbag' && (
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
      {tab === 'uch_keys' && (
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
      {tab === 'injectors_dpf' && (
        <div className="grid gap-4 lg:grid-cols-2">
          {/* Injectors IMA Card */}
          <div className="rounded-xl border border-renault-border bg-renault-panel p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-white">
                  Codificación de Inyectores Diésel (IMA / C2I)
                </h3>
                <p className="text-[11px] text-slate-400">
                  Motores K9K 1.5 dCi / M9T 2.3 dCi / R9M · Escritura UDS 0x2E con respaldo previo.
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

            {injectors.length > 0 ? (
              <div className="space-y-2">
                {injectors.map((inj, idx) => {
                  const check = validateImaCode(inj.code);
                  return (
                    <div
                      key={inj.did}
                      className="flex items-center justify-between gap-3 rounded-lg border border-renault-border bg-renault-card px-3 py-2"
                    >
                      <div>
                        <div className="text-xs font-semibold text-white">
                          Cilindro {inj.cylinder}
                        </div>
                        <div className="font-mono text-[10px] text-slate-400">DID 0x{inj.did}</div>
                      </div>
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          maxLength={7}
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
                  Guardar Códigos IMA (Respaldo Automático + 0x2E)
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
                  Rutina UDS 31 01 F040 + sondeo 31 03 F040 en vivo con parada segura (31 02).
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

      {/* 5. Cluster & UCH Visual ON/OFF Configurator */}
      {tab === 'cluster_uch' && (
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
