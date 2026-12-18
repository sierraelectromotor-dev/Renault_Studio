import React from 'react';
import { Car, Cpu, RefreshCw, Sparkles, Terminal } from 'lucide-react';
import {
  BackupManager,
  BenchSimulatorTransport,
  getSpecialRoutinesForEcu,
  NetworkScanner,
  RENAULT_DACIA_DB,
  StnDriver,
  UdsEngine,
  type AdapterInfo,
  type BenchVehicleProfile,
  type DecodedDtc,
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
import { WifiTcpTransport } from './transports/wifi_tcp';
import { PlatformBackupStorage } from './storage/platform_backup';
import { TopBar } from './components/TopBar';
import { EcuTree, type EcuScanStatus } from './components/EcuTree';
import { EcuInspector } from './components/EcuInspector';
import { WizardsPanel } from './components/WizardsPanel';
import { UdsConsole } from './components/UdsConsole';
import { HexViewer } from './components/HexViewer';
import { BackupModal } from './components/BackupModal';
import { BatteryTestModal } from './components/BatteryTestModal';
import { ReportModal } from './components/ReportModal';
import { lookupDtcDescriptions } from './services/ddt_client';
import {
  buildScanSnapshot,
  clearPreScanSnapshot,
  generateDiagnosticPdfReport,
  loadPreScanSnapshot,
  savePreScanSnapshot,
  type ScanSnapshotRecord,
} from './services/pdf_report';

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
  const [wifiHost, setWifiHost] = React.useState<string>('192.168.0.10');
  const [wifiPort, setWifiPort] = React.useState<number>(35000);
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
  const [batteryTestOpen, setBatteryTestOpen] = React.useState(false);
  const [globalDtcDict, setGlobalDtcDict] = React.useState<Record<string, string>>({});
  const [generatingReport, setGeneratingReport] = React.useState(false);
  const [reportModalOpen, setReportModalOpen] = React.useState(false);
  const [preScan, setPreScan] = React.useState<ScanSnapshotRecord | null>(null);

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

  // Ensure serial port and temporary STN fast baud are always released on unmount / HMR / reload
  React.useEffect(() => {
    const cleanup = () => {
      scannerRef.current?.abort();
      udsRef.current?.stopKeepAlive();
      driverRef.current?.dispose();
      transportRef.current?.disconnect().catch(() => undefined);
    };
    window.addEventListener('beforeunload', cleanup);
    return () => {
      window.removeEventListener('beforeunload', cleanup);
      cleanup();
    };
  }, []);

  const ecuRoutineCount = React.useMemo(
    () =>
      getSpecialRoutinesForEcu(selectedEcu.txId, {
        modelCode: detectedVehicle?.detectedModelCode ?? selectedModel,
        ecuId: selectedEcu.id,
        hardwareHint: detectedVehicle?.ecmPartNumber ?? undefined,
      }).length,
    [detectedVehicle?.detectedModelCode, detectedVehicle?.ecmPartNumber, selectedEcu.id, selectedEcu.txId, selectedModel]
  );

  const handleInspectHex = React.useCallback((title: string, hex: string, subtitle?: string) => {
    setHexView({ title, hex, subtitle });
    setMainTab('console');
  }, []);

  const handleDtcCountUpdate = React.useCallback(
    (ecuId: string, count: number, dtcs?: DecodedDtc[]) => {
      setScanMap((prev) => {
        const existing = prev[ecuId];
        if (
          existing &&
          existing.scanned &&
          existing.online &&
          existing.dtcCount === count &&
          !dtcs
        ) {
          return prev;
        }
        return {
          ...prev,
          [ecuId]: {
            ...(existing ?? { scanned: true, online: true }),
            scanned: true,
            online: true,
            dtcCount: count,
            dtcs: dtcs ?? existing?.dtcs,
          },
        };
      });
    },
    []
  );

  const handleDtcDictUpdate = React.useCallback((entries: Record<string, string>) => {
    setGlobalDtcDict((prev) => ({ ...prev, ...entries }));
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
    let transport: IOBDTransport | null = null;
    let driver: StnDriver | null = null;
    try {
      if (transportKind === 'simulator') {
        transport = new BenchSimulatorTransport({
          profile: simProfile,
          batteryVoltage: 12.6,
          latencyMs: 25,
        });
      } else if (transportKind === 'web-serial') {
        transport = new WindowsWebSerialTransport();
      } else if (transportKind === 'wifi-tcp') {
        transport = new WifiTcpTransport();
      } else if (transportKind === 'android-bluetooth') {
        transport = new AndroidCapacitorTransport('bluetooth');
      } else {
        transport = new AndroidCapacitorTransport('usb');
      }

      await transport.connect(
        transportKind === 'wifi-tcp'
          ? { host: wifiHost, port: wifiPort }
          : { baudRate: 115200 }
      );
      driver = new StnDriver(transport);
      const isUsbSerial = transportKind === 'web-serial' || transportKind === 'android-usb-otg';
      const info = await driver.initialize(isUsbSerial ? { enableFastBaud: true } : undefined);
      const uds = new UdsEngine(driver);

      uds.onLog((entry) => {
        setUdsLogs((prev) => [...prev.slice(-249), entry]);
      });

      transportRef.current = transport;
      driverRef.current = driver;
      udsRef.current = uds;

      setAdapterInfo(info);
      setBatteryVoltage(info.voltage);

      // Hold bus lock during initial full network scan so EcuInspector doesn't collide on CAN
      setScanningBus(true);
      setConnected(true);
      setConnecting(false);

      await runFullNetworkScan(uds);
    } catch (err) {
      // Never leak an open COM/USB/BT port if initialization (ATZ/baud probe/scan) throws
      await driver?.restoreDefaultBaudBeforeDisconnect().catch(() => undefined);
      driver?.dispose();
      await transport?.disconnect().catch(() => undefined);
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
      await driverRef.current?.restoreDefaultBaudBeforeDisconnect().catch(() => undefined);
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

  const runFullNetworkScan = React.useCallback(
    async (uds: UdsEngine) => {
      setScanningBus(true);
      setConnectionError(null);
      const scanner = new NetworkScanner(uds);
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
                dtcs: mod.dtcs,
                partNumber: mod.partNumber,
                supplier: mod.supplier,
                softwareVersion: mod.softwareVersion,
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
            dtcs: mod.dtcs,
            partNumber: mod.partNumber,
            supplier: mod.supplier,
            softwareVersion: mod.softwareVersion,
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
    },
    [applyDetectedVehicle, sweepMode]
  );

  const handleScanFullNetwork = async () => {
    if (!udsRef.current || !connected) return;
    await runFullNetworkScan(udsRef.current);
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

  const scannedModuleCount = React.useMemo(
    () => allEcus.filter((e) => scanMap[e.id]?.online).length,
    [allEcus, scanMap]
  );

  const currentVinKey = detectedVehicle?.vin ?? decodedVin?.vin ?? 'NO_VIN';

  const handleOpenReportModal = () => {
    if (scannedModuleCount === 0) return;
    setPreScan(loadPreScanSnapshot(currentVinKey));
    setReportModalOpen(true);
  };

  const handleSavePreScan = () => {
    const modelObj = RENAULT_DACIA_DB.supportedVehicles.find((v) => v.code === selectedModel);
    const snap = buildScanSnapshot(
      currentVinKey,
      detectedVehicle?.detectedModelName ?? modelObj?.name ?? selectedModel,
      allEcus,
      scanMap
    );
    savePreScanSnapshot(snap);
    setPreScan(snap);
  };

  const handleClearPreScan = () => {
    clearPreScanSnapshot(currentVinKey);
    setPreScan(null);
  };

  const handleGenerateReport = async (opts?: {
    workshopName: string;
    mileageKm: string;
    technicianNotes: string;
    includePreScan: boolean;
  }) => {
    if (scannedModuleCount === 0 || generatingReport) return;
    setGeneratingReport(true);
    try {
      const mergedDict = { ...globalDtcDict };
      const project = detectedVehicle?.detectedModelCode ?? selectedModel;
      const missingByTx = new Map<string, Set<string>>();
      for (const ecu of allEcus) {
        const st = scanMap[ecu.id];
        if (!st?.online || !st.dtcs) continue;
        for (const d of st.dtcs) {
          if (!mergedDict[d.code]) {
            const set = missingByTx.get(ecu.txId) ?? new Set<string>();
            set.add(d.code);
            missingByTx.set(ecu.txId, set);
          }
        }
      }
      for (const [txId, codesSet] of missingByTx.entries()) {
        const lookedUp = await lookupDtcDescriptions(Array.from(codesSet), txId, project);
        Object.assign(mergedDict, lookedUp);
      }
      if (Object.keys(mergedDict).length > Object.keys(globalDtcDict).length) {
        setGlobalDtcDict(mergedDict);
      }

      const modelObj = RENAULT_DACIA_DB.supportedVehicles.find((v) => v.code === selectedModel);
      generateDiagnosticPdfReport({
        ecus: allEcus,
        scanMap,
        detectedVehicle,
        decodedVin,
        selectedModelLabel: modelObj?.name ?? selectedModel,
        adapterInfo,
        batteryVoltage,
        dtcDictionary: mergedDict,
        workshopName: opts?.workshopName,
        mileageKm: opts?.mileageKm,
        technicianNotes: opts?.technicianNotes,
        preScanSnapshot: opts?.includePreScan ? preScan : null,
      });
      setReportModalOpen(false);
    } catch (err) {
      setConnectionError(err instanceof Error ? err.message : String(err));
    } finally {
      setGeneratingReport(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-renault-slate text-slate-100">
      <TopBar
        transportKind={transportKind}
        onTransportKindChange={setTransportKind}
        wifiHost={wifiHost}
        onWifiHostChange={setWifiHost}
        wifiPort={wifiPort}
        onWifiPortChange={setWifiPort}
        simProfile={simProfile}
        onSimProfileChange={setSimProfile}
        connected={connected}
        connecting={connecting}
        onConnect={handleConnect}
        onDisconnect={handleDisconnect}
        adapterInfo={adapterInfo}
        batteryVoltage={batteryVoltage}
        onRefreshVoltage={handleRefreshVoltage}
        onOpenBatteryTest={() => setBatteryTestOpen(true)}
        backupCount={backups.length}
        onOpenBackups={() => setBackupsOpen(true)}
        canGenerateReport={scannedModuleCount > 0}
        generatingReport={generatingReport}
        onGenerateReport={handleOpenReportModal}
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

        <main className="flex-1 flex flex-col min-w-0 p-3 space-y-2.5 overflow-y-auto">
          {/* Compact Single-Row Navigation + Vehicle Pill */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-xl border border-renault-border bg-renault-panel p-0.5">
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
                <span
                  className={`rounded px-1.5 py-0.2 font-mono text-[10px] ${
                    mainTab === 'wizards'
                      ? 'bg-slate-950/20 text-slate-950'
                      : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  {ecuRoutineCount}
                </span>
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

            {connected && (
              <div className="flex flex-wrap items-center gap-1.5">
                <div
                  title={[
                    detectedVehicle?.detectedModelName ?? decodedVin?.inferredModelHint ?? 'Vehículo no identificado',
                    detectedVehicle?.vin ? `VIN: ${detectedVehicle.vin}` : null,
                    detectedVehicle?.ecmPartNumber ? `Ref: ${detectedVehicle.ecmPartNumber}` : null,
                    detectedVehicle?.detectedViaProtocol ? formatProtocolBadge(detectedVehicle) : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs ${
                    detectedVehicle?.detectedModelName || detectedVehicle?.vin
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                      : 'border-amber-500/30 bg-amber-500/10 text-amber-200'
                  }`}
                >
                  <Car className="h-3.5 w-3.5 shrink-0" />
                  <span className="font-bold truncate max-w-[180px]">
                    {scanningBus && !detectedVehicle
                      ? 'Escaneando...'
                      : detectedVehicle?.detectedModelName ??
                        decodedVin?.inferredModelHint ??
                        (detectedVehicle?.vin ? 'Renault / OBD-II' : 'Sin identificar')}
                  </span>
                  {(detectedVehicle?.vin || detectedVehicle?.ecmPartNumber) && (
                    <span className="hidden md:inline font-mono text-[10px] text-slate-300/90">
                      · {detectedVehicle.vin ?? detectedVehicle.ecmPartNumber}
                    </span>
                  )}
                </div>

                <button
                  onClick={handleAutoDetectVehicle}
                  disabled={scanningBus}
                  title="Re-identificar VIN y modelo del vehículo"
                  className="inline-flex items-center gap-1 rounded-lg border border-renault-border bg-renault-card px-2 py-1 text-[11px] font-medium text-slate-200 hover:border-renault-gold/60 transition disabled:opacity-40"
                >
                  <RefreshCw className={`h-3 w-3 ${scanningBus ? 'animate-spin text-renault-gold' : ''}`} />
                  <span className="hidden sm:inline">Re-identificar</span>
                </button>
              </div>
            )}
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
              onDtcDictUpdate={handleDtcDictUpdate}
            />
          )}

          {mainTab === 'wizards' && (
            <WizardsPanel
              selectedEcu={selectedEcu}
              modelCode={detectedVehicle?.detectedModelCode ?? selectedModel}
              hardwareHint={detectedVehicle?.ecmPartNumber ?? undefined}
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
        uds={udsRef.current}
        backupManager={backupManagerRef.current}
        connected={connected}
        onBackupsChanged={refreshBackups}
        onInspectHex={handleInspectHex}
      />

      <BatteryTestModal
        open={batteryTestOpen}
        onClose={() => setBatteryTestOpen(false)}
        driver={driverRef.current}
        connected={connected}
        busBusy={scanningBus}
        onVoltageSample={setBatteryVoltage}
      />

      <ReportModal
        open={reportModalOpen}
        onClose={() => setReportModalOpen(false)}
        vin={currentVinKey === 'NO_VIN' ? '' : currentVinKey}
        modelLabel={
          detectedVehicle?.detectedModelName ??
          RENAULT_DACIA_DB.supportedVehicles.find((v) => v.code === selectedModel)?.name ??
          selectedModel
        }
        preScan={preScan}
        generating={generatingReport}
        onSavePreScan={handleSavePreScan}
        onClearPreScan={handleClearPreScan}
        onGenerate={handleGenerateReport}
      />
    </div>
  );
}
