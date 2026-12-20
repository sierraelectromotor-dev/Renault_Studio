import React from 'react';
import {
  Activity,
  AlertTriangle,
  Camera,
  CheckCircle2,
  Download,
  Gauge,
  Info,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Thermometer,
} from 'lucide-react';
import {
  decodeJr710eFrame2101,
  evaluateJr710eTelemetry,
  JR710E_COMPONENT_CHART,
  JR710E_COMPONENTS,
  JR710E_RATIO_SETS,
  JR710E_SOLENOID_CHART,
  JR710E_SOLENOIDS,
  UdsSession,
  type Jr710eEvaluationReport,
  type Jr710eLiveTelemetry,
  type Jr710eRangeId,
  type Jr710eRatioSetId,
  type Jr710eSolenoidEvalStatus,
  type UdsEngine,
} from '@renault-studio/core-uds';

interface Jr710eRoadTestPanelProps {
  uds: UdsEngine | null;
  connected: boolean;
  busBusy?: boolean;
  onSelectTargetChannel: () => Promise<void>;
  onPauseLiveIfNeeded: () => Promise<void>;
  onSessionLabelChange: (label: string) => void;
}

interface GearVisitSummary {
  rangeId: Jr710eRangeId;
  samples: number;
  maxSpeedMtrKmh: number;
  hadOutOfSpec: boolean;
  lastTelemetry: Jr710eLiveTelemetry;
  lastEval: Jr710eEvaluationReport;
}

interface RoadTestSnapshot {
  id: string;
  label: string;
  telemetry: Jr710eLiveTelemetry;
  evaluation: Jr710eEvaluationReport;
}

const POLL_INTERVAL_OPTIONS = [
  { ms: 250, label: '250 ms (4 Hz)' },
  { ms: 400, label: '400 ms (2.5 Hz)' },
  { ms: 750, label: '750 ms (1.3 Hz)' },
];

const ALL_TRACKED_RANGES: Jr710eRangeId[] = [
  'Park',
  'Reverse',
  'Neutral',
  'D-1st',
  'D-2nd',
  'D-3rd',
  'D-4th',
  'D-5th',
  'D-6th',
  'D-7th',
  'M-1st',
];

