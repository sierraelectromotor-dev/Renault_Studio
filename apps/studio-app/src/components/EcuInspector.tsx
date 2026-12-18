import React from 'react';
import {
  AlertOctagon,
  Binary,
  Camera,
  CheckCircle2,
  Database,
  Eraser,
  Loader2,
  Power,
  RefreshCw,
  Shield,
  Sliders,
  X,
} from 'lucide-react';
import {
  decodeDidValue,
  extractValidVinFromHex,
  getActuatorsForEcu,
  parseDdt2000EcuXml,
  resolveDtcDescription,
  UdsResetType,
  UdsSession,
  type DdtEcuDatabase,
  type DdtMatchCandidate,
  type DecodedDtc,
  type DtcContextReport,
  type EcuDefinition,
  type UdsEngine,
} from '@renault-studio/core-uds';
import { LiveDataPanel } from './LiveDataPanel';
import { ActuatorsPanel } from './ActuatorsPanel';
import {
  loadDdtEcuDatabase,
  lookupDtcDescriptions,
  matchDdtEcuFiles,
} from '../services/ddt_client';
import { loadOfflineDdtDb, saveOfflineDdtDb } from '../storage/ddt_offline_cache';

interface EcuInspectorProps {
  ecu: EcuDefinition;
  uds: UdsEngine | null;
  connected: boolean;
  busBusy?: boolean;
  modelCode?: string;
  onInspectHex: (title: string, hex: string, subtitle?: string) => void;
  onDtcCountUpdate: (ecuId: string, dtcCount: number, dtcs?: DecodedDtc[]) => void;
  onDtcDictUpdate?: (entries: Record<string, string>) => void;
}

interface DidLiveRow {
  did: string;
  name: string;
  rawHex: string;
  decoded: string;
  writable: boolean;
}

