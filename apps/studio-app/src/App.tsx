import React from 'react';
import { Car, Cpu, RefreshCw, Sparkles, Terminal } from 'lucide-react';
import {
  BackupManager,
  BenchSimulatorTransport,
  NetworkScanner,
  RENAULT_DACIA_DB,
  StnDriver,
  UdsEngine,
  type AdapterInfo,
  type BenchVehicleProfile,
  type DecodedVin,
  type EcuBackupRecord,
  type EcuDefinition,
  type IOBDTransport,
  type NetworkSweepProgress,
  type SweepMode,
  type TransportKind,
  type UdsLogEntry,
  type VehicleDetectionResult,
} from '@renault-studio/core-uds';
import {
  WindowsWebSerialTransport,
  isWebSerialSupported,
} from './transports/windows_webserial';
import { AndroidCapacitorTransport, isAndroidCapacitorRuntime } from './transports/android_capacitor';
import { PlatformBackupStorage } from './storage/platform_backup';
import { TopBar } from './components/TopBar';
import { EcuTree, type EcuScanStatus } from './components/EcuTree';
import { EcuInspector } from './components/EcuInspector';
import { WizardsPanel } from './components/WizardsPanel';
import { UdsConsole } from './components/UdsConsole';
import { HexViewer } from './components/HexViewer';
import { BackupModal } from './components/BackupModal';

type MainWorkspaceTab = 'inspector' | 'wizards' | 'console';

function selectPreferredEcmForModel(modelCode: string | null): EcuDefinition | null {
  if (modelCode === 'X62') {
    return RENAULT_DACIA_DB.ecus.find((e) => e.id === 'Injection_Master3_M9T') ?? null;
  }
  if (modelCode === 'X70') {
    return RENAULT_DACIA_DB.ecus.find((e) => e.id === 'Injection_EDC16C36_Master2') ?? null;
  }
  if (modelCode) {
    return RENAULT_DACIA_DB.ecus.find((e) => e.txId === '7E0' && e.models.includes(modelCode)) ?? null;
  }
  return null;
}

function formatProtocolBadge(result: VehicleDetectionResult): string {
  if (result.detectedViaProtocol === 'KWP2000_KLINE') return 'K-Line KWP2000';
  switch (result.vinMethod) {
    case 'UDS_22F190':
      return 'CAN 500k · UDS';
    case 'KWP_2181':
      return 'CAN 500k · KWP 21 81';
    case 'OBD2_0902':
      return 'CAN 500k · OBD-II 09 02';
    case 'OBD2_BROADCAST_7DF':
      return 'CAN 500k · OBD-II 7DF';
    default:
      return result.detectedViaProtocol === 'CAN_500K' ? 'CAN 500k' : 'Sin respuesta';
  }
}