function csvEscape(val: string | number | boolean | null | undefined): string {
  const s = val === null || val === undefined ? '' : String(val);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const Jr710eRoadTestPanel: React.FC<Jr710eRoadTestPanelProps> = ({
  uds,
  connected,
  busBusy = false,
  onSelectTargetChannel,
  onPauseLiveIfNeeded,
  onSessionLabelChange,
}) => {
  const [streaming, setStreaming] = React.useState(false);
  const [singleBusy, setSingleBusy] = React.useState(false);
  const [pollMs, setPollMs] = React.useState<number>(400);
  const [ratioSetId, setRatioSetId] = React.useState<Jr710eRatioSetId>('alaskan_d23');
  const [showCommanded, setShowCommanded] = React.useState<boolean>(false);
  const [telemetry, setTelemetry] = React.useState<Jr710eLiveTelemetry | null>(null);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [sampleCount, setSampleCount] = React.useState<number>(0);
  const [lastLatencyMs, setLastLatencyMs] = React.useState<number | null>(null);
  const [recording, setRecording] = React.useState<boolean>(false);
  const [recordedCount, setRecordedCount] = React.useState<number>(0);
  const [visitedGears, setVisitedGears] = React.useState<Partial<Record<Jr710eRangeId, GearVisitSummary>>>({});
  const [inspectedGear, setInspectedGear] = React.useState<Jr710eRangeId | null>(null);
  const [snapshots, setSnapshots] = React.useState<RoadTestSnapshot[]>([]);

  const recordingRef = React.useRef(false);
  recordingRef.current = recording;
  const recordedRowsRef = React.useRef<Array<{ t: Jr710eLiveTelemetry; e: Jr710eEvaluationReport }>>([]);
  const ratioSetIdRef = React.useRef<Jr710eRatioSetId>(ratioSetId);
  ratioSetIdRef.current = ratioSetId;
  const sessionReadyRef = React.useRef(false);
  const streamingRef = React.useRef(false);
  streamingRef.current = streaming;

  const evaluation = React.useMemo(
    () => (telemetry ? evaluateJr710eTelemetry(telemetry, ratioSetId) : null),
    [telemetry, ratioSetId]
  );

  // Stop polling cleanly on disconnect or unmount
  React.useEffect(() => {
    if (!connected) {
      setStreaming(false);
      sessionReadyRef.current = false;
    }
  }, [connected]);

  React.useEffect(() => {
    return () => {
      streamingRef.current = false;
    };
  }, []);

  const ensureTcmSession = React.useCallback(async () => {
    if (!uds) throw new Error('Motor UDS no inicializado.');
    await onSelectTargetChannel();
    if (!sessionReadyRef.current || uds.getActiveSession() !== UdsSession.RenaultSupplier) {
      try {
        await uds.diagnosticSessionControl(UdsSession.RenaultSupplier); // 10 C0 required by N_H60B_TCM for 21 01
        onSessionLabelChange('Renault (C0)');
      } catch {
        // Fallback: some calibrations accept 21 01 directly or in 10 03
        try {
          await uds.diagnosticSessionControl(UdsSession.ExtendedDiagnostic);
          onSessionLabelChange('Extendida (03)');
        } catch {
          // Proceed and let 21 01 test whether default session works
        }
      }
      sessionReadyRef.current = true;
    }
  }, [onSelectTargetChannel, onSessionLabelChange, uds]);

  const readOneFrame = React.useCallback(async (): Promise<Jr710eLiveTelemetry | null> => {
    if (!uds) return null;
    const t0 = performance.now();
    let rawHex = '';
    try {
      rawHex = await uds.sendService('2101', 1500, 0);
    } catch (err) {
      // Session might have timed out -> re-open 10 C0 once and retry
      sessionReadyRef.current = false;
      await ensureTcmSession();
      rawHex = await uds.sendService('2101', 1500, 0);
      if (!rawHex) throw err;
    }
    const latency = Math.round(performance.now() - t0);
    const decoded = decodeJr710eFrame2101(rawHex, Date.now());
    if (!decoded) {
      throw new Error(
        `Respuesta inesperada a 21 01 (${rawHex.slice(0, 28)}...). Verifique que la ECU seleccionada sea el TCM JR710E (7E1/7E9).`
      );
    }

    const evalReport = evaluateJr710eTelemetry(decoded, ratioSetIdRef.current);
    setTelemetry(decoded);
    setLastLatencyMs(latency);
    setSampleCount((n) => n + 1);
    setErrorMsg(null);

    // Update road-test visited gears tracker
    setVisitedGears((prev) => {
      const existing = prev[decoded.activeRangeId];
      return {
        ...prev,
        [decoded.activeRangeId]: {
          rangeId: decoded.activeRangeId,
          samples: (existing?.samples ?? 0) + 1,
          maxSpeedMtrKmh: Math.max(existing?.maxSpeedMtrKmh ?? 0, decoded.vehicleSpeedMtrKmh),
          hadOutOfSpec: Boolean(existing?.hadOutOfSpec) || evalReport.outOfSpecCount > 0,
          lastTelemetry: decoded,
          lastEval: evalReport,
        },
      };
    });

    // Append to CSV recorder if active (capped at 10,000 samples)
    if (recordingRef.current && recordedRowsRef.current.length < 10000) {
      recordedRowsRef.current.push({ t: decoded, e: evalReport });
      setRecordedCount(recordedRowsRef.current.length);
    }

    return decoded;
  }, [ensureTcmSession, uds]);

  // Continuous live polling loop
  React.useEffect(() => {
    if (!streaming || !connected || !uds || busBusy) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let consecutiveErrors = 0;
    let lastKeepAliveAt = Date.now();

    const loop = async () => {
      if (cancelled) return;
      try {
        // Send lightweight KWP TesterPresent (3E 01) every ~3.5s to prevent 10 C0 session timeout
        if (Date.now() - lastKeepAliveAt > 3500) {
          await uds.sendService('3E01', 600, 0).catch(() => undefined);
          lastKeepAliveAt = Date.now();
        }
        await readOneFrame();
        consecutiveErrors = 0;
      } catch (err) {
        consecutiveErrors++;
        const msg = err instanceof Error ? err.message : String(err);
        setErrorMsg(msg);
        if (consecutiveErrors >= 4) {
          setStreaming(false);
          return;
        }
      }
      if (!cancelled) {
        timer = setTimeout(loop, pollMs);
      }
    };

    (async () => {
      try {
        await onPauseLiveIfNeeded();
        await ensureTcmSession();
        if (!cancelled) {
          await loop();
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMsg(err instanceof Error ? err.message : String(err));
          setStreaming(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [busBusy, connected, ensureTcmSession, onPauseLiveIfNeeded, pollMs, readOneFrame, streaming, uds]);

  const handleSingleRead = async () => {
    if (!connected || !uds || busBusy || singleBusy) return;
    setSingleBusy(true);
    setErrorMsg(null);
    try {
      await onPauseLiveIfNeeded();
      await ensureTcmSession();
      await readOneFrame();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setSingleBusy(false);
    }
  };

  const handleTakeSnapshot = () => {
    if (!telemetry || !evaluation) return;
    const nowLabel = new Date(telemetry.timestampMs).toLocaleTimeString('es-CO', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    setSnapshots((prev) => [
      {
        id: `${telemetry.timestampMs}-${prev.length}`,
        label: `${nowLabel} · ${telemetry.activeRangeId} · ${telemetry.vehicleSpeedMtrKmh} km/h`,
        telemetry,
        evaluation,
      },
      ...prev.slice(0, 19),
    ]);
  };

  const handleToggleRecording = () => {
    if (!recording) {
      recordedRowsRef.current = [];
      setRecordedCount(0);
      setRecording(true);
      if (!streaming && connected) {
        setStreaming(true);
      }
    } else {
      setRecording(false);
    }
  };

  const handleExportCsv = () => {
    const rows = recordedRowsRef.current;
    if (rows.length === 0) return;
    const headers = [
      'Hora',
      'Rango_ATSG',
      'Selector',
      'Marcha',
      'Sig_Marcha',
      'Velocidad_MTR_kmh',
      'Velocidad_AT_OSS_kmh',
      'Delta_Vel_kmh',
      'RPM_Motor',
      'ISS1_Entrada_rpm',
      'ISS2_Portasat_rpm',
      'OSS_Salida_rpm',
      'Slip_TCC_rpm',
      'Relacion_Leida',
      'Relacion_Esperada',
      'Error_Relacion_pct',
      'ATF_Temp1_C',
      'ATF_Temp2_C',
      'Voltaje_TCM_V',
      'Pedal_pct',
      'Freno',
      'FailSafe',
      'DTC_Activo',
      ...JR710E_SOLENOIDS.flatMap((s) => [`${s.shortLabel}_Vivo`, `${s.shortLabel}_Estado`]),
    ];

    const lines = [
      headers.join(','),
      ...rows.map(({ t, e }) =>
        [
          new Date(t.timestampMs).toISOString(),
          t.activeRangeId,
          t.selectorLever,
          t.gearNumber,
          t.nextGearNumber,
          t.vehicleSpeedMtrKmh,
          t.vehicleSpeedAtKmh,
          e.speedDeltaKmh,
          t.engineRpm,
          t.inputSpeed1Rpm,
          t.inputSpeed2Rpm,
          t.outputShaftRpm,
          t.tcSlipRpm,
          t.gearRatio.toFixed(3),
          e.expectedRatio !== null ? e.expectedRatio.toFixed(3) : '',
          e.ratioErrorPct !== null ? e.ratioErrorPct.toFixed(1) : '',
          t.atfTemp1C,
          t.atfTemp2C,
          t.batteryVolt.toFixed(2),
          t.accelPedalPct,
          t.brakePressed ? 'ON' : 'OFF',
          t.failSafeActive ? 'ACTIVO' : 'NO',
          t.activeDtcCode ?? '',
          ...JR710E_SOLENOIDS.flatMap((s) => [
            e.solenoids[s.key].liveDisplay,
            e.solenoids[s.key].status.toUpperCase(),
          ]),
        ]
          .map(csvEscape)
          .join(',')
      ),
    ];

    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `JR710E_Prueba_Ruta_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleResetTrip = () => {
    setVisitedGears({});
    setInspectedGear(null);
    setSnapshots([]);
    recordedRowsRef.current = [];
    setRecordedCount(0);
    setSampleCount(0);
  };

  const statusPill = (status: Jr710eSolenoidEvalStatus) => {
    if (status === 'ok') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/45 bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">
          <CheckCircle2 className="h-3 w-3" />
          OK
        </span>
      );
    }
    if (status === 'modulating') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-sky-500/45 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-bold text-sky-300">
          MOD
        </span>
      );
    }
    if (status === 'out_of_spec') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full border border-rose-500/55 bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-bold text-rose-200">
          <AlertTriangle className="h-3 w-3" />
          FUERA
        </span>
      );
    }
    return <span className="text-[10px] text-slate-500">--</span>;
  };

  const activeRatioSet = JR710E_RATIO_SETS[ratioSetId];
  const activeRangeId = telemetry?.activeRangeId ?? null;
  const activeSolenoidRows = React.useMemo(
    () => JR710E_SOLENOID_CHART.filter((r) => r.inAtsgPage6Table || r.rangeId === activeRangeId),
    [activeRangeId]
  );

  // Map internal TCM mechanical part fault flags onto ATSG Figure 4/6 component columns
  const componentFaultMap = React.useMemo(() => {
    const f = telemetry?.mechanicalFlags;
    if (!f) return {} as Record<string, boolean>;
    return {
      front_brake_b1: f.frontBrakeFail || f.icFrbFail || f.hcIcFrbFail,
      input_clutch_c1: f.icFrbFail || f.hcIcFrbFail,
      direct_c2_front: f.directClutchFail || f.b2346DcFail,
      direct_c2_rear: f.directClutchFail || f.b2346DcFail,
      hlr_clutch_c3: f.hlrClutchFail || f.hcIcFrbFail,
      low_brake_b2_inner: f.lowBrakeFail,
      low_brake_b2_outer: f.lowBrakeFail,
      brake_2346_b3: f.b2346Fail || f.b2346DcFail,
    };
  }, [telemetry]);

  const speedMismatch =
    telemetry !== null &&
    ((telemetry.vehicleSpeedMtrKmh >= 10 && telemetry.vehicleSpeedAtKmh <= 2) ||
      (telemetry.vehicleSpeedMtrKmh >= 15 &&
        Math.abs(telemetry.vehicleSpeedMtrKmh - telemetry.vehicleSpeedAtKmh) >= 8));

  const inspectedSummary = inspectedGear ? visitedGears[inspectedGear] ?? null : null;

  return (
    <div className="space-y-4">
      {/* Control Header & Road-Test Safety Strip */}
      <div className="rounded-xl border border-renault-border bg-renault-panel p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-renault-gold/20 border border-renault-gold/40 text-renault-gold">
              <Gauge className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-extrabold text-white">
                  Modo de Pruebas en Ruta — JATCO JR710E (RE7R01A)
                </h3>
                <span className="rounded-full border border-renault-gold/40 bg-renault-gold/15 px-2 py-0.5 font-mono text-[10px] font-bold text-renault-gold">
                  ATSG Pág. 5–6 · Trama 21 01
                </span>
                {streaming && (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/45 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                    <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
                    EN VIVO {lastLatencyMs !== null ? `· ${lastLatencyMs} ms` : ''}
                  </span>
                )}
              </div>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Compara en tiempo real las corrientes <strong>SOL MON</strong>, velocidad actual, relación de marcha y embragues aplicados contra las tablas oficiales ATSG.
              </p>
            </div>
          </div>

          {/* Primary Road-Test Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={pollMs}
              onChange={(e) => setPollMs(Number(e.target.value))}
              title="Frecuencia de actualización en ruta"
              className="rounded-lg border border-renault-border bg-renault-card px-2.5 py-1.5 text-xs font-medium text-slate-200 focus:border-renault-gold focus:outline-none"
            >
              {POLL_INTERVAL_OPTIONS.map((opt) => (
                <option key={opt.ms} value={opt.ms}>
                  {opt.label}
                </option>
              ))}
            </select>

            {!streaming ? (
              <button
                type="button"
                onClick={() => {
                  setErrorMsg(null);
                  setStreaming(true);
                }}
                disabled={!connected || busBusy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-renault-gold px-3.5 py-1.5 text-xs font-extrabold text-slate-950 hover:bg-yellow-300 shadow-sm transition disabled:opacity-40"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                Iniciar Prueba en Ruta
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setStreaming(false)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/60 bg-rose-500/20 px-3.5 py-1.5 text-xs font-bold text-rose-200 hover:bg-rose-500/30 transition"
              >
                <Pause className="h-3.5 w-3.5" />
                Pausar
              </button>
            )}

            <button
              type="button"
              onClick={handleSingleRead}
              disabled={!connected || busBusy || singleBusy || streaming}
              title="Leer una sola trama 21 01 en el estado actual"
              className="inline-flex items-center gap-1.5 rounded-lg border border-renault-border bg-renault-card px-2.5 py-1.5 text-xs font-semibold text-slate-200 hover:border-renault-gold/60 transition disabled:opacity-40"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${singleBusy ? 'animate-spin' : ''}`} />
              1 Lectura
            </button>

            <button
              type="button"
              onClick={handleTakeSnapshot}
              disabled={!telemetry}
              title="Guardar foto instantánea de la marcha actual"
              className="inline-flex items-center gap-1.5 rounded-lg border border-renault-border bg-renault-card px-2.5 py-1.5 text-xs font-semibold text-slate-200 hover:border-renault-gold/60 transition disabled:opacity-40"
            >
              <Camera className="h-3.5 w-3.5 text-sky-400" />
              Capturar
            </button>

            <button
              type="button"
              onClick={handleToggleRecording}
              disabled={!connected}
              title="Grabar telemetría continua de la prueba en ruta para exportar a CSV"
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-bold transition disabled:opacity-40 ${
                recording
                  ? 'border-rose-500/60 bg-rose-500/20 text-rose-200'
                  : 'border-renault-border bg-renault-card text-slate-200 hover:border-renault-gold/60'
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  recording ? 'bg-rose-500 animate-pulse' : 'bg-rose-400/70'
                }`}
              />
              {recording ? `Grabando (${recordedCount})` : 'Grabar CSV'}
            </button>

            {recordedCount > 0 && (
              <button
                type="button"
                onClick={handleExportCsv}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/50 bg-emerald-500/15 px-2.5 py-1.5 text-xs font-bold text-emerald-300 hover:bg-emerald-500/25 transition"
              >
                <Download className="h-3.5 w-3.5" />
                Exportar ({recordedCount})
              </button>
            )}
          </div>
        </div>

        {/* Road-test safety & secondary options */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[11px] text-amber-200">
          <div className="flex items-start gap-2 min-w-0 flex-1">
            <ShieldAlert className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
            <span>
              <strong>Seguridad en ruta:</strong> realice la lectura con un <strong>copiloto</strong> mientras el vehículo esté en movimiento. Este modo usa únicamente lectura pasiva (<code className="font-mono">21 01</code>) y nunca fuerza solenoides.
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none text-slate-200">
              <input
                type="checkbox"
                checked={showCommanded}
                onChange={(e) => setShowCommanded(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-renault-gold"
              />
              Ver consigna TCM y kPa
            </label>
            <div className="flex items-center gap-1.5">
              <span className="text-slate-400">Relaciones Fig. 5:</span>
              <select
                value={ratioSetId}
                onChange={(e) => setRatioSetId(e.target.value as Jr710eRatioSetId)}
                className="rounded-md border border-renault-border bg-renault-card px-2 py-0.5 text-[11px] font-semibold text-slate-200 focus:border-renault-gold focus:outline-none"
              >
                {Object.values(JR710E_RATIO_SETS).map((rs) => (
                  <option key={rs.id} value={rs.id}>
                    {rs.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {errorMsg && (
          <div className="rounded-lg border border-rose-500/45 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}
      </div>

      {/* Live Road-Test Telemetry HUD (Glanceable Speed, Gear, Ratio, Shafts, Temps) */}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {/* Card 1: Vehicle Speed (MTR vs A/T OSS — P0720 detector!) */}
        <div
          className={`rounded-xl border p-3.5 space-y-2 ${
            speedMismatch
              ? 'border-rose-500/60 bg-rose-500/10'
              : 'border-renault-border bg-renault-panel'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Velocidad Actual
            </span>
            {speedMismatch ? (
              <span className="rounded-full border border-rose-500/50 bg-rose-500/20 px-2 py-0.5 text-[10px] font-extrabold text-rose-200 animate-pulse">
                ⚠ DESVÍO OSS / P0720
              </span>
            ) : (
              <span className="text-[10px] font-mono text-slate-400">MTR vs OSS</span>
            )}
          </div>
          <div className="flex items-baseline justify-between gap-3">
            <div>
              <div className="font-mono text-3xl font-black text-white leading-none">
                {telemetry ? telemetry.vehicleSpeedMtrKmh : '--'}
                <span className="ml-1 text-xs font-semibold text-slate-400">km/h</span>
              </div>
              <div className="text-[10px] text-slate-400 mt-1">Tablero / ABS (MTR)</div>
            </div>
            <div className="text-right">
              <div
                className={`font-mono text-xl font-extrabold leading-none ${
                  speedMismatch ? 'text-rose-300' : 'text-emerald-300'
                }`}
              >
                {telemetry ? telemetry.vehicleSpeedAtKmh : '--'}
                <span className="ml-0.5 text-[10px] font-normal text-slate-400">km/h</span>
              </div>
              <div className="text-[10px] text-slate-400 mt-1">Sensor A/T (OSS)</div>
            </div>
          </div>
          <div className="flex items-center justify-between border-t border-renault-border/50 pt-1.5 text-[10px] font-mono text-slate-400">
            <span>Est. VSP: {telemetry ? `${telemetry.estimatedSpeedKmh} km/h` : '--'}</span>
            <span>Δ: {evaluation ? `${evaluation.speedDeltaKmh} km/h` : '--'}</span>
          </div>
        </div>

        {/* Card 2: Current Range & Gear */}
        <div className="rounded-xl border border-renault-border bg-renault-panel p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Rango / Marcha Actual
            </span>
            {telemetry?.failSafeActive ? (
              <span className="rounded-full border border-rose-500/50 bg-rose-500/20 px-2 py-0.5 text-[10px] font-extrabold text-rose-200 animate-pulse">
                FAIL-SAFE
              </span>
            ) : telemetry ? (
              <span className="rounded bg-renault-card border border-renault-border px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                {telemetry.shiftMode}
              </span>
            ) : null}
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex items-center gap-2 min-w-0">
              <span className="rounded-lg bg-renault-gold px-2.5 py-1 font-mono text-xl font-black text-slate-950 shadow-sm whitespace-nowrap shrink-0">
                {telemetry ? telemetry.activeRangeId : '--'}
              </span>
              <div className="text-[11px] leading-tight">
                <div className="font-semibold text-white">
                  Palanca: <span className="font-mono text-renault-gold">{telemetry?.selectorLever ?? '--'}</span>
                </div>
                <div className="text-slate-400">
                  Sig.: <span className="font-mono">{telemetry ? `${telemetry.nextGearNumber}ª` : '--'}</span>
                  {telemetry?.manualMode ? ' · Modo M' : ''}
                </div>
              </div>
            </div>
            <div className="text-right font-mono text-[11px]">
              <div className={telemetry?.brakePressed ? 'text-amber-300 font-bold' : 'text-slate-400'}>
                Freno: {telemetry ? (telemetry.brakePressed ? 'ON' : 'OFF') : '--'}
              </div>
              <div className="text-slate-400">
                Pedal: {telemetry ? `${telemetry.accelPedalPct}%` : '--'}
              </div>
            </div>
          </div>
          <div className="flex items-center justify-between gap-1 border-t border-renault-border/50 pt-1.5 text-[10px] font-mono text-slate-400">
            <span className="whitespace-nowrap">
              Relación:{' '}
              <strong
                className={
                  evaluation?.ratioInSpec === false
                    ? 'text-rose-300'
                    : evaluation?.ratioInSpec === true
                    ? 'text-emerald-300'
                    : 'text-white'
                }
              >
                {telemetry ? telemetry.gearRatio.toFixed(3) : '--'}
              </strong>
              {evaluation?.expectedRatio !== null && evaluation?.expectedRatio !== undefined
                ? ` / ${evaluation.expectedRatio.toFixed(3)}`
                : ''}
            </span>
            {evaluation?.ratioErrorPct !== null && evaluation?.ratioErrorPct !== undefined && (
              <span className={evaluation.ratioInSpec ? 'text-emerald-300' : 'text-rose-300 font-bold'}>
                {evaluation.ratioErrorPct > 0 ? '+' : ''}
                {evaluation.ratioErrorPct.toFixed(1)}%
              </span>
            )}
          </div>
        </div>

        {/* Card 3: Shaft RPMs & Torque Converter Slip */}
        <div className="rounded-xl border border-renault-border bg-renault-panel p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Ejes y Convertidor (RPM)
            </span>
            <Activity className={`h-3.5 w-3.5 ${streaming ? 'text-emerald-400' : 'text-slate-500'}`} />
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
            <div className="flex items-baseline justify-between">
              <span className="text-slate-400 text-[11px]">Motor:</span>
              <span className="font-mono font-bold text-white">{telemetry?.engineRpm ?? '--'}</span>
            </div>
            <div className="flex items-baseline justify-between">
              <span className="text-slate-400 text-[11px]">OSS Sal.:</span>
              <span className="font-mono font-bold text-white">{telemetry?.outputShaftRpm ?? '--'}</span>
            </div>
            <div className="flex items-baseline justify-between">
              <span className="text-slate-400 text-[11px]">ISS 1 Turb.:</span>
              <span className="font-mono font-bold text-white">{telemetry?.inputSpeed1Rpm ?? '--'}</span>
            </div>
            <div className="flex items-baseline justify-between">
              <span className="text-slate-400 text-[11px]">ISS 2 Port.:</span>
              <span className="font-mono font-bold text-white">{telemetry?.inputSpeed2Rpm ?? '--'}</span>
            </div>
          </div>
          <div className="flex items-center justify-between border-t border-renault-border/50 pt-1.5 text-[10px] font-mono">
            <span className="text-slate-400">Slip TCC:</span>
            <span
              className={`font-bold ${
                telemetry && Math.abs(telemetry.tcSlipRpm) <= 45 && telemetry.solMonAmps.tcc >= 0.55
                  ? 'text-emerald-300'
                  : 'text-sky-300'
              }`}
            >
              {telemetry ? `${telemetry.tcSlipRpm} rpm` : '--'}
            </span>
          </div>
        </div>

        {/* Card 4: ATF Temperature, Voltage & Solenoid Summary */}
        <div className="rounded-xl border border-renault-border bg-renault-panel p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              ATF, Voltaje y Balance
            </span>
            <Thermometer className="h-3.5 w-3.5 text-amber-400" />
          </div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
            <div className="flex items-baseline justify-between">
              <span className="text-slate-400 text-[11px]">ATF 1:</span>
              <span
                className={`font-mono font-bold ${
                  telemetry && telemetry.atfTemp1C >= 115 ? 'text-rose-300' : 'text-white'
                }`}
              >
                {telemetry ? `${telemetry.atfTemp1C}°C` : '--'}
              </span>
            </div>
            <div className="flex items-baseline justify-between">
              <span className="text-slate-400 text-[11px]">ATF 2:</span>
              <span
                className={`font-mono font-bold ${
                  telemetry && telemetry.atfTemp2C >= 115 ? 'text-rose-300' : 'text-white'
                }`}
              >
                {telemetry ? `${telemetry.atfTemp2C}°C` : '--'}
              </span>
            </div>
            <div className="flex items-baseline justify-between">
              <span className="text-slate-400 text-[11px]">TCM V:</span>
              <span className="font-mono font-bold text-white">
                {telemetry ? `${telemetry.batteryVolt.toFixed(1)}V` : '--'}
              </span>
            </div>
            <div className="flex items-baseline justify-between">
              <span className="text-slate-400 text-[11px]">DTC vivo:</span>
              <span
                className={`font-mono font-bold ${
                  telemetry?.activeDtcCode ? 'text-rose-300' : 'text-emerald-300'
                }`}
              >
                {telemetry ? telemetry.activeDtcCode ?? 'Ninguno' : '--'}
              </span>
            </div>
          </div>
          <div className="flex items-center justify-between border-t border-renault-border/50 pt-1.5 text-[10px] font-mono">
            {evaluation ? (
              <>
                <span className="text-emerald-300 font-bold">
                  {evaluation.okCount + evaluation.modulatingCount}/9 OK
                </span>
                <span
                  className={
                    evaluation.outOfSpecCount > 0 ? 'text-rose-300 font-bold' : 'text-slate-400'
                  }
                >
                  {evaluation.outOfSpecCount > 0
                    ? `${evaluation.outOfSpecCount} fuera de rango`
                    : `${sampleCount} tramas`}
                </span>
              </>
            ) : (
              <span className="text-slate-500">Pulse &quot;Iniciar Prueba en Ruta&quot;</span>
            )}
          </div>
        </div>
      </div>

      {/* Real-Time Diagnostic Alerts */}
      {evaluation && evaluation.alerts.length > 0 && (
        <div className="space-y-2">
          {evaluation.alerts.map((al) => (
            <div
              key={al.id}
              className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs ${
                al.severity === 'danger'
                  ? 'border-rose-500/50 bg-rose-500/10 text-rose-200'
                  : al.severity === 'warning'
                  ? 'border-amber-500/45 bg-amber-500/10 text-amber-200'
                  : 'border-sky-500/40 bg-sky-500/10 text-sky-200'
              }`}
            >
              {al.severity === 'info' ? (
                <Info className="h-4 w-4 text-sky-400 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle
                  className={`h-4 w-4 shrink-0 mt-0.5 ${
                    al.severity === 'danger' ? 'text-rose-400' : 'text-amber-400'
                  }`}
                />
              )}
              <div className="min-w-0">
                <div className="font-bold">{al.title}</div>
                <div className="text-[11px] opacity-90 mt-0.5">{al.detail}</div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Road-Test Visited Gears Checklist */}
      <div className="rounded-xl border border-renault-border bg-renault-panel px-3.5 py-2.5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-[11px] font-bold uppercase tracking-wider text-slate-400">
            <span>Cobertura de Marchas en Ruta</span>
            <span className="rounded bg-renault-card border border-renault-border px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
              {Object.keys(visitedGears).length}/{ALL_TRACKED_RANGES.length} recorridas
            </span>
          </div>
          {(Object.keys(visitedGears).length > 0 || snapshots.length > 0) && (
            <button
              type="button"
              onClick={handleResetTrip}
              className="inline-flex items-center gap-1 rounded-md border border-renault-border bg-renault-card px-2 py-0.5 text-[10px] font-semibold text-slate-300 hover:border-renault-gold/60"
            >
              <RotateCcw className="h-3 w-3" />
              Reiniciar recorrido
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {ALL_TRACKED_RANGES.map((rId) => {
            const visit = visitedGears[rId];
            const isActive = activeRangeId === rId;
            const isSelected = inspectedGear === rId;
            return (
              <button
                key={rId}
                type="button"
                disabled={!visit}
                onClick={() => setInspectedGear((cur) => (cur === rId ? null : rId))}
                title={
                  visit
                    ? `${rId}: ${visit.samples} lecturas · máx ${visit.maxSpeedMtrKmh} km/h · clic para inspeccionar`
                    : `${rId}: pendiente de probar en ruta`
                }
                className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 font-mono text-[11px] font-bold transition ${
                  isActive
                    ? 'border-renault-gold bg-renault-gold text-slate-950 shadow-sm'
                    : isSelected
                    ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                    : visit
                    ? visit.hadOutOfSpec
                      ? 'border-rose-500/50 bg-rose-500/15 text-rose-200 hover:border-rose-400'
                      : 'border-emerald-500/45 bg-emerald-500/15 text-emerald-300 hover:border-emerald-400'
                    : 'border-renault-border bg-renault-card/50 text-slate-500 opacity-70 cursor-default'
                }`}
              >
                <span>{rId === 'M-1st' ? '"M"-1st' : rId}</span>
                {visit && !isActive && (
                  <span className="text-[10px]">{visit.hadOutOfSpec ? '⚠' : '✓'}</span>
                )}
              </button>
            );
          })}
        </div>

        {inspectedSummary && (
          <div className="rounded-lg border border-sky-500/35 bg-sky-500/5 p-2.5 text-[11px] space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-sky-300">
                Última lectura registrada en {inspectedSummary.rangeId} ({inspectedSummary.samples} muestras · máx {inspectedSummary.maxSpeedMtrKmh} km/h)
              </span>
              <span className="font-mono text-slate-300">
                MTR {inspectedSummary.lastTelemetry.vehicleSpeedMtrKmh} km/h · OSS{' '}
                {inspectedSummary.lastTelemetry.vehicleSpeedAtKmh} km/h · Relación{' '}
                {inspectedSummary.lastTelemetry.gearRatio.toFixed(3)} · ATF{' '}
                {inspectedSummary.lastTelemetry.atfTemp1C}°C
              </span>
            </div>
            <div className="flex flex-wrap gap-2 font-mono text-[10px]">
              {JR710E_SOLENOIDS.map((s) => {
                const ev = inspectedSummary.lastEval.solenoids[s.key];
                return (
                  <span
                    key={s.key}
                    className={`rounded border px-1.5 py-0.5 ${
                      ev.status === 'out_of_spec'
                        ? 'border-rose-500/50 bg-rose-500/15 text-rose-200'
                        : ev.status === 'modulating'
                        ? 'border-sky-500/40 bg-sky-500/10 text-sky-200'
                        : 'border-emerald-500/35 bg-emerald-500/10 text-emerald-300'
                    }`}
                  >
                    {s.solLetter}: {ev.liveDisplay}
                  </span>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* TABLE 1: ATSG PAGE 6 — SOLENOID APPLICATION CHART + LIVE CAN VALUES */}
      <div className="rounded-xl border border-renault-border bg-renault-panel overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-renault-border bg-renault-card/60 px-4 py-2.5">
          <div>
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-white">
              Tabla ATSG Pág. 6 — Aplicación de Solenoides vs Lectura CAN en Vivo
            </h4>
            <p className="text-[11px] text-slate-400">
              Corrientes reales <code className="font-mono">SOL MON</code> comparadas contra el rango esperado de la marcha activa · Bobinas PWM: 5.0–7.5 Ω · Anti-Interlock: 24–30 Ω
            </p>
          </div>
          {activeRangeId && (
            <span className="rounded-full border border-renault-gold/50 bg-renault-gold/15 px-2.5 py-0.5 font-mono text-[11px] font-bold text-renault-gold">
              Fila activa: {activeRangeId}
            </span>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-center border-collapse text-xs">
            <thead>
              <tr className="border-b border-renault-border bg-renault-card text-[10px]">
                <th className="sticky left-0 z-10 bg-renault-card px-2 py-2 text-left font-extrabold uppercase text-slate-300 border-r border-renault-border min-w-[80px]">
                  Rango
                </th>
                {JR710E_SOLENOIDS.map((sol) => (
                  <th
                    key={sol.key}
                    title={`${sol.atsgTitle} (${sol.controlType}) · ${sol.dtcCode} · ${sol.resistanceSpec}\n${sol.behaviorNote}`}
                    className="px-1.5 py-2 font-bold text-slate-200 border-r border-renault-border/50 last:border-r-0 align-top"
                  >
                    <div className="leading-tight font-extrabold text-white">{sol.shortLabel}</div>
                    <div className="mt-0.5 font-mono text-[9px] text-renault-gold whitespace-nowrap">
                      {sol.controlType}
                    </div>
                    <div className="mt-0.5 font-mono text-[9px] text-slate-400 whitespace-nowrap">
                      {sol.dtcCode}
                    </div>
                  </th>
                ))}
              </tr>

              {/* STICKY LIVE ROW: Real values read from CAN 21 01 */}
              <tr className="border-b-2 border-renault-gold/60 bg-renault-gold/10">
                <th className="sticky left-0 z-10 bg-renault-panel px-2 py-2 text-left border-r border-renault-border">
                  <div className="flex items-center gap-1 font-extrabold text-renault-gold text-[10px] whitespace-nowrap">
                    <span
                      className={`h-2 w-2 rounded-full ${
                        streaming ? 'bg-emerald-400 animate-pulse' : telemetry ? 'bg-renault-gold' : 'bg-slate-500'
                      }`}
                    />
                    EN VIVO
                  </div>
                  <div className="font-mono text-[10px] text-slate-400 whitespace-nowrap">
                    {activeRangeId ?? 'Sin datos'}
                  </div>
                </th>
                {JR710E_SOLENOIDS.map((sol) => {
                  const ev = evaluation?.solenoids[sol.key];
                  return (
                    <td
                      key={sol.key}
                      title={ev?.reason ?? sol.behaviorNote}
                      className={`px-1.5 py-2 border-r border-renault-border/50 last:border-r-0 ${
                        ev?.status === 'out_of_spec'
                          ? 'bg-rose-500/20'
                          : ev?.status === 'ok'
                          ? 'bg-emerald-500/10'
                          : ev?.status === 'modulating'
                          ? 'bg-sky-500/10'
                          : ''
                      }`}
                    >
                      <div className="font-mono text-xs font-black text-white whitespace-nowrap">
                        {ev ? ev.liveDisplay : '--'}
                      </div>
                      <div className="mt-1">{ev ? statusPill(ev.status) : statusPill('na')}</div>
                      {showCommanded && ev && (
                        <div className="mt-1 font-mono text-[9px] text-slate-400 leading-tight">
                          {ev.cmdAmps !== null
                            ? `Cmd ${ev.cmdAmps.toFixed(2)}A`
                            : `Cmd ${ev.cmdOn ? 'ON' : 'Off'}`}
                          {ev.targetPressKpa !== null ? ` · ${Math.round(ev.targetPressKpa)} kPa` : ''}
                        </div>
                      )}
                    </td>
                  );
                })}
              </tr>
            </thead>

            <tbody className="divide-y divide-renault-border/50">
              {activeSolenoidRows.map((row) => {
                const isCurrent = row.rangeId === activeRangeId;
                return (
                  <tr
                    key={row.rangeId}
                    className={
                      isCurrent
                        ? 'bg-renault-gold/15 font-bold'
                        : 'hover:bg-renault-card/40 transition-colors'
                    }
                  >
                    <td
                      className={`sticky left-0 z-10 px-2 py-2 text-left font-mono border-r border-renault-border whitespace-nowrap ${
                        isCurrent
                          ? 'bg-renault-gold text-slate-950 font-black'
                          : 'bg-renault-panel text-slate-200 font-semibold'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span>{row.displayLabel}</span>
                        {isCurrent && <span className="text-[9px] font-black">◀</span>}
                      </div>
                    </td>

                    {JR710E_SOLENOIDS.map((sol) => {
                      const cell = row.cells[sol.key];
                      const ev = isCurrent ? evaluation?.solenoids[sol.key] : null;
                      return (
                        <td
                          key={sol.key}
                          className={`px-1.5 py-1.5 font-mono border-r border-renault-border/40 last:border-r-0 ${
                            isCurrent && ev?.status === 'out_of_spec'
                              ? 'bg-rose-500/25 text-rose-200 ring-1 ring-inset ring-rose-500/60'
                              : isCurrent && ev?.status === 'ok'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : isCurrent && ev?.status === 'modulating'
                              ? 'bg-sky-500/15 text-sky-200'
                              : cell.clutchApplied
                              ? 'text-white font-semibold'
                              : 'text-slate-400'
                          }`}
                        >
                          <div className="whitespace-nowrap">{cell.label}</div>
                          {!sol.isOnOff && sol.key !== 'line_pressure' && sol.key !== 'tcc' && (
                            <div className="text-[9px] font-sans opacity-75">
                              {cell.clutchApplied ? 'Aplicado' : 'Libre'}
                            </div>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* ATSG Page 6 Footnotes */}
        <div className="border-t border-renault-border bg-renault-card/40 px-4 py-2 text-[10px] text-slate-400 flex flex-wrap gap-x-5 gap-y-1">
          <span>
            <strong>*</strong> Modulación constante según carga del motor (baja corriente = alta presión).
          </span>
          <span>
            <strong>**</strong> Slip Lock-Up activado (0 A cuando TCC está liberado).
          </span>
          <span>
            <strong>***</strong> TCC puede aplicarse (0–0.8 A) según carga, temperatura ATF y velocidad.
          </span>
          <span>
            <strong>N.A.</strong> = Normalmente Aplicado (0–0.05 A aplica) · <strong>N.V.</strong> = Normalmente Venteado (0.6–0.8 A aplica).
          </span>
        </div>
      </div>

      {/* TABLE 2: ATSG PAGES 5 & 6 — COMPONENT APPLICATION CHART & GEAR RATIOS */}
      <div className="rounded-xl border border-renault-border bg-renault-panel overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-renault-border bg-renault-card/60 px-4 py-2.5">
          <div>
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-white">
              Tabla ATSG Pág. 5 y 6 — Embragues, Frenos, Sprags y Relaciones de Marcha (Fig. 4 y 5)
            </h4>
            <p className="text-[11px] text-slate-400">
              Identifica qué paquetes mecánicos sostienen el par en la marcha actual ({activeRatioSet.label}: {activeRatioSet.subtitle})
            </p>
          </div>
          {telemetry && (
            <span className="font-mono text-[11px] font-bold text-slate-300">
              Relación CAN: <strong className="text-renault-gold">{telemetry.gearRatio.toFixed(3)}</strong>
            </span>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-center border-collapse text-xs">
            <thead>
              <tr className="border-b border-renault-border bg-renault-card text-[10px]">
                <th className="sticky left-0 z-10 bg-renault-card px-2 py-2 text-left font-extrabold uppercase text-slate-300 border-r border-renault-border min-w-[78px]">
                  Marcha
                </th>
                {JR710E_COMPONENTS.map((comp) => {
                  const hasTcmFault = Boolean(componentFaultMap[comp.key]);
                  return (
                    <th
                      key={comp.key}
                      className={`px-1 py-2 font-bold border-r border-renault-border/50 align-top ${
                        hasTcmFault ? 'bg-rose-500/20 text-rose-200' : 'text-slate-200'
                      }`}
                    >
                      <div className="leading-tight font-extrabold">{comp.shortLabel}</div>
                      <div className="font-mono text-[9px] text-renault-gold whitespace-nowrap">
                        {comp.subLabel ? `${comp.subLabel} (${comp.code})` : comp.code}
                      </div>
                      {hasTcmFault && (
                        <div className="mt-0.5 rounded bg-rose-500/30 px-1 text-[9px] font-black text-rose-100">
                          FAIL TCM
                        </div>
                      )}
                    </th>
                  );
                })}
                <th className="px-2 py-2 font-extrabold text-renault-gold align-top min-w-[92px]">
                  <div>Relación</div>
                  <div className="font-mono text-[9px] text-slate-400">Ref. / Vivo</div>
                </th>
              </tr>
            </thead>

            <tbody className="divide-y divide-renault-border/50">
              {JR710E_COMPONENT_CHART.map((row) => {
                const isCurrent = row.rangeId === activeRangeId;
                const refRatio = activeRatioSet.ratios[row.rangeId];
                return (
                  <tr
                    key={row.rangeId}
                    className={
                      isCurrent
                        ? 'bg-renault-gold/15 font-bold'
                        : 'hover:bg-renault-card/40 transition-colors'
                    }
                  >
                    <td
                      className={`sticky left-0 z-10 px-3 py-1.5 text-left font-mono border-r border-renault-border ${
                        isCurrent
                          ? 'bg-renault-gold text-slate-950 font-black'
                          : 'bg-renault-panel text-slate-200 font-semibold'
                      }`}
                    >
                      {row.displayLabel}
                    </td>

                    {JR710E_COMPONENTS.map((comp) => {
                      const st = row.states[comp.key];
                      const solEv =
                        isCurrent && comp.solenoidKey
                          ? evaluation?.solenoids[comp.solenoidKey]
                          : null;
                      const isBad = solEv?.status === 'out_of_spec';
                      return (
                        <td
                          key={comp.key}
                          className={`px-1.5 py-1.5 border-r border-renault-border/40 ${
                            isCurrent && st
                              ? isBad
                                ? 'bg-rose-500/25'
                                : 'bg-emerald-500/15'
                              : ''
                          }`}
                        >
                          {st ? (
                            <span
                              className={`inline-block rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                                isCurrent
                                  ? isBad
                                    ? 'bg-rose-500/30 text-rose-100 border border-rose-500/50'
                                    : st === 'Hold'
                                    ? 'bg-sky-500/25 text-sky-200 border border-sky-500/45'
                                    : 'bg-emerald-500/25 text-emerald-200 border border-emerald-500/45'
                                  : st === 'Hold'
                                  ? 'bg-sky-500/10 text-sky-300'
                                  : 'bg-renault-card text-slate-200'
                              }`}
                            >
                              {st}
                            </span>
                          ) : (
                            <span className="text-slate-600">·</span>
                          )}
                        </td>
                      );
                    })}

                    <td className="px-2.5 py-1.5 font-mono text-[11px]">
                      {refRatio !== undefined ? (
                        <div className="flex flex-col items-center leading-tight">
                          <span className={isCurrent ? 'text-white font-black' : 'text-slate-300'}>
                            {refRatio.toFixed(3)}
                          </span>
                          {isCurrent && telemetry && (
                            <span
                              className={`text-[10px] font-bold ${
                                evaluation?.ratioInSpec === false
                                  ? 'text-rose-300'
                                  : 'text-emerald-300'
                              }`}
                            >
                              Vivo: {telemetry.gearRatio.toFixed(3)}
                            </span>
                          )}
                        </div>
                      ) : (
                        <span className="text-slate-500">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Captured Snapshots (if any) */}
      {snapshots.length > 0 && (
        <div className="rounded-xl border border-renault-border bg-renault-panel p-3.5 space-y-2">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-white">
              Instantáneas Capturadas ({snapshots.length})
            </h4>
            <button
              type="button"
              onClick={() => setSnapshots([])}
              className="text-[11px] text-slate-400 hover:text-white"
            >
              Limpiar
            </button>
          </div>
          <div className="divide-y divide-renault-border/50">
            {snapshots.map((snap) => (
              <div key={snap.id} className="py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="font-mono font-bold text-white">
                  {snap.label} · OSS {snap.telemetry.vehicleSpeedAtKmh} km/h · Ratio{' '}
                  {snap.telemetry.gearRatio.toFixed(3)} · ATF {snap.telemetry.atfTemp1C}°C
                </div>
                <div className="flex flex-wrap gap-1 font-mono text-[10px]">
                  {JR710E_SOLENOIDS.map((s) => {
                    const ev = snap.evaluation.solenoids[s.key];
                    return (
                      <span
                        key={s.key}
                        className={`rounded px-1.5 py-0.5 border ${
                          ev.status === 'out_of_spec'
                            ? 'border-rose-500/50 bg-rose-500/15 text-rose-200'
                            : 'border-renault-border bg-renault-card text-slate-200'
                        }`}
                      >
                        {s.solLetter}: {ev.liveDisplay}
                      </span>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