export const EcuInspector: React.FC<EcuInspectorProps> = ({
  ecu,
  uds,
  connected,
  busBusy = false,
  modelCode,
  onInspectHex,
  onDtcCountUpdate,
  onDtcDictUpdate,
}) => {
  const [loading, setLoading] = React.useState(false);
  const [dtcs, setDtcs] = React.useState<DecodedDtc[]>([]);
  const [didRows, setDidRows] = React.useState<DidLiveRow[]>([]);
  const [sessionLabel, setSessionLabel] = React.useState('Default (01)');
  const [busMode, setBusMode] = React.useState<'can500' | 'kwp2000'>('can500');
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [statusMsg, setStatusMsg] = React.useState<string | null>(null);
  const liveStreamingRef = React.useRef(false);
  const [pauseLiveSignal, setPauseLiveSignal] = React.useState(0);
  const [idModalOpen, setIdModalOpen] = React.useState(false);
  const [ecuSubTab, setEcuSubTab] = React.useState<'diag' | 'actuators'>('diag');
  const [ffModal, setFfModal] = React.useState<{
    dtc: DecodedDtc;
    loading: boolean;
    report: DtcContextReport | null;
    error: string | null;
  } | null>(null);

  // Native Renault DDT2000 database state (auto-matched from C:\DDT2000data or imported .xml)
  const [ddtDb, setDdtDb] = React.useState<DdtEcuDatabase | null>(null);
  const [ddtCandidates, setDdtCandidates] = React.useState<DdtMatchCandidate[]>([]);
  const [ddtLoading, setDdtLoading] = React.useState(false);
  // Persistent per-ECU DDT cache + global DTC fallback dictionary so descriptions NEVER flicker or disappear
  const ddtCacheRef = React.useRef<Map<string, DdtEcuDatabase>>(new Map());
  const [extraDtcDict, setExtraDtcDict] = React.useState<Record<string, string>>({});
  const onDtcDictUpdateRef = React.useRef(onDtcDictUpdate);
  onDtcDictUpdateRef.current = onDtcDictUpdate;

  const supportsKLine = ecu.protocol.includes('KWP2000_KLINE');
  const onDtcCountUpdateRef = React.useRef(onDtcCountUpdate);
  onDtcCountUpdateRef.current = onDtcCountUpdate;

  const activeReadIdRef = React.useRef(0);

  React.useEffect(() => {
    if (!supportsKLine && busMode !== 'can500') {
      setBusMode('can500');
    }
  }, [busMode, supportsKLine]);

  const selectTargetChannel = React.useCallback(async () => {
    if (!uds) return;
    if (supportsKLine && busMode === 'kwp2000') {
      await uds.selectKwp2000Ecu('7A', ecu.displayName);
    } else {
      await uds.selectEcu(ecu.txId, ecu.rxId, ecu.displayName);
    }
  }, [busMode, ecu.displayName, ecu.rxId, ecu.txId, supportsKLine, uds]);

  const handleLiveStreamingChange = React.useCallback((active: boolean) => {
    liveStreamingRef.current = active;
  }, []);

  const pauseLiveIfNeeded = React.useCallback(async () => {
    if (liveStreamingRef.current) {
      setPauseLiveSignal((n) => n + 1);
      await new Promise((r) => setTimeout(r, 120));
    }
  }, []);

  const readEcuFull = React.useCallback(async () => {
    if (!uds || !connected || busBusy) return;
    await pauseLiveIfNeeded();
    const myReadId = ++activeReadIdRef.current;
    setLoading(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await selectTargetChannel();
      if (activeReadIdRef.current !== myReadId) return;
      setSessionLabel('Default (01)');

      let dtcReadError: string | null = null;
      const foundDtcs = await uds.readDtcByStatusMask().catch((err) => {
        dtcReadError = err instanceof Error ? err.message : String(err);
        return [];
      });
      if (activeReadIdRef.current !== myReadId) return;
      if (!dtcReadError) {
        setDtcs(foundDtcs);
        onDtcCountUpdateRef.current(ecu.id, foundDtcs.length, foundDtcs);

        // Immediately look up cross-XML descriptions for any DTC codes so they appear even if the XML has 0/partial DTCs
        if (foundDtcs.length > 0) {
          const codes = Array.from(new Set(foundDtcs.map((d) => d.code)));
          lookupDtcDescriptions(codes, ecu.txId, modelCode).then((lookedUp) => {
            if (Object.keys(lookedUp).length > 0) {
              setExtraDtcDict((prev) => ({ ...prev, ...lookedUp }));
              onDtcDictUpdateRef.current?.(lookedUp);
            }
          });
        }
      }

      const rows: DidLiveRow[] = [];
      let missingCoreId = false;
      for (const didDef of ecu.dids) {
        if (activeReadIdRef.current !== myReadId) return;
        const isVinDid = didDef.did.toUpperCase() === 'F190';
        try {
          const res = await uds.readDataByIdentifier(didDef.did);
          const decoded = isVinDid
            ? extractValidVinFromHex(res.rawHex, { allowReversed: true }) ??
              decodeDidValue(didDef, res.rawHex)
            : decodeDidValue(didDef, res.rawHex);
          rows.push({
            did: didDef.did,
            name: didDef.name,
            rawHex: res.rawHex,
            decoded,
            writable: didDef.writable,
          });
        } catch {
          // For F190 (VIN) on Master III KWP/OBD-II ECUs, try multi-protocol VIN read
          if (isVinDid) {
            const vinFallback = await uds
              .readVinMultiProtocol({ tryObd2Mode09: ecu.txId === '7E0' })
              .catch(() => null);
            if (vinFallback) {
              rows.push({
                did: didDef.did,
                name: didDef.name,
                rawHex: vinFallback.rawHex,
                decoded: vinFallback.vin,
                writable: false,
              });
              continue;
            }
          }
          if (['F187', 'F195', 'F18A'].includes(didDef.did.toUpperCase())) {
            missingCoreId = true;
          }
          rows.push({
            did: didDef.did,
            name: didDef.name,
            rawHex: '--',
            decoded: 'No disponible',
            writable: didDef.writable,
          });
        }
      }

      // Always read structured ECU identification (including 21 80 AutoIdent for C:\DDT2000data matching)
      const ecuIdInfo = await uds.readEcuIdentification().catch(() => null);
      if (activeReadIdRef.current !== myReadId) return;

      if (missingCoreId && ecuIdInfo && (ecuIdInfo.partNumber || ecuIdInfo.supplier || ecuIdInfo.softwareVersion)) {
        for (const row of rows) {
          if (row.did === 'F187' && row.rawHex === '--' && ecuIdInfo.partNumber) {
            row.decoded = ecuIdInfo.hardwareNumber
              ? `${ecuIdInfo.partNumber} (HW ${ecuIdInfo.hardwareNumber})`
              : ecuIdInfo.partNumber;
          }
          if (row.did === 'F195' && row.rawHex === '--' && ecuIdInfo.softwareVersion) {
            row.decoded = ecuIdInfo.softwareVersion;
          }
          if (row.did === 'F18A' && row.rawHex === '--' && ecuIdInfo.supplier) {
            row.decoded = ecuIdInfo.supplier;
          }
        }
      }

      if (activeReadIdRef.current !== myReadId) return;
      setDidRows(rows);

      const anyDidOk = rows.some((r) => r.rawHex !== '--') || Boolean(ecuIdInfo?.partNumber);
      if (dtcReadError && !anyDidOk) {
        // Keep any previously cached DDT2000 DB for this ECU instead of wiping DTC descriptions
        setErrorMsg(
          `La ECU (${ecu.txId}/${ecu.rxId}) no responde en bus CAN (${dtcReadError}). Verifique +15 ignición, líneas CAN-H / CAN-L y resistencia de 120 Ω.`
        );
        return;
      }

      // Auto-match exact native Renault DDT2000 XML from C:\DDT2000data
      setDdtLoading(true);
      try {
        const matchRes = await matchDdtEcuFiles({
          txId: ecu.txId,
          rxId: ecu.rxId,
          supplier: ecuIdInfo?.supplierCode,
          soft: ecuIdInfo?.softCode,
          version: ecuIdInfo?.versionCode,
          diagVersion: ecuIdInfo?.diagVersion,
          project: modelCode && modelCode !== 'ALL' ? modelCode : undefined,
          partNumber: ecuIdInfo?.partNumber,
        });
        if (activeReadIdRef.current !== myReadId) return;
        setDdtCandidates(matchRes.matches);
        if (matchRes.matches.length > 0) {
          const loaded = await loadDdtEcuDatabase(matchRes.matches[0].entry.fileName);
          if (activeReadIdRef.current === myReadId && loaded) {
            ddtCacheRef.current.set(`${ecu.id}:${modelCode ?? 'ALL'}`, loaded);
            setDdtDb(loaded);
            if (Object.keys(loaded.dtcDevices).length > 0) {
              setExtraDtcDict((prev) => ({ ...prev, ...loaded.dtcDevices }));
              onDtcDictUpdateRef.current?.(loaded.dtcDevices);
            }
          }
        } else {
          // Offline fallback (Android APK or standalone PC without C:\DDT2000data)
          const offline = await loadOfflineDdtDb(ecu.id);
          if (activeReadIdRef.current === myReadId && offline) {
            ddtCacheRef.current.set(`${ecu.id}:${modelCode ?? 'ALL'}`, offline);
            setDdtDb(offline);
            if (Object.keys(offline.dtcDevices).length > 0) {
              setExtraDtcDict((prev) => ({ ...prev, ...offline.dtcDevices }));
              onDtcDictUpdateRef.current?.(offline.dtcDevices);
            }
          }
        }
      } finally {
        if (activeReadIdRef.current === myReadId) {
          setDdtLoading(false);
        }
      }
    } catch (err) {
      if (activeReadIdRef.current === myReadId) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (activeReadIdRef.current === myReadId) {
        setLoading(false);
      }
    }
  }, [busBusy, connected, ecu, modelCode, pauseLiveIfNeeded, selectTargetChannel, uds]);

  const handleSelectDdtFile = React.useCallback(async (fileName: string) => {
    setDdtLoading(true);
    try {
      const loaded = await loadDdtEcuDatabase(fileName);
      if (loaded) setDdtDb(loaded);
    } finally {
      setDdtLoading(false);
    }
  }, []);

  const handleImportDdtXml = React.useCallback((xmlText: string, fileName: string) => {
    const parsed = parseDdt2000EcuXml(xmlText, fileName);
    ddtCacheRef.current.set(`${ecu.id}:${modelCode ?? 'ALL'}`, parsed);
    setDdtDb(parsed);
    void saveOfflineDdtDb(ecu.id, parsed);
  }, [ecu.id, modelCode]);

  // Restore cached DDT2000 DB for the newly selected ECU immediately so a previous ECU's XML never flashes
  React.useEffect(() => {
    const cached = ddtCacheRef.current.get(`${ecu.id}:${modelCode ?? 'ALL'}`) ?? null;
    setDdtDb(cached);
    setDdtCandidates([]);
    setDtcs([]);
    setStatusMsg(null);
    setErrorMsg(null);
  }, [ecu.id, modelCode]);

  React.useEffect(() => {
    if (connected && !busBusy) {
      readEcuFull();
    } else if (!connected) {
      activeReadIdRef.current++;
      ddtCacheRef.current.clear();
      setDtcs([]);
      setDidRows([]);
      setDdtDb(null);
      setDdtCandidates([]);
      setErrorMsg(null);
      setStatusMsg(null);
    }
    return () => {
      activeReadIdRef.current++;
    };
  }, [connected, busBusy, ecu.id, busMode, readEcuFull]);

  const runDtcClear = async (specificPending?: DecodedDtc[]) => {
    if (!uds || !connected || busBusy) return;
    await pauseLiveIfNeeded();
    setLoading(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      await selectTargetChannel();

      const res = await uds.clearDtcsMultiProtocol({
        isEngineEcm: ecu.txId.toUpperCase() === '7E0',
        specificDtcHexList: specificPending?.map((d) => d.rawHex),
      });

      const activeSess = uds.getActiveSession();
      setSessionLabel(
        activeSess === UdsSession.RenaultSupplier
          ? 'Renault (C0)'
          : activeSess === UdsSession.ExtendedDiagnostic
          ? 'Extendida (03)'
          : 'Default (01)'
      );

      setDtcs(res.remainingDtcs);
      onDtcCountUpdate(ecu.id, res.remainingDtcs.length, res.remainingDtcs);

      const methodsLabel = res.methodsExecuted.join(' + ');
      if (specificPending && specificPending.length > 0) {
        const stillPending = res.remainingDtcs.filter((d) => d.stateLabel === 'PENDIENTE').length;
        setStatusMsg(
          stillPending === 0
            ? `Códigos pendientes borrados correctamente (${methodsLabel}).`
            : `Borrado ejecutado (${methodsLabel}); permanecen ${stillPending} código(s) pendiente(s) por condición activa en la ECU.`
        );
      } else {
        setStatusMsg(
          res.remainingDtcs.length === 0
            ? `Memoria de fallas borrada correctamente (${methodsLabel}).`
            : `Borrado ejecutado (${methodsLabel}); permanecen ${res.remainingDtcs.length} código(s) activo(s) o con condición presente.`
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/0x22|conditionsNotCorrect/i.test(msg)) {
        setErrorMsg(
          `${msg} — En Bosch EDC17, incluso en sesión 10 C0, la ECU bloquea el borrado si el motor está en marcha, no detecta llave ON (22 200E) o el inmovilizador está protegido/bloqueado en banco sin UCH (22 202D = protected).`
        );
      } else {
        setErrorMsg(msg);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleClearDtcs = () => runDtcClear();
  const handleClearPendingDtcs = () => {
    const pendingList = dtcs.filter((d) => d.stateLabel === 'PENDIENTE');
    if (pendingList.length === 0) return;
    return runDtcClear(pendingList);
  };
  const handleClearSinglePendingDtc = (dtc: DecodedDtc) => runDtcClear([dtc]);

  const handleOpenFreezeFrame = async (dtc: DecodedDtc) => {
    if (!uds || !connected || busBusy) return;
    await pauseLiveIfNeeded();
    setFfModal({ dtc, loading: true, report: null, error: null });
    try {
      await selectTargetChannel();
      const report = await uds.readDtcContext(dtc.rawHex);
      setFfModal({ dtc, loading: false, report, error: null });
    } catch (err) {
      setFfModal({
        dtc,
        loading: false,
        report: null,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const handleSwitchSession = async (code: number, label: string) => {
    if (!uds || !connected || busBusy) return;
    await pauseLiveIfNeeded();
    setErrorMsg(null);
    try {
      await selectTargetChannel();
      await uds.diagnosticSessionControl(code);
      setSessionLabel(label);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleEcuReset = async () => {
    if (!uds || !connected || busBusy) return;
    await pauseLiveIfNeeded();
    setErrorMsg(null);
    try {
      await selectTargetChannel();
      await uds.ecuReset(UdsResetType.HardReset);
      setSessionLabel('Default (Reset OK)');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const controlsDisabled = !connected || loading || busBusy;
  const pendingDtcs = dtcs.filter((d) => d.stateLabel === 'PENDIENTE');
  const partRow = didRows.find((r) => r.did === 'F187' && r.decoded !== 'No disponible');
  const supplierRow = didRows.find((r) => r.did === 'F18A' && r.decoded !== 'No disponible');
  const hardwareHint = [partRow?.decoded, supplierRow?.decoded].filter(Boolean).join(' ');
  const ecuActuatorCount = React.useMemo(
    () =>
      getActuatorsForEcu(ecu.txId, ddtDb?.actuators, {
        modelCode,
        ecuId: ecu.id,
        ddtTargetName: ddtDb?.targetName,
        hardwareHint,
      }).length,
    [ecu.txId, ecu.id, ddtDb?.actuators, ddtDb?.targetName, modelCode, hardwareHint]
  );

  return (
    <div className="space-y-2.5">
      {/* Ultra-Compact Single-Row ECU Action Bar (buttons only) */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-renault-border bg-renault-panel px-2.5 py-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="inline-flex rounded-lg border border-renault-border bg-renault-slate p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setEcuSubTab('diag')}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-bold transition ${
                ecuSubTab === 'diag'
                  ? 'bg-renault-gold text-slate-950'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <AlertOctagon className="h-3 w-3" />
              Diagnóstico
            </button>
            <button
              type="button"
              onClick={() => {
                pauseLiveIfNeeded();
                setEcuSubTab('actuators');
              }}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-bold transition ${
                ecuSubTab === 'actuators'
                  ? 'bg-renault-gold text-slate-950'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              <Sliders className="h-3 w-3" />
              Actuadores
              {ecuActuatorCount > 0 && (
                <span
                  className={`rounded px-1 py-0.2 font-mono text-[9px] ${
                    ecuSubTab === 'actuators'
                      ? 'bg-slate-950/20 text-slate-950'
                      : 'bg-slate-800 text-renault-gold'
                  }`}
                >
                  {ecuActuatorCount}
                </span>
              )}
            </button>
          </div>

          <button
            type="button"
            onClick={() => setIdModalOpen(true)}
            disabled={!connected && didRows.length === 0}
            title={`${ecu.displayName} (${ecu.txId}/${ecu.rxId}) · Sesión: ${sessionLabel}${
              hardwareHint ? ` · ${hardwareHint}` : ''
            }`}
            className="inline-flex items-center gap-1 rounded-lg border border-renault-border bg-renault-card px-2 py-1 text-[11px] font-medium text-slate-200 hover:border-renault-gold/60 transition disabled:opacity-40"
          >
            <Database className="h-3 w-3 text-renault-gold" />
            <span>ID ECU</span>
            <span className="hidden xl:inline font-mono text-[10px] text-amber-300/90">
              {ecu.txId}
            </span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {supportsKLine && (
            <div className="inline-flex rounded-lg border border-renault-border bg-renault-slate p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setBusMode('can500')}
                className={`rounded px-2 py-0.5 font-mono font-semibold transition ${
                  busMode === 'can500'
                    ? 'bg-renault-gold text-slate-950'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                CAN
              </button>
              <button
                type="button"
                onClick={() => setBusMode('kwp2000')}
                className={`rounded px-2 py-0.5 font-mono font-semibold transition ${
                  busMode === 'kwp2000'
                    ? 'bg-sky-400 text-slate-950'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                K-Line
              </button>
            </div>
          )}

          <button
            onClick={readEcuFull}
            disabled={controlsDisabled}
            className="inline-flex items-center gap-1.5 rounded-lg bg-renault-gold px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-yellow-300 shadow-sm disabled:opacity-40"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
            Leer ECU
          </button>
          <button
            onClick={() => handleSwitchSession(UdsSession.ExtendedDiagnostic, 'Extendida (03)')}
            disabled={controlsDisabled}
            title={`Sesión Extendida UDS (10 03) · Actual: ${sessionLabel}`}
            className="inline-flex items-center gap-1 rounded-lg border border-renault-border bg-renault-card px-2 py-1 text-[11px] text-slate-200 hover:border-renault-gold/60 disabled:opacity-40"
          >
            <Shield className="h-3 w-3 text-sky-400" />
            10 03
          </button>
          <button
            onClick={() => handleSwitchSession(UdsSession.RenaultSupplier, 'Renault (C0)')}
            disabled={controlsDisabled}
            title={`Sesión Diagnóstico Renault (10 C0) · Actual: ${sessionLabel}`}
            className="inline-flex items-center gap-1 rounded-lg border border-renault-border bg-renault-card px-2 py-1 text-[11px] text-slate-200 hover:border-renault-gold/60 disabled:opacity-40"
          >
            <Shield className="h-3 w-3 text-amber-400" />
            10 C0
          </button>
          <button
            onClick={handleEcuReset}
            disabled={controlsDisabled}
            title="Reiniciar ECU (11 01)"
            className="inline-flex items-center gap-1 rounded-lg border border-renault-border bg-renault-card px-2 py-1 text-[11px] text-slate-200 hover:border-rose-400/60 disabled:opacity-40"
          >
            <Power className="h-3 w-3 text-rose-400" />
            Reset
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}
      {statusMsg && !errorMsg && (
        <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-200">
          {statusMsg}
        </div>
      )}

      {ecuSubTab === 'actuators' ? (
        <ActuatorsPanel
          ecu={ecu}
          uds={uds}
          connected={connected}
          busBusy={busBusy || loading}
          modelCode={modelCode}
          hardwareHint={hardwareHint}
          ddtDb={ddtDb}
          onSelectTargetChannel={selectTargetChannel}
          onPauseLiveIfNeeded={pauseLiveIfNeeded}
          onSessionLabelChange={setSessionLabel}
        />
      ) : (
        /* Side-by-side Workshop Split: Compact DTCs (Left) & Wide Live Data List/Graph (Right) */
        <div className="grid gap-3 xl:grid-cols-[340px_minmax(0,1fr)] 2xl:grid-cols-[390px_minmax(0,1fr)] items-start">
        {/* Left Column: 100% dedicated to Trouble Codes (DTC) */}
        <div className="min-w-0">
          <div className="rounded-xl border border-renault-border bg-renault-panel overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-renault-border bg-renault-card/50 px-3 py-2.5">
              <div className="flex items-center gap-2">
                <AlertOctagon className="h-4 w-4 text-rose-400" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                  Códigos de Falla (DTC)
                </h3>
                <span className="rounded-full bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                  {dtcs.length}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {pendingDtcs.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClearPendingDtcs}
                    disabled={controlsDisabled}
                    title="Borrar códigos en estado PENDIENTE (UDS individual / OBD-II Modo 04 / KWP)"
                    className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2 py-1 text-[11px] font-semibold text-sky-200 hover:bg-sky-500/25 disabled:opacity-40"
                  >
                    <Eraser className="h-3 w-3" />
                    Borrar pendientes ({pendingDtcs.length})
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleClearDtcs}
                  disabled={controlsDisabled || dtcs.length === 0}
                  title="Borrar todos los códigos de falla de esta ECU"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-xs font-semibold text-rose-200 hover:bg-rose-500/25 disabled:opacity-40"
                >
                  <Eraser className="h-3.5 w-3.5" />
                  Borrar
                </button>
              </div>
            </div>

            <div className="p-3">
              {!connected ? (
                <p className="text-xs text-slate-500 py-4 text-center">
                  Conecte la interfaz OBD2 para leer códigos de falla.
                </p>
              ) : dtcs.length === 0 ? (
                <div className="flex items-center gap-2 text-xs text-emerald-300 py-2">
                  <CheckCircle2 className="h-4 w-4" />
                  Sin códigos de falla almacenados.
                </div>
              ) : (
                <div className="space-y-1.5 max-h-[calc(100vh-230px)] min-h-[360px] overflow-y-auto pr-1">
                  {dtcs.map((d) => {
                    const { deviceDesc, failureDesc } = resolveDtcDescription(
                      d.code,
                      d.ftbHex,
                      d.rawHex,
                      ddtDb?.dtcDevices,
                      ddtDb?.dtcFailureTypes,
                      extraDtcDict
                    );
                    return (
                      <div
                        key={`${d.rawHex}-${d.code}`}
                        className={`rounded-lg border border-l-4 px-3.5 py-2.5 ${
                          d.stateLabel === 'PENDIENTE'
                            ? 'border-sky-500/35 border-l-sky-400 bg-sky-500/10'
                            : d.stateLabel === 'ACTIVO'
                            ? 'border-rose-500/40 border-l-rose-500 bg-rose-500/10'
                            : 'border-amber-500/35 border-l-amber-400 bg-amber-500/10'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-sm font-extrabold text-white">
                              {d.code}-{d.ftbHex}
                            </span>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                d.stateLabel === 'ACTIVO'
                                  ? 'bg-rose-500/30 text-rose-200'
                                  : d.stateLabel === 'PENDIENTE'
                                  ? 'bg-sky-500/25 text-sky-200'
                                  : 'bg-amber-500/20 text-amber-200'
                              }`}
                            >
                              {d.stateLabel}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-[10px] text-slate-500">
                              0x{d.status.rawByte.toString(16).toUpperCase().padStart(2, '0')}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleOpenFreezeFrame(d)}
                              disabled={controlsDisabled}
                              title={`Ver cuadro congelado (19 04 / 19 06) de ${d.code}-${d.ftbHex}`}
                              className="inline-flex items-center gap-1 rounded border border-renault-border bg-slate-800/80 px-1.5 py-0.5 text-[10px] font-semibold text-slate-200 hover:border-renault-gold/60 disabled:opacity-40"
                            >
                              <Camera className="h-2.5 w-2.5 text-renault-gold" />
                              Contexto
                            </button>
                            {d.stateLabel === 'PENDIENTE' && (
                              <button
                                type="button"
                                onClick={() => handleClearSinglePendingDtc(d)}
                                disabled={controlsDisabled}
                                title={`Borrar código pendiente ${d.code}-${d.ftbHex}`}
                                className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-200 hover:bg-sky-500/30 disabled:opacity-40"
                              >
                                <Eraser className="h-2.5 w-2.5" />
                                Borrar
                              </button>
                            )}
                          </div>
                        </div>
                        {(deviceDesc || failureDesc) && (
                          <div className="mt-1 text-[11px] leading-snug text-slate-300">
                            {deviceDesc && <span className="font-medium text-slate-200">{deviceDesc}</span>}
                            {deviceDesc && failureDesc && <span className="text-slate-500"> · </span>}
                            {failureDesc && <span className="text-slate-400">{failureDesc}</span>}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Right Column: Complete Live Data List + Graph Mode */}
        <div className="min-w-0">
          <LiveDataPanel
            ecu={ecu}
            uds={uds}
            connected={connected}
            busBusy={busBusy || loading}
            embedded
            pauseSignal={pauseLiveSignal}
            onStreamingChange={handleLiveStreamingChange}
            ddtDb={ddtDb}
            ddtCandidates={ddtCandidates}
            ddtLoading={ddtLoading}
            onSelectDdtFile={handleSelectDdtFile}
            onImportDdtXml={handleImportDdtXml}
          />
        </div>
      </div>
      )}

      {/* ECU Identification Modal */}
      {idModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={() => setIdModalOpen(false)}
        >
          <div
            className="flex max-h-[82vh] w-full max-w-2xl flex-col rounded-2xl border border-renault-border bg-renault-panel shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-renault-border bg-renault-card px-4 py-3">
              <div className="flex items-center gap-2">
                <Database className="h-4 w-4 text-renault-gold" />
                <div>
                  <h3 className="text-sm font-bold text-white">Identificación ECU</h3>
                  <p className="font-mono text-[11px] text-slate-400">
                    {ecu.displayName} · TX {ecu.txId} / RX {ecu.rxId}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setIdModalOpen(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-slate-900/90 text-[10px] uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="px-4 py-2">DID</th>
                    <th className="px-4 py-2">Parámetro</th>
                    <th className="px-4 py-2">Valor</th>
                    <th className="px-4 py-2 text-right">Hex</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-renault-border/40">
                  {didRows.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="px-4 py-8 text-center text-slate-500">
                        Sin datos de identificación leídos. Pulse &quot;Leer ECU&quot;.
                      </td>
                    </tr>
                  ) : (
                    didRows.map((row) => (
                      <tr key={row.did} className="hover:bg-slate-800/35">
                        <td className="px-4 py-2 font-mono text-[11px] text-amber-300">
                          {row.did}
                        </td>
                        <td className="px-4 py-2 text-slate-200">{row.name}</td>
                        <td
                          className={`px-4 py-2 font-mono text-xs ${
                            row.decoded === 'No disponible'
                              ? 'text-slate-500'
                              : 'text-white font-semibold'
                          }`}
                        >
                          {row.decoded}
                        </td>
                        <td className="px-4 py-2 text-right">
                          <button
                            onClick={() => {
                              setIdModalOpen(false);
                              onInspectHex(
                                `DID 0x${row.did} — ${row.name}`,
                                row.rawHex,
                                ecu.displayName
                              );
                            }}
                            disabled={row.rawHex === '--'}
                            className="inline-flex items-center gap-1 rounded border border-renault-border bg-slate-800/80 px-2 py-0.5 text-[10px] text-slate-300 hover:border-renault-gold/60 disabled:opacity-25"
                          >
                            <Binary className="h-3 w-3" />
                            Ver
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Freeze Frame / Extended Data Context Modal */}
      {ffModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
          onClick={() => setFfModal(null)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-xl flex-col rounded-2xl border border-renault-border bg-renault-panel shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-renault-border bg-renault-card px-4 py-3">
              <div className="flex items-center gap-2">
                <Camera className="h-4 w-4 text-renault-gold" />
                <div>
                  <h3 className="text-sm font-bold text-white">
                    Cuadro Congelado — {ffModal.dtc.code}-{ffModal.dtc.ftbHex}
                  </h3>
                  <p className="font-mono text-[11px] text-slate-400">
                    {ecu.displayName} · DTC Raw {ffModal.dtc.rawHex}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setFfModal(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {ffModal.loading ? (
                <div className="flex items-center justify-center gap-2 py-8 text-xs text-slate-300">
                  <Loader2 className="h-4 w-4 animate-spin text-renault-gold" />
                  Consultando 19 04 / 19 06 / OBD Modo 02...
                </div>
              ) : ffModal.error ? (
                <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
                  {ffModal.error}
                </div>
              ) : ffModal.report ? (
                <>
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="rounded-full border border-renault-border bg-slate-800 px-2.5 py-0.5 font-mono text-slate-300">
                      Fuente: {ffModal.report.source}
                    </span>
                    {ffModal.report.occurrenceCounter !== undefined && (
                      <span className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 font-mono text-amber-200">
                        Ocurrencias: {ffModal.report.occurrenceCounter}
                      </span>
                    )}
                    {ffModal.report.agingCounter !== undefined && (
                      <span className="rounded-full border border-sky-500/40 bg-sky-500/15 px-2.5 py-0.5 font-mono text-sky-200">
                        Aging: {ffModal.report.agingCounter}
                      </span>
                    )}
                  </div>

                  {ffModal.report.fields.length === 0 ? (
                    <div className="rounded-lg border border-slate-700 bg-slate-900/60 p-4 text-center text-xs text-slate-400">
                      La ECU no devolvió cuadro congelado para este código de falla.
                    </div>
                  ) : (
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-renault-border text-[10px] uppercase text-slate-400">
                        <tr>
                          <th className="py-1.5 pr-2">ID</th>
                          <th className="py-1.5 pr-2">Parámetro</th>
                          <th className="py-1.5 pr-2">Valor</th>
                          <th className="py-1.5 text-right">Hex</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-renault-border/40">
                        {ffModal.report.fields.map((f, i) => (
                          <tr key={`${f.did}-${i}`}>
                            <td className="py-1.5 pr-2 font-mono text-[10px] text-amber-300">{f.did}</td>
                            <td className="py-1.5 pr-2 text-slate-200">{f.label}</td>
                            <td className="py-1.5 pr-2 font-mono font-bold text-white">{f.value}</td>
                            <td className="py-1.5 text-right font-mono text-[10px] text-slate-400">{f.rawHex}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}

                  {(ffModal.report.snapshotRawHex || ffModal.report.extendedDataRawHex) && (
                    <div className="rounded-lg border border-renault-border bg-[#0A0F18] p-2.5 font-mono text-[10px] text-slate-400 space-y-1 break-all">
                      {ffModal.report.snapshotRawHex && (
                        <div>
                          <span className="text-slate-300">19 04 Raw:</span> {ffModal.report.snapshotRawHex}
                        </div>
                      )}
                      {ffModal.report.extendedDataRawHex && (
                        <div>
                          <span className="text-slate-300">19 06 Raw:</span> {ffModal.report.extendedDataRawHex}
                        </div>
                      )}
                    </div>
                  )}
                </>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
