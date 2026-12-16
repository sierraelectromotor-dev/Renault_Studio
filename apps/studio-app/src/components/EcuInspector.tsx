import React from 'react';
import {
  AlertOctagon,
  Binary,
  CheckCircle2,
  Database,
  Eraser,
  Power,
  RefreshCw,
  Shield,
  X,
} from 'lucide-react';
import {
  decodeDidValue,
  extractValidVinFromHex,
  parseDdt2000EcuXml,
  UdsResetType,
  UdsSession,
  type DdtEcuDatabase,
  type DdtMatchCandidate,
  type DecodedDtc,
  type EcuDefinition,
  type UdsEngine,
} from '@renault-studio/core-uds';
import { LiveDataPanel } from './LiveDataPanel';
import { loadDdtEcuDatabase, matchDdtEcuFiles } from '../services/ddt_client';

interface EcuInspectorProps {
  ecu: EcuDefinition;
  uds: UdsEngine | null;
  connected: boolean;
  busBusy?: boolean;
  modelCode?: string;
  onInspectHex: (title: string, hex: string, subtitle?: string) => void;
  onDtcCountUpdate: (ecuId: string, dtcCount: number) => void;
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
}) => {
  const [loading, setLoading] = React.useState(false);
  const [dtcs, setDtcs] = React.useState<DecodedDtc[]>([]);
  const [didRows, setDidRows] = React.useState<DidLiveRow[]>([]);
  const [sessionLabel, setSessionLabel] = React.useState('Default (01)');
  const [busMode, setBusMode] = React.useState<'can500' | 'kwp2000'>('can500');
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const liveStreamingRef = React.useRef(false);
  const [pauseLiveSignal, setPauseLiveSignal] = React.useState(0);
  const [idModalOpen, setIdModalOpen] = React.useState(false);

  // Native Renault DDT2000 database state (auto-matched from C:\DDT2000data or imported .xml)
  const [ddtDb, setDdtDb] = React.useState<DdtEcuDatabase | null>(null);
  const [ddtCandidates, setDdtCandidates] = React.useState<DdtMatchCandidate[]>([]);
  const [ddtLoading, setDdtLoading] = React.useState(false);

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
    try {
      await selectTargetChannel();
      if (activeReadIdRef.current !== myReadId) return;
      setSessionLabel('Default (01)');

      let dtcReadError: string | null = null;
      const foundDtcs = await uds.readDtcByStatusMask(0xff).catch((err) => {
        dtcReadError = err instanceof Error ? err.message : String(err);
        return [];
      });
      if (activeReadIdRef.current !== myReadId) return;
      setDtcs(foundDtcs);
      if (!dtcReadError) {
        onDtcCountUpdateRef.current(ecu.id, foundDtcs.length);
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
        setDdtDb(null);
        setDdtCandidates([]);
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
        });
        if (activeReadIdRef.current !== myReadId) return;
        setDdtCandidates(matchRes.matches);
        if (matchRes.matches.length > 0) {
          const loaded = await loadDdtEcuDatabase(matchRes.matches[0].entry.fileName);
          if (activeReadIdRef.current === myReadId && loaded) {
            setDdtDb(loaded);
          }
        } else {
          setDdtDb(null);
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
    setDdtDb(parsed);
  }, []);

  React.useEffect(() => {
    if (connected && !busBusy) {
      readEcuFull();
    } else if (!connected) {
      activeReadIdRef.current++;
      setDtcs([]);
      setDidRows([]);
      setDdtDb(null);
      setDdtCandidates([]);
      setErrorMsg(null);
    }
    return () => {
      activeReadIdRef.current++;
    };
  }, [connected, busBusy, ecu.id, busMode, readEcuFull]);

  const handleClearDtcs = async () => {
    if (!uds || !connected || busBusy) return;
    await pauseLiveIfNeeded();
    setLoading(true);
    setErrorMsg(null);
    try {
      await selectTargetChannel();

      // Open Renault Diagnostic Session (10 C0, fallback 10 03) before 14 FF FF FF
      try {
        await uds.diagnosticSessionControl(UdsSession.RenaultSupplier);
        setSessionLabel('Renault (C0)');
      } catch {
        try {
          await uds.diagnosticSessionControl(UdsSession.ExtendedDiagnostic);
          setSessionLabel('Extendida (03)');
        } catch {
          // Continue in current session
        }
      }

      try {
        await uds.clearDiagnosticInformation('FFFFFF');
      } catch (clearErr) {
        // Fallback for Engine ECM (7E0): try standard OBD-II Mode 04 clear
        if (ecu.txId.toUpperCase() === '7E0') {
          try {
            await uds.sendService('04', 3500, 1);
          } catch {
            throw clearErr;
          }
        } else {
          throw clearErr;
        }
      }

      const remaining = await uds.readDtcByStatusMask(0xff).catch(() => []);
      setDtcs(remaining);
      onDtcCountUpdate(ecu.id, remaining.length);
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
  const partRow = didRows.find((r) => r.did === 'F187' && r.decoded !== 'No disponible');
  const supplierRow = didRows.find((r) => r.did === 'F18A' && r.decoded !== 'No disponible');

  return (
    <div className="space-y-4">
      {/* Compact ECU Header */}
      <div className="rounded-xl border border-renault-border bg-renault-panel p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-white truncate">{ecu.displayName}</h2>
              <span className="rounded bg-slate-800 border border-slate-700 px-2 py-0.5 font-mono text-[11px] text-amber-300">
                {ecu.txId} / {ecu.rxId}
              </span>
              <span className="text-[11px] text-slate-400">Sesión: {sessionLabel}</span>
            </div>

            {/* Identification button right under ECU name */}
            <div>
              <button
                type="button"
                onClick={() => setIdModalOpen(true)}
                disabled={!connected && didRows.length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg border border-renault-border bg-renault-card px-2.5 py-1 text-xs font-medium text-slate-200 hover:border-renault-gold/60 transition disabled:opacity-40"
              >
                <Database className="h-3.5 w-3.5 text-renault-gold" />
                <span>Identificación ECU</span>
                {(partRow || supplierRow) && (
                  <span className="font-mono text-[10px] text-slate-400">
                    · {[partRow?.decoded, supplierRow?.decoded].filter(Boolean).join(' · ')}
                  </span>
                )}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {supportsKLine && (
              <div className="inline-flex rounded-lg border border-renault-border bg-renault-slate p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setBusMode('can500')}
                  className={`rounded px-2 py-1 font-mono font-semibold transition ${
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
                  className={`rounded px-2 py-1 font-mono font-semibold transition ${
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
              className="inline-flex items-center gap-1.5 rounded-lg bg-renault-gold px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-yellow-300 disabled:opacity-40"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Leer ECU
            </button>
            <button
              onClick={() => handleSwitchSession(UdsSession.ExtendedDiagnostic, 'Extendida (03)')}
              disabled={controlsDisabled}
              title="Sesión Extendida UDS (10 03)"
              className="inline-flex items-center gap-1 rounded-lg border border-renault-border bg-renault-card px-2.5 py-1.5 text-xs text-slate-200 hover:border-renault-gold/60 disabled:opacity-40"
            >
              <Shield className="h-3.5 w-3.5 text-sky-400" />
              10 03
            </button>
            <button
              onClick={() => handleSwitchSession(UdsSession.RenaultSupplier, 'Renault (C0)')}
              disabled={controlsDisabled}
              title="Sesión Diagnóstico Renault (10 C0)"
              className="inline-flex items-center gap-1 rounded-lg border border-renault-border bg-renault-card px-2.5 py-1.5 text-xs text-slate-200 hover:border-renault-gold/60 disabled:opacity-40"
            >
              <Shield className="h-3.5 w-3.5 text-amber-400" />
              10 C0
            </button>
            <button
              onClick={handleEcuReset}
              disabled={controlsDisabled}
              title="Reiniciar ECU (11 01)"
              className="inline-flex items-center gap-1 rounded-lg border border-renault-border bg-renault-card px-2.5 py-1.5 text-xs text-slate-200 hover:border-rose-400/60 disabled:opacity-40"
            >
              <Power className="h-3.5 w-3.5 text-rose-400" />
              Reset
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="mt-3 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}
      </div>

      {/* Side-by-side Workshop Split: Full-Height DTCs (Left) & Live Data List/Graph (Right) */}
      <div className="grid gap-4 xl:grid-cols-12 items-start">
        {/* Left Column: 100% dedicated to Trouble Codes (DTC) */}
        <div className="xl:col-span-5">
          <div className="rounded-xl border border-renault-border bg-renault-panel overflow-hidden">
            <div className="flex items-center justify-between border-b border-renault-border bg-renault-card/50 px-4 py-2.5">
              <div className="flex items-center gap-2">
                <AlertOctagon className="h-4 w-4 text-rose-400" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-200">
                  Códigos de Falla (DTC)
                </h3>
                <span className="rounded-full bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                  {dtcs.length}
                </span>
              </div>
              <button
                onClick={handleClearDtcs}
                disabled={controlsDisabled || dtcs.length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-2.5 py-1 text-xs font-semibold text-rose-200 hover:bg-rose-500/25 disabled:opacity-40"
              >
                <Eraser className="h-3.5 w-3.5" />
                Borrar
              </button>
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
                <div className="space-y-1.5 max-h-[540px] overflow-y-auto pr-1">
                  {dtcs.map((d) => {
                    const deviceDesc =
                      ddtDb?.dtcDevices[d.code] ?? ddtDb?.dtcDevices[d.rawHex.slice(0, 4)];
                    const failureDesc = ddtDb?.dtcFailureTypes[d.ftbHex];
                    return (
                      <div
                        key={`${d.rawHex}-${d.code}`}
                        className="rounded-lg border border-rose-500/25 bg-rose-500/5 px-3 py-2"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-bold text-white">
                              {d.code}-{d.ftbHex}
                            </span>
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                d.stateLabel === 'ACTIVO'
                                  ? 'bg-rose-500/30 text-rose-200'
                                  : 'bg-amber-500/20 text-amber-200'
                              }`}
                            >
                              {d.stateLabel}
                            </span>
                          </div>
                          <span className="font-mono text-[10px] text-slate-500">
                            0x{d.status.rawByte.toString(16).toUpperCase().padStart(2, '0')}
                          </span>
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
        <div className="xl:col-span-7">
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
    </div>
  );
};
