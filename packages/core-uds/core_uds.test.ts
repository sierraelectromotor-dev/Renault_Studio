import { describe, it, expect, beforeEach } from 'vitest';
import {
  BenchSimulatorTransport,
  StnDriver,
  UdsEngine,
  WmiRouter,
  BackupManager,
  InMemoryBackupStorage,
  EpsWizard,
  AirbagWizard,
  UchKeysWizard,
  InjectorsDpfWizard,
  ClusterUchWizard,
  UdsSession,
  UdsNegativeResponseError,
  validateImaCode,
  NetworkScanner,
  LiveDataReader,
  RENAULT_DACIA_DB,
  parseObd2SupportedPidMask,
  parseDdt2000EcuXml,
  decodeDdtParameterValue,
  matchDdtIndexEntries,
  parseDdt2000Header,
} from './index';

describe('Renault Studio v1.0 - Core UDS & Wizards', () => {
  let sim: BenchSimulatorTransport;
  let driver: StnDriver;
  let uds: UdsEngine;
  let backupStorage: InMemoryBackupStorage;
  let backupManager: BackupManager;

  beforeEach(async () => {
    sim = new BenchSimulatorTransport({
      vin: 'VF1HJD20161234567',
      batteryVoltage: 12.6,
      latencyMs: 0,
    });
    await sim.connect();
    driver = new StnDriver(sim);
    await driver.initialize();
    uds = new UdsEngine(driver);
    backupStorage = new InMemoryBackupStorage();
    backupManager = new BackupManager(backupStorage);
  });

  it('detects STN2120 / vLinker FS chipset and enables STCSEGR 1 + battery voltage AT RV', async () => {
    const info = driver.getAdapterInfo();
    expect(info).not.toBeNull();
    expect(info?.isStnChipset).toBe(true);
    expect(info?.isVlinker).toBe(true);
    expect(info?.stcsegrEnabled).toBe(true);
    expect(info?.voltage).toBe(12.6);
  });

  it('routes Renault/Dacia WMIs (VF1, 9FB, 8A1, UU1) and falls back for unknown WMIs', () => {
    const router = new WmiRouter();

    const vf1 = router.resolve('VF1HJD20161234567');
    expect(vf1.packageId).toBe('renault_dacia');
    expect(vf1.country).toBe('Francia');
    expect(vf1.inferredModelHint).toContain('Duster II');

    const sofasa = router.resolve('9FBHSD205JM045821');
    expect(sofasa.packageId).toBe('renault_dacia');
    expect(sofasa.manufacturer).toContain('Sofasa');

    const arg = router.resolve('8A1L52002KL998123');
    expect(arg.packageId).toBe('renault_dacia');
    expect(arg.country).toBe('Argentina');

    const dacia = router.resolve('UU1B5220456781234');
    expect(dacia.packageId).toBe('renault_dacia');
    expect(dacia.brand).toContain('Dacia');

    const generic = router.resolve('1HGCM82633A004352');
    expect(generic.packageId).toBe('generic_obd2');
  });

  it('reads VIN via UDS 22 F190 and decodes DTCs via 19 02 FF', async () => {
    await uds.selectEcu('7E0', '7E8', 'ECM');
    const vinRes = await uds.readDataByIdentifier('F190');
    expect(vinRes.ascii).toBe('VF1HJD20161234567');

    const dtcs = await uds.readDtcByStatusMask(0xff);
    expect(dtcs.length).toBe(2);
    expect(dtcs[0].code).toBe('P2002');
    expect(dtcs[0].stateLabel).toBe('ACTIVO');
  });

  it('throws typed UdsNegativeResponseError when writing in Default Session', async () => {
    await uds.selectEcu('743', '763', 'Cluster');
    await uds.diagnosticSessionControl(UdsSession.Default);
    await expect(uds.writeDataByIdentifier('0501', '00')).rejects.toThrow(UdsNegativeResponseError);
  });

  it('runs EPS Wizard: blocks on low voltage, creates mandatory backup, and virginizes EPS', async () => {
    const epsWizard = new EpsWizard(uds, backupManager);

    // Verify safety voltage block (< 12.2V)
    sim.setBatteryVoltage(11.5);
    await expect(epsWizard.runVirginizeAndClearImmo()).rejects.toThrow(/Voltaje de batería insuficiente/i);
    expect((await backupManager.listBackups()).length).toBe(0);

    // Restore safe voltage and execute
    sim.setBatteryVoltage(12.7);
    const result = await epsWizard.runVirginizeAndClearImmo();
    expect(result.success).toBe(true);
    expect(result.before.isVirgin).toBe(false);
    expect(result.after.isVirgin).toBe(true);
    expect(result.backup.ecuId).toBe('EPS_DAE_TRW_JTEKT');

    const bin = await backupManager.loadBackupBinary(result.backup.id);
    expect(bin).not.toBeNull();
    expect(bin!.length).toBeGreaterThan(6);
  });

  it('runs Airbag SRS Wizard: backs up, clears Crash Data & unlocks ECU, clears DTCs', async () => {
    const airbagWizard = new AirbagWizard(uds, backupManager);
    const result = await airbagWizard.runClearCrashData();
    expect(result.success).toBe(true);
    expect(result.before.crashDetected).toBe(true);
    expect(result.before.dtcs.length).toBe(2);
    expect(result.after.crashDetected).toBe(false);
    expect(result.after.isLocked).toBe(false);
    expect(result.after.dtcs.length).toBe(0);
    expect(result.backup.ecuId).toBe('Airbag_RC5_Continental');
  });

  it('runs UCH/HFM Keys Wizard: reads ISK, derives PIN, backs up, and learns new key', async () => {
    const uchWizard = new UchKeysWizard(uds, backupManager);
    const status = await uchWizard.readImmoStatus();
    expect(status.learnedKeyCount).toBe(2);
    expect(status.iskHex.length).toBe(24);
    expect(status.derivedPinHex.length).toBe(12);

    const learnRes = await uchWizard.runLearnTransponderKey();
    expect(learnRes.success).toBe(true);
    expect(learnRes.previousKeyCount).toBe(2);
    expect(learnRes.newKeyCount).toBe(3);
  });

  it('runs Injectors IMA/C2I Coding & Forced DPF Regeneration Wizard', async () => {
    expect(validateImaCode('A1B2C3').valid).toBe(true);
    expect(validateImaCode('IOQ123').valid).toBe(false);

    const injWizard = new InjectorsDpfWizard(uds, backupManager);
    const before = await injWizard.readInjectors();
    expect(before.injectors.length).toBe(4);

    const writeRes = await injWizard.writeInjectors([
      { cylinder: 1, did: '2101', code: 'Z9Y8X7' },
      { cylinder: 2, did: '2102', code: 'D4E5F6' },
      { cylinder: 3, did: '2103', code: '7G8H9J' },
      { cylinder: 4, did: '2104', code: 'K2M3N4' },
    ]);
    expect(writeRes.success).toBe(true);
    expect(writeRes.verified[0].code).toBe('Z9Y8X7');

    const dpfRes = await injWizard.runForcedDpfRegeneration(undefined, undefined, 5);
    expect(dpfRes.completed).toBe(true);
    expect(dpfRes.finalTelemetry.sootMassGrams).toBeLessThan(5);
  });

  it('runs Cluster & UCH Visual ON/OFF Coding Wizard with mandatory backups', async () => {
    const codingWizard = new ClusterUchWizard(uds, backupManager);
    const initial = await codingWizard.readAllCodingFeatures();
    expect(initial.length).toBe(12); // 6 Cluster + 6 UCH

    const applyRes = await codingWizard.applyCodingChanges([
      { ecuId: 'Cluster_TdB_X52_XJD', did: '0503', enabled: true }, // Enable TPMS
      { ecuId: 'UCH_T4_BCM', did: '0205', enabled: true }, // Enable Cornering fog lights
    ]);
    expect(applyRes.success).toBe(true);
    expect(applyRes.appliedCount).toBe(2);
    expect(applyRes.backups.length).toBe(2);

    const tpms = applyRes.updatedFeatures.find((f) => f.did === '0503');
    const cornering = applyRes.updatedFeatures.find((f) => f.did === '0205');
    expect(tpms?.enabled).toBe(true);
    expect(cornering?.enabled).toBe(true);
  });

  it('supports Renault Master II (X70) Bosch EDC16C36 on both CAN 500k and K-Line KWP2000 (ATSP5)', async () => {
    const router = new WmiRouter();
    const decoded = router.resolve('VF1FDC1H638904321');
    expect(decoded.packageId).toBe('renault_dacia');
    expect(decoded.inferredModelHint).toContain('Master II (X70');

    const masterSim = new BenchSimulatorTransport({
      profile: 'master2_edc16',
      batteryVoltage: 12.6,
      latencyMs: 0,
    });
    await masterSim.connect();
    const masterDriver = new StnDriver(masterSim);
    await masterDriver.initialize();
    const masterUds = new UdsEngine(masterDriver);

    // 1. Test over CAN 500kbps (EDC16C36 Phase 2/3)
    await masterUds.selectEcu('7E0', '7E8', 'Master II EDC16C36');
    expect((await masterUds.readDataByIdentifier('F187')).ascii).toBe('8200635663');
    expect((await masterUds.readDataByIdentifier('2101')).ascii).toBe('8A7H2K9'); // 7-char Bosch IMA
    expect((await masterUds.readDataByIdentifier('2110')).rawHex).toBe('01'); // Immo Coded
    const masterDtcs = await masterUds.readDtcByStatusMask(0xff);
    expect(masterDtcs.map((d) => d.code)).toContain('P0409');

    // 2. Test over K-Line KWP2000 Fast Init ATSP5 (EDC15C3 / EDC16C3 Phase 1/2)
    await masterUds.selectKwp2000Ecu('7A', 'Master II K-Line ECM');
    expect(masterDriver.getProtocolMode()).toBe('kwp2000_fast');
    expect((await masterUds.readDataByIdentifier('F190')).ascii).toBe('VF1FDC1H638904321');
    expect((await masterUds.readDataByIdentifier('F18A')).ascii).toBe('BOSCH EDC16C36');
  });

  it('auto-detects vehicle model and sweeps all CAN addresses discovering dynamic ECUs', async () => {
    const scanner = new NetworkScanner(uds);
    const detected = await scanner.autoDetectVehicle();
    expect(detected.vin).toBe('VF1HJD20161234567');
    expect(detected.detectedModelCode).toBe('XJD');
    expect(detected.detectedModelName).toContain('Duster II');

    const sweep = await scanner.scanFullNetwork({ mode: 'renault_standard' });
    expect(sweep.aborted).toBe(false);
    expect(sweep.scannedCount).toBeGreaterThanOrEqual(18);
    // 6 standard ECUs + 3 dynamically discovered modules (746 UPC, 744 HVAC, 75A 4WD)
    expect(sweep.discovered.length).toBe(9);
    const dynamicIds = sweep.discovered.filter((d) => d.isDynamicDiscovery).map((d) => d.txId);
    expect(dynamicIds).toContain('746');
    expect(dynamicIds).toContain('744');
    expect(dynamicIds).toContain('75A');

    // Verify Master II X70 automatic detection during sweep
    const masterSim = new BenchSimulatorTransport({ profile: 'master2_edc16', latencyMs: 0 });
    await masterSim.connect();
    const masterDriver = new StnDriver(masterSim);
    await masterDriver.initialize();
    const masterScanner = new NetworkScanner(new UdsEngine(masterDriver));
    const masterSweep = await masterScanner.scanFullNetwork({ mode: 'renault_standard' });
    expect(masterSweep.vehicle.detectedModelCode).toBe('X70');
    expect(masterSweep.discovered.some((m) => m.ecuDefinition.id === 'Injection_EDC16C36_Master2')).toBe(true);
    expect(masterSweep.discovered.some((m) => m.txId === '746' && m.isDynamicDiscovery)).toBe(true);
  });

  it('identifies Renault Master III (X62) across VF1/93Y/VF6/VN1 VINs, KWP 21 81, OBD-II 09 02, and EDC17 hardware', async () => {
    const router = new WmiRouter();
    const master3Vins = [
      'VF1MA000154892103',
      '93YMAF4XEJJ123456',
      'VF1FVB00148123456',
      'VF1EV000151234567',
      'VF6MA000154111222',
      'VN1MA000154999888',
    ];
    for (const v of master3Vins) {
      const dec = router.resolve(v);
      expect(dec.packageId).toBe('renault_dacia');
      expect(dec.inferredModelHint).toContain('Master III (X62');
    }

    // Verify Master III bench profile auto-detection & full network scan
    const m3Sim = new BenchSimulatorTransport({ profile: 'master3_m9t', latencyMs: 0 });
    await m3Sim.connect();
    const m3Driver = new StnDriver(m3Sim);
    await m3Driver.initialize();
    const m3Uds = new UdsEngine(m3Driver);
    const m3Scanner = new NetworkScanner(m3Uds);

    const autoDet = await m3Scanner.autoDetectVehicle();
    expect(autoDet.vin).toBe('93YMAF4XEJJ123456');
    expect(autoDet.detectedModelCode).toBe('X62');
    expect(autoDet.detectedModelName).toContain('Master III');

    const m3Sweep = await m3Scanner.scanFullNetwork({ mode: 'renault_standard' });
    expect(m3Sweep.vehicle.detectedModelCode).toBe('X62');
    expect(m3Sweep.discovered.some((m) => m.ecuDefinition.id === 'Injection_Master3_M9T')).toBe(true);

    // Verify ISO-TP parser strips intermediate NRC 0x78 ResponsePending before real VIN multi-frame
    const vinAsciiHex = '3933594D41463458454A4A313233343536'; // 93YMAF4XEJJ123456
    const rawWithPending = [
      '7E8037F2278',
      `7E8101462F190${vinAsciiHex.slice(0, 6)}`,
      `7E821${vinAsciiHex.slice(6, 20)}`,
      `7E822${vinAsciiHex.slice(20, 34)}`,
    ].join('\r');
    const parsedPending = m3Driver.parseIsoTpResponse(rawWithPending, '7E8');
    expect(parsedPending.payloadHex).toBe(`62F190${vinAsciiHex}`);

    // Verify KWP 21 81 & OBD-II 09 02 fallback when 22 F190 is rejected with NRC 0x11
    const origSendRaw = m3Sim.sendRaw.bind(m3Sim);
    m3Sim.sendRaw = async (cmd: string, timeoutMs?: number) => {
      if (cmd.trim().toUpperCase() === '22F190') {
        return '7E8037F2211'; // Simulate EDC17C11 rejecting UDS 22 F190
      }
      return origSendRaw(cmd, timeoutMs);
    };
    const kwpFallbackDet = await m3Scanner.autoDetectVehicle();
    expect(kwpFallbackDet.vin).toBe('93YMAF4XEJJ123456');
    expect(kwpFallbackDet.vinMethod).toBe('KWP_2181');
    expect(kwpFallbackDet.detectedModelCode).toBe('X62');

    // Now simulate both 22 F190 and 21 81 rejected -> should fall back to OBD-II 09 02!
    m3Sim.sendRaw = async (cmd: string, timeoutMs?: number) => {
      const c = cmd.trim().toUpperCase();
      if (c === '22F190') return '7E8037F2211';
      if (c === '2181') return '7E8037F2111';
      return origSendRaw(cmd, timeoutMs);
    };
    const obd2FallbackDet = await m3Scanner.autoDetectVehicle();
    expect(obd2FallbackDet.vin).toBe('93YMAF4XEJJ123456');
    expect(obd2FallbackDet.vinMethod).toBe('OBD2_0902');
    expect(obd2FallbackDet.detectedModelCode).toBe('X62');

    // Real-world Renault Master III Bosch EDC17C42 (237106052R / 237102265R) quirk:
    // 22 F1 90 returns byte-reversed [2B CRC + 17B VIN], 22 F187/F18A/F195 return NRC 12, and 21 80 holds ASCII 6052R / 037 / 2265R!
    m3Sim.sendRaw = async (cmd: string, timeoutMs?: number) => {
      const c = cmd.trim().toUpperCase();
      if (c === '22F190') return '7E862F190D06B3738303136314A4A45433446414D593339';
      if (c === '2181') return '7E861813933594D41463443454A4A3136313038376BD0';
      if (c === '0902') return '7E84902013933594D41463443454A4A313631303837';
      if (c === '22F187' || c === '22F18A' || c === '22F195' || c === '22F191') return '7E87F2212';
      if (c === '2180') return '7E86180363035325201303337323236355217097200908001010188';
      return origSendRaw(cmd, timeoutMs);
    };
    const realMaster3Det = await m3Scanner.autoDetectVehicle();
    expect(realMaster3Det.vin).toBe('93YMAF4CEJJ161087');
    expect(realMaster3Det.detectedModelCode).toBe('X62');
    expect(realMaster3Det.detectedModelName).toContain('Master III');
    expect(realMaster3Det.ecmPartNumber).toBe('6052R');
    expect(realMaster3Det.ecmSupplier).toBe('BOSCH (037)');
    expect(realMaster3Det.ecmSoftware).toBe('1709_7200');
  });

  it('discovers and polls ECU-specific live data (Mode 01 PIDs for ECM, UDS DIDs for UCH)', async () => {
    // Bitmask sanity check: 183B8001 -> 04, 05, 0B, 0C, 0D, 0F, 10, 11, 20
    const maskPids = parseObd2SupportedPidMask(0x00, '183B8001');
    expect(maskPids).toEqual([0x04, 0x05, 0x0b, 0x0c, 0x0d, 0x0f, 0x10, 0x11, 0x20]);

    const m3Sim = new BenchSimulatorTransport({ profile: 'master3_m9t', latencyMs: 0 });
    await m3Sim.connect();
    const m3Driver = new StnDriver(m3Sim);
    await m3Driver.initialize();
    const m3Uds = new UdsEngine(m3Driver);
    const liveReader = new LiveDataReader(m3Uds);

    // 1. Master III ECM (7E0): discovers OBD-II Mode 01 PIDs (RPM, Rail Pressure, ECT, etc.) + UDS DPF DIDs
    const ecmDef = RENAULT_DACIA_DB.ecus.find((e) => e.id === 'Injection_Master3_M9T')!;
    const ecmDisc = await liveReader.discoverParameters(ecmDef);
    const ids = ecmDisc.parameters.map((p) => p.id);
    expect(ids).toContain('adapter_vbat');
    expect(ids).toContain('obd_0C'); // RPM
    expect(ids).toContain('obd_23'); // Common Rail pressure
    expect(ids).toContain('obd_05'); // Coolant temp
    expect(ids).toContain('did_2420'); // DPF soot mass

    const ecmBatch = await liveReader.pollParameters(
      ecmDef,
      ecmDisc.parameters.filter((p) => ['obd_0C', 'obd_23', 'did_2420'].includes(p.id))
    );
    expect(ecmBatch.every((r) => r.ok)).toBe(true);
    const rpm = ecmBatch.find((r) => r.id === 'obd_0C')!;
    expect(rpm.numericValue).toBeGreaterThan(700);
    const rail = ecmBatch.find((r) => r.id === 'obd_23')!;
    expect(rail.numericValue).toBeGreaterThan(250);

    // 2. UCH (745): discovers UCH-specific status/coding DIDs (no Mode 01 engine PIDs)
    const uchDef = RENAULT_DACIA_DB.ecus.find((e) => e.id === 'UCH_T4_BCM')!;
    const uchDisc = await liveReader.discoverParameters(uchDef);
    const uchIds = uchDisc.parameters.map((p) => p.id);
    expect(uchIds).not.toContain('obd_0C');
    expect(uchIds).toContain('did_0102'); // Learned keys
    expect(uchIds).toContain('did_0105'); // Immo status
  });

  it('parses Renault DDT2000 XML definitions, AutoIdents, bit/scaled formulas, and DTC dictionaries', () => {
    const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
<xml xmlns:ddt="http://www-diag.renault.com/2002/ECU">
<ddt:Target Name="EDC17C42_1709_770_920_V01">
<Projects><x62/><x62Ph2/></Projects>
<Function Name="ECM" Address="122"/>
<CAN BaudRate="500000"><SendId><CANId Value="2016"/></SendId><ReceiveId><CANId Value="2024"/></ReceiveId></CAN>
<AutoIdents><AutoIdent DiagVersion="1" Supplier="037" Soft="1709" Version="7000"/></AutoIdents>
<Datas>
  <Data Name="Engine coolant temperature">
    <Comment><![CDATA[Température du liquide de refroidissement]]></Comment>
    <Bits count="16"><Scaled Unit="°C" Step=" .1" Offset="-273"/></Bits>
  </Data>
  <Data Name="Engine speed">
    <Bits count="16"><Scaled Unit="rpm" DivideBy=" 4"/></Bits>
  </Data>
  <Data Name="Key state">
    <Bits count="1"><List><Item Value="0" Text="key off"/><Item Value="1" Text="key on"/></List></Bits>
  </Data>
  <Data Name="DTCDeviceIdentifier">
    <Bits count="16"><List><Item Value="1328" Text="A/C Refrigerant Pressure Sensor"/></List></Bits>
  </Data>
  <Data Name="DTCFailureType">
    <Bits><List><Item Value="23" Text="circuit voltage above threshold"/></List></Bits>
  </Data>
</Datas>
<Requests Endian="Big">
  <Request Name="DataRead.Coolant"><Sent><SentBytes>222001</SentBytes></Sent><Received MinBytes="5"><ReplyBytes>6220010000</ReplyBytes><DataItem Name="Engine coolant temperature" FirstByte="4"/></Received></Request>
  <Request Name="DataRead.RPM"><Sent><SentBytes>222002</SentBytes></Sent><Received MinBytes="5"><ReplyBytes>6220020000</ReplyBytes><DataItem Name="Engine speed" FirstByte="4"/></Received></Request>
  <Request Name="DataRead.Key"><Sent><SentBytes>22200E</SentBytes></Sent><Received MinBytes="4"><ReplyBytes>62200E00</ReplyBytes><DataItem Name="Key state" FirstByte="4" BitOffset="7"/></Received></Request>
</Requests>
</ddt:Target></xml>`;

    const hdr = parseDdt2000Header(sampleXml, 'EDC17C42_1709.xml');
    expect(hdr.txId).toBe('7E0');
    expect(hdr.rxId).toBe('7E8');
    expect(hdr.projects).toContain('x62');

    const matches = matchDdtIndexEntries([hdr], {
      txId: '7E0',
      supplier: '037',
      soft: '1709',
      version: '7200',
      diagVersion: '1',
      project: 'X62',
    });
    expect(matches.length).toBe(1);
    expect(matches[0].score).toBeGreaterThan(100);

    const db = parseDdt2000EcuXml(sampleXml, 'EDC17C42_1709.xml');
    expect(db.parameters.length).toBe(3);
    expect(db.dtcDevices['P0530']).toBe('A/C Refrigerant Pressure Sensor');
    expect(db.dtcFailureTypes['17']).toBe('circuit voltage above threshold');

    // Coolant 2980 * 0.1 - 273 = 25.0 °C (0x0BA4 = 2980)
    const ectParam = db.parameters.find((p) => p.requestHex === '222001')!;
    const ectDec = decodeDdtParameterValue(ectParam, '6220010BA4');
    expect(ectDec.displayValue).toBe('25.0');

    // RPM 3400 / 4 = 850 rpm (0x0D48 = 3400)
    const rpmParam = db.parameters.find((p) => p.requestHex === '222002')!;
    const rpmDec = decodeDdtParameterValue(rpmParam, '6220020D48');
    expect(rpmDec.numericValue).toBe(850);
    expect(rpmDec.displayValue).toBe('850.0');

    // Key state BitOffset=7 (LSB = 1) -> "key on"
    const keyParam = db.parameters.find((p) => p.requestHex === '22200E')!;
    const keyDec = decodeDdtParameterValue(keyParam, '62200E01');
    expect(keyDec.displayValue).toBe('key on');
  });
});