export default function App() {
  const [transportKind, setTransportKind] = React.useState<TransportKind>(() => {
    if (isAndroidCapacitorRuntime()) return 'android-bluetooth';
    if (isWebSerialSupported()) return 'web-serial';
    return 'simulator';
  });
  const [simProfile, setSimProfile] = React.useState<BenchVehicleProfile>('master3_m9t');
  const [connected, setConnected] = React.useState(false);
  const [connecting, setConnecting] = React.useState(false);
  const [connectionError, setConnectionError] = React.useState<string | null>(null);

  const [adapterInfo, setAdapterInfo] = React.useState<AdapterInfo | null>(null);
  const [batteryVoltage, setBatteryVoltage] = React.useState<number | null>(null);
  const [decodedVin, setDecodedVin] = React.useState<DecodedVin | null>(null);

  const [selectedModel, setSelectedModel] = React.useState<string>('ALL');
  const [discoveredEcus, setDiscoveredEcus] = React.useState<EcuDefinition[]>([]);
  const [selectedEcu, setSelectedEcu] = React.useState<EcuDefinition>(RENAULT_DACIA_DB.ecus[0]);
  const [scanMap, setScanMap] = React.useState<Record<string, EcuScanStatus>>({});
  const [scanningBus, setScanningBus] = React.useState(false);
  const [sweepMode, setSweepMode] = React.useState<SweepMode>('renault_standard');
  const [sweepProgress, setSweepProgress] = React.useState<NetworkSweepProgress | null>(null);
  const [detectedVehicle, setDetectedVehicle] = React.useState<VehicleDetectionResult | null>(null);

  const [mainTab, setMainTab] = React.useState<MainWorkspaceTab>('inspector');
  const [udsLogs, setUdsLogs] = React.useState<UdsLogEntry[]>([]);
  const [hexView, setHexView] = React.useState<{
    title: string;
    hex: string;
    subtitle?: string;
  }>({
    title: 'Visor Hexadecimal',
    hex: '',
    subtitle: 'Seleccione un DID, trama UDS o respaldo .bin para inspeccionarlo',
  });

  const [backups, setBackups] = React.useState<EcuBackupRecord[]>([]);
  const [backupsOpen, setBackupsOpen] = React.useState(false);

  const storageRef = React.useRef<PlatformBackupStorage>(new PlatformBackupStorage());
  const backupManagerRef = React.useRef<BackupManager>(new BackupManager(storageRef.current));
  const transportRef = React.useRef<IOBDTransport | null>(null);
  const driverRef = React.useRef<StnDriver | null>(null);
  const udsRef = React.useRef<UdsEngine | null>(null);
  const scannerRef = React.useRef<NetworkScanner | null>(null);

  const allEcus = React.useMemo(() => {
    const baseIds = new Set(RENAULT_DACIA_DB.ecus.map((e) => e.id));
    const extras = discoveredEcus.filter((d) => !baseIds.has(d.id));
    return [...RENAULT_DACIA_DB.ecus, ...extras];
  }, [discoveredEcus]);

  const refreshBackups = React.useCallback(async () => {
    const list = await backupManagerRef.current.listBackups();
    setBackups(list);
  }, []);

  React.useEffect(() => {
    refreshBackups();
  }, [refreshBackups]);

  const handleInspectHex = React.useCallback((title: string, hex: string, subtitle?: string) => {
    setHexView({ title, hex, subtitle });
    setMainTab('console');
  }, []);

  const handleDtcCountUpdate = React.useCallback((ecuId: string, count: number) => {
    setScanMap((prev) => {
      const existing = prev[ecuId];
      if (existing && existing.scanned && existing.online && existing.dtcCount === count) {
        return prev;
      }
      return {
        ...prev,
        [ecuId]: {
          ...(existing ?? { scanned: true, online: true }),
          scanned: true,
          online: true,
          dtcCount: count,
        },
      };
    });
  }, []);

  const applyDetectedVehicle = React.useCallback((result: VehicleDetectionResult) => {
    setDetectedVehicle(result);
    if (result.decodedVin) {
      setDecodedVin(result.decodedVin);
    }
    let matchedEcu: EcuDefinition | null = null;
    if (result.detectedModelCode) {
      setSelectedModel(result.detectedModelCode);
      matchedEcu = selectPreferredEcmForModel(result.detectedModelCode);
    }
    if (!matchedEcu && result.sourceEcuTxId) {
      const tx = result.sourceEcuTxId === '7DF' || result.sourceEcuTxId === 'KWP:7A'
        ? '7E0'
        : result.sourceEcuTxId;
      matchedEcu = RENAULT_DACIA_DB.ecus.find((e) => e.txId === tx) ?? null;
    }
    if (matchedEcu) {
      setSelectedEcu(matchedEcu);
      if (result.detectedViaProtocol) {
        setScanMap((prev) => ({
          ...prev,
          [matchedEcu!.id]: {
            ...(prev[matchedEcu!.id] ?? { scanned: true, online: true, dtcCount: 0 }),
            scanned: true,
            online: true,
            partNumber: result.ecmPartNumber ?? prev[matchedEcu!.id]?.partNumber,
            protocolUsed: result.detectedViaProtocol ?? undefined,
          },
        }));
      }
    }
  }, []);

  const runVehicleIdentification = React.useCallback(
    async (uds: UdsEngine) => {
      setScanningBus(true);
      const scanner = new NetworkScanner(uds);
      scannerRef.current = scanner;
      try {
        const result = await scanner.autoDetectVehicle(true, (p) => setSweepProgress(p));
        applyDetectedVehicle(result);
        setSweepProgress(null);
      } finally {
        setScanningBus(false);
      }
    },
    [applyDetectedVehicle]
  );

  const handleConnect = async () => {
    setConnecting(true);
    setConnectionError(null);
    try {
      let transport: IOBDTransport;
      if (transportKind === 'simulator') {
        transport = new BenchSimulatorTransport({
          profile: simProfile,
          batteryVoltage: 12.6,
          latencyMs: 25,
        });
      } else if (transportKind === 'web-serial') {
        transport = new WindowsWebSerialTransport();
      } else if (transportKind === 'android-bluetooth') {
        transport = new AndroidCapacitorTransport('bluetooth');
      } else {
        transport = new AndroidCapacitorTransport('usb');
      }

      await transport.connect({ baudRate: 115200 });
      const driver = new StnDriver(transport);
      const info = await driver.initialize();
      const uds = new UdsEngine(driver);

      uds.onLog((entry) => {
        setUdsLogs((prev) => [...prev.slice(-249), entry]);
      });

      transportRef.current = transport;
      driverRef.current = driver;
      udsRef.current = uds;

      setAdapterInfo(info);
      setBatteryVoltage(info.voltage);

      // Hold bus lock during initial auto-identification so EcuInspector doesn't collide on CAN
      setScanningBus(true);
      setConnected(true);
      setConnecting(false);

      await runVehicleIdentification(uds);
    } catch (err) {
      setConnectionError(err instanceof Error ? err.message : String(err));
      setConnected(false);
      setScanningBus(false);
      setConnecting(false);
    }
  };

  const handleDisconnect = async () => {
    try {
      scannerRef.current?.abort();
      udsRef.current?.stopKeepAlive();
      driverRef.current?.dispose();
      await transportRef.current?.disconnect();
    } finally {
      transportRef.current = null;
      driverRef.current = null;
      udsRef.current = null;
      scannerRef.current = null;
      setConnected(false);
      setScanningBus(false);
      setAdapterInfo(null);
      setBatteryVoltage(null);
      setDecodedVin(null);
      setDetectedVehicle(null);
      setDiscoveredEcus([]);
      setSweepProgress(null);
      setScanMap({});
    }
  };

  const handleRefreshVoltage = async () => {
    if (!driverRef.current || !connected || scanningBus) return;
    try {
      const v = await driverRef.current.readBatteryVoltage();
      setBatteryVoltage(v);
    } catch (err) {
      setConnectionError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAutoDetectVehicle = async () => {
    if (!udsRef.current || !connected || scanningBus) return;
    setConnectionError(null);
    try {
      await runVehicleIdentification(udsRef.current);
    } catch (err) {
      setConnectionError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleScanFullNetwork = async () => {
    if (!udsRef.current || !connected) return;
    setScanningBus(true);
    setConnectionError(null);
    const scanner = new NetworkScanner(udsRef.current);
    scannerRef.current = scanner;

    const nextMap: Record<string, EcuScanStatus> = {};
    const dynamicFound: EcuDefinition[] = [];

    try {
      const result = await scanner.scanFullNetwork(
        { mode: sweepMode, allowKLineFallback: true },
        (progress) => {
          setSweepProgress(progress);
          if (progress.lastDiscovered) {
            const mod = progress.lastDiscovered;
            if (mod.isDynamicDiscovery) {
              dynamicFound.push(mod.ecuDefinition);
              setDiscoveredEcus([...dynamicFound]);
            }
            nextMap[mod.ecuDefinition.id] = {
              scanned: true,
              online: true,
              dtcCount: mod.dtcCount,
              partNumber: mod.partNumber,
              isDynamicDiscovery: mod.isDynamicDiscovery,
              protocolUsed: mod.protocolUsed,
            };
            setScanMap({ ...nextMap });
          }
        }
      );

      const finalMap: Record<string, EcuScanStatus> = {};
      const finalDynamic: EcuDefinition[] = [];
      for (const mod of result.discovered) {
        if (mod.isDynamicDiscovery) {
          finalDynamic.push(mod.ecuDefinition);
        }
        finalMap[mod.ecuDefinition.id] = {
          scanned: true,
          online: true,
          dtcCount: mod.dtcCount,
          partNumber: mod.partNumber,
          isDynamicDiscovery: mod.isDynamicDiscovery,
          protocolUsed: mod.protocolUsed,
        };
      }
      setDiscoveredEcus(finalDynamic);
      setScanMap(finalMap);

      applyDetectedVehicle(result.vehicle);
      if (result.discovered.length > 0) {
        setSelectedEcu(result.discovered[0].ecuDefinition);
      }
      setSweepProgress(null);
    } catch (err) {
      setConnectionError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanningBus(false);
    }
  };

  const handleAbortScan = () => {
    scannerRef.current?.abort();
  };

  const handleSendManualUds = async (hexPayload: string) => {
    if (!udsRef.current || !connected || scanningBus) return;
    try {
      const resp = await udsRef.current.sendService(hexPayload);
      setHexView({
        title: `Respuesta UDS (${hexPayload})`,
        hex: resp,
        subtitle: `ECU: ${udsRef.current.getActiveEcu().name}`,
      });
    } catch {
      // Logged automatically in UdsConsole via onLog
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-renault-slate text-slate-100">
      <TopBar
        transportKind={transportKind}
        onTransportKindChange={setTransportKind}
        simProfile={simProfile}
        onSimProfileChange={setSimProfile}
        connected={connected}
        connecting={connecting}
        onConnect={handleConnect}
        onDisconnect={handleDisconnect}
        adapterInfo={adapterInfo}
        batteryVoltage={batteryVoltage}
        onRefreshVoltage={handleRefreshVoltage}
        backupCount={backups.length}
        onOpenBackups={() => setBackupsOpen(true)}
      />

      {connectionError && (
        <div className="border-b border-rose-500/40 bg-rose-500/15 px-4 py-2 text-xs text-rose-200">
          Error de conexión: {connectionError}
        </div>
      )}

      {/* Main Clean Layout */}
      <div className="flex-1 flex flex-col lg:flex-row min-h-0">
        <EcuTree
          ecus={allEcus}
          selectedEcuId={selectedEcu.id}
          onSelectEcu={(ecu) => {
            setSelectedEcu(ecu);
            setMainTab('inspector');
          }}
          scanMap={scanMap}
          scanningBus={scanningBus}
          connected={connected}
          sweepMode={sweepMode}
          onSweepModeChange={setSweepMode}
          sweepProgress={sweepProgress}
          onAutoDetectVehicle={handleAutoDetectVehicle}
          onScanFullNetwork={handleScanFullNetwork}
          onAbortScan={handleAbortScan}
          selectedModel={selectedModel}
          onModelChange={(modelCode) => {
            setSelectedModel(modelCode);
            const preferred = selectPreferredEcmForModel(modelCode === 'ALL' ? null : modelCode);
            if (preferred) setSelectedEcu(preferred);
          }}
          supportedModels={RENAULT_DACIA_DB.supportedVehicles}
        />

        <main className="flex-1 flex flex-col min-w-0 p-4 space-y-4 overflow-y-auto">
          {/* Compact Vehicle Identity Strip */}
          {connected && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-renault-border bg-renault-panel px-4 py-2.5">
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${
                    detectedVehicle?.detectedModelName || detectedVehicle?.vin
                      ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                      : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                  }`}
                >
                  <Car className="h-4 w-4" />
                </div>
                <div className="min-w-0 leading-tight">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-bold text-white truncate">
                      {scanningBus && !detectedVehicle
                        ? 'Identificando vehículo...'
                        : detectedVehicle?.detectedModelName ??
                          decodedVin?.inferredModelHint ??
                          (detectedVehicle?.vin ? 'Vehículo Renault / OBD-II' : 'Vehículo no identificado')}
                    </span>
                    {detectedVehicle?.detectedViaProtocol && (
                      <span className="rounded bg-slate-800 border border-slate-700 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                        {formatProtocolBadge(detectedVehicle)}
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                    {detectedVehicle?.vin ? (
                      <>
                        <span className="font-mono text-slate-200">{detectedVehicle.vin}</span>
                        {decodedVin?.manufacturer && <span>· {decodedVin.manufacturer}</span>}
                      </>
                    ) : scanningBus ? (
                      <span>Probando UDS 22 F190, KWP 21 81 y OBD-II 09 02...</span>
                    ) : (
                      <span>
                        Verifique contacto en ON (ignición) o pulse &quot;Re-identificar&quot; / &quot;Escanear Red&quot;.
                      </span>
                    )}
                    {detectedVehicle?.ecmPartNumber && (
                      <span className="font-mono text-slate-500">
                        · Ref: {detectedVehicle.ecmPartNumber}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <button
                onClick={handleAutoDetectVehicle}
                disabled={scanningBus}
                className="inline-flex items-center gap-1.5 rounded-lg border border-renault-border bg-renault-card px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:border-renault-gold/60 transition disabled:opacity-40"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${scanningBus ? 'animate-spin text-renault-gold' : ''}`} />
                Re-identificar
              </button>
            </div>
          )}

          {/* Clean 3-Tab Navigation */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-xl border border-renault-border bg-renault-panel p-1">
              <button
                onClick={() => setMainTab('inspector')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${
                  mainTab === 'inspector'
                    ? 'bg-renault-gold text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <Cpu className="h-3.5 w-3.5" />
                Códigos y Datos en Vivo
              </button>
              <button
                onClick={() => setMainTab('wizards')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${
                  mainTab === 'wizards'
                    ? 'bg-renault-gold text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" />
                Rutinas Especiales
              </button>
              <button
                onClick={() => setMainTab('console')}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-bold transition ${
                  mainTab === 'console'
                    ? 'bg-renault-gold text-slate-950'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <Terminal className="h-3.5 w-3.5" />
                Consola y Hex
                {udsLogs.length > 0 && (
                  <span
                    className={`rounded px-1.5 py-0.2 font-mono text-[10px] ${
                      mainTab === 'console'
                        ? 'bg-slate-950/20 text-slate-950'
                        : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {udsLogs.length}
                  </span>
                )}
              </button>
            </div>
          </div>

          {/* Focused Active View */}
          {mainTab === 'inspector' && (
            <EcuInspector
              ecu={selectedEcu}
              uds={udsRef.current}
              connected={connected}
              busBusy={scanningBus}
              modelCode={detectedVehicle?.detectedModelCode ?? selectedModel}
              onInspectHex={handleInspectHex}
              onDtcCountUpdate={handleDtcCountUpdate}
            />
          )}

          {mainTab === 'wizards' && (
            <WizardsPanel
              uds={udsRef.current}
              backupManager={backupManagerRef.current}
              connected={connected}
              onBackupsChanged={refreshBackups}
            />
          )}

          {mainTab === 'console' && (
            <div className="grid gap-4 xl:grid-cols-2">
              <UdsConsole
                logs={udsLogs}
                onClear={() => setUdsLogs([])}
                connected={connected}
                onSendManualUds={handleSendManualUds}
                onInspectHex={(title, hex, subtitle) => setHexView({ title, hex, subtitle })}
              />
              <HexViewer
                title={hexView.title}
                hexData={hexView.hex}
                subtitle={hexView.subtitle}
              />
            </div>
          )}
        </main>
      </div>

      <BackupModal
        open={backupsOpen}
        onClose={() => setBackupsOpen(false)}
        backups={backups}
        storage={storageRef.current}
        onInspectHex={handleInspectHex}
      />
    </div>
  );
}
