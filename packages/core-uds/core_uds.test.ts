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
  translateDtcDescriptionToEnglish,
  ActuatorController,
  getActuatorsForEcu,
  getSpecialRoutinesForEcu,
  EDC17C42_WORKSHOP_ROUTINES,
  Edc17RoutinesWizard,
  computeRenaultVinCrc16,
  buildSyntheticJr710eFrame2101,
  decodeJr710eFrame2101,
  evaluateJr710eTelemetry,
  JR710E_SOLENOID_CHART,
  JR710E_COMPONENT_CHART,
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

  it('runs Injectors IMA/C2I Coding & Forced DPF Regeneration Wizard (SID3xx, Master III EDC17, Master II EDC16C36)', async () => {
    expect(validateImaCode('A1B2C3').valid).toBe(true);
    expect(validateImaCode('7H8K9M2', 7).valid).toBe(true);
    expect(validateImaCode('8P1PCIB', 7).valid).toBe(true); // Real Bosch EDC17C42 IMA containing 'I'
    expect(validateImaCode('A1B2C3', 7).valid).toBe(false);
    expect(validateImaCode('OOQ123').valid).toBe(false);

    // 1. SID3xx (6-char C2I via KWP 21 AD; ignores 1-bit fuel heater at 22 FDC4)
    const injWizard = new InjectorsDpfWizard(uds, backupManager);
    const before = await injWizard.readInjectors();
    expect(before.protocol).toBe('continental_sid3xx_kwp');
    expect(before.codeLength).toBe(6);
    expect(before.injectors.length).toBe(4);
    expect(before.injectors[0].code).toBe('A1B2C3');

    const writeRes = await injWizard.writeInjectors([
      { cylinder: 1, did: '21AD#1', code: 'Z9Y8X7' },
      { cylinder: 2, did: '21AD#2', code: 'D4E5F6' },
      { cylinder: 3, did: '21AD#3', code: '7G8H9J' },
      { cylinder: 4, did: '21AD#4', code: 'K2M3N4' },
    ]);
    expect(writeRes.success).toBe(true);
    expect(writeRes.verified[0].code).toBe('Z9Y8X7');

    // 2. Master III M9T Bosch EDC17C42 (7-char IMA via UDS 22 FDC4 / FDC5·FD0E·FD0F·FD10)
    const m3Sim = new BenchSimulatorTransport({ profile: 'master3_m9t', latencyMs: 0 });
    await m3Sim.connect();
    const m3Driver = new StnDriver(m3Sim);
    await m3Driver.initialize();
    const m3Wizard = new InjectorsDpfWizard(new UdsEngine(m3Driver), backupManager);
    const m3Read = await m3Wizard.readInjectors();
    expect(m3Read.protocol).toBe('bosch_edc17_uds');
    expect(m3Read.codeLength).toBe(7);
    expect(m3Read.injectors.map((i) => i.code)).toEqual(['7H8K9M2', '6G7J8L3', '8P1PCIB', '4E5G6J5']);
    expect(m3Read.injectors.map((i) => i.did)).toEqual(['FDC5', 'FD0E', 'FD0F', 'FD10']);

    const m3Write = await m3Wizard.writeInjectors([
      { cylinder: 1, did: 'FDC5', code: '8K7M6P2' },
      { cylinder: 2, did: 'FD0E', code: '6G7J8L3' },
      { cylinder: 3, did: 'FD0F', code: '8P1PCIB' },
      { cylinder: 4, did: 'FD10', code: '4E5G6J5' },
    ]);
    expect(m3Write.success).toBe(true);
    expect(m3Write.verified[0].code).toBe('8K7M6P2');

    // 3. Forced DPF Regeneration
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

    // 1. Test over CAN 500kbps (EDC16C36 Phase 2/3 — official KWP 21 AD 7-char Bosch IMA)
    await masterUds.selectEcu('7E0', '7E8', 'Master II EDC16C36');
    expect((await masterUds.readDataByIdentifier('F187')).ascii).toBe('8200635663');
    const m2Wizard = new InjectorsDpfWizard(masterUds, backupManager);
    const m2Ima = await m2Wizard.readInjectors();
    expect(m2Ima.protocol).toBe('bosch_edc16c36_kwp');
    expect(m2Ima.injectors[0].code).toBe('8A7H2K9'); // 7-char Bosch IMA via 21 AD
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
    expect(ids).toContain('did_242C'); // DPF soot mass (official EDC17C42 CSF DID)

    const ecmBatch = await liveReader.pollParameters(
      ecmDef,
      ecmDisc.parameters.filter((p) => ['obd_0C', 'obd_23', 'did_242C'].includes(p.id))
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

  it('auto-detects Renolink 1 Mbps / 125k USB adapters, boosts factory 115200 STN via token-based STSBR, and preserves CAN config on fallback', async () => {
    const createMockUsbTransport = (opts: {
      nvmBaud: number;
      isStn: boolean;
      rejectHostBauds?: number[];
      failVerifyAtBauds?: number[];
    }) => {
      let adapterBaud = opts.nvmBaud;
      let hostBaud = 115200;
      let connected = false;
      let headersOn = false;
      let echoOn = true;
      let stcsegrOn = false;
      let protocol = '0';
      const sentCommands: string[] = [];

      const handleCommand = async (command: string, allowTokenWithoutPrompt: boolean) => {
        const cmd = command.trim().toUpperCase();
        if (hostBaud !== adapterBaud) {
          throw new Error(`Timeout at ${hostBaud} bps (adapter is at ${adapterBaud} bps)`);
        }
        if (opts.failVerifyAtBauds?.includes(hostBaud) && cmd === 'ATI') {
          throw new Error(`Noise/timeout verifying ATI at ${hostBaud} bps`);
        }
        sentCommands.push(cmd);
        if (cmd === 'ATZ') {
          adapterBaud = opts.nvmBaud; // ATZ resets RAM baud & ALL AT/ST config to factory defaults
          headersOn = false;
          echoOn = true;
          stcsegrOn = false;
          protocol = '0';
          return 'ELM327 v2.3';
        }
        if (cmd === 'ATE0') {
          echoOn = false;
          return 'OK';
        }
        if (cmd === 'ATH1') {
          headersOn = true;
          return 'OK';
        }
        if (cmd === 'ATSP6') {
          protocol = '6';
          return 'OK';
        }
        if (cmd === 'STCSEGR 1' || cmd === 'STCSEGT 1') {
          stcsegrOn = true;
          return 'OK';
        }
        if (cmd === 'ATI') return 'ELM327 v2.3';
        if (cmd === 'STI') return opts.isStn ? 'STN2255 v5.6.19 (vLinker FS)' : '?';
        if (cmd === 'ATRV') return '12.6V';
        if (cmd.startsWith('STSBR ')) {
          if (!opts.isStn) return '?';
          const next = parseInt(cmd.slice(6).trim(), 10);
          adapterBaud = next;
          // Real STN1110/STN2120 emits "OK\r" at old baud and NEVER emits ">" at old baud!
          if (!allowTokenWithoutPrompt) {
            throw new Error(`Timeout waiting for '>' on STSBR (real STN switches before '>')`);
          }
          return 'OK';
        }
        return 'OK';
      };

      const transport = {
        name: 'Mock USB Serial',
        kind: 'simulator' as const, // avoids 200ms wall-clock sleep in unit tests
        isConnected: () => connected,
        listDevices: async () => [],
        connect: async (c?: { baudRate?: number }) => {
          connected = true;
          hostBaud = c?.baudRate ?? 115200;
          return { id: 'mock-usb', name: 'Mock USB', kind: 'simulator' as const };
        },
        disconnect: async () => {
          connected = false;
        },
        getBaudRate: () => hostBaud,
        setBaudRate: async (b: number) => {
          if (opts.rejectHostBauds?.includes(b)) {
            throw new Error(`Unsupported baud ${b}`);
          }
          hostBaud = b;
        },
        sendRaw: async (command: string) => handleCommand(command, false),
        sendRawWaitForToken: async (command: string) => handleCommand(command, true),
      };

      return {
        transport,
        sentCommands,
        getAdapterBaud: () => adapterBaud,
        getHostBaud: () => hostBaud,
        getConfigState: () => ({ headersOn, echoOn, stcsegrOn, protocol }),
      };
    };

    // 1. Cable already configured for Renolink at 1,000,000 bps in NVM
    const renolinkMock = createMockUsbTransport({ nvmBaud: 1000000, isStn: true });
    await renolinkMock.transport.connect({ baudRate: 115200 });
    const renolinkDriver = new StnDriver(renolinkMock.transport);
    const renolinkInfo = await renolinkDriver.initialize({ enableFastBaud: true });
    expect(renolinkInfo.baudRate).toBe(1000000);
    expect(renolinkInfo.baudAutoUpgraded).toBe(false);
    expect(renolinkMock.sentCommands.some((c) => c.startsWith('STSBR'))).toBe(false);
    expect(renolinkMock.sentCommands.some((c) => c.startsWith('STWBR'))).toBe(false);
    expect(renolinkMock.getConfigState()).toEqual({
      headersOn: true,
      echoOn: false,
      stcsegrOn: true,
      protocol: '6',
    });

    // 2. Factory vLinker FS at 115,200 bps -> temporary RAM turbo to 1 Mbps, restored on disconnect
    const vlinkerMock = createMockUsbTransport({ nvmBaud: 115200, isStn: true });
    await vlinkerMock.transport.connect({ baudRate: 115200 });
    const vlinkerDriver = new StnDriver(vlinkerMock.transport);
    const vlinkerInfo = await vlinkerDriver.initialize({ enableFastBaud: true });
    expect(vlinkerInfo.baudRate).toBe(1000000);
    expect(vlinkerInfo.baudAutoUpgraded).toBe(true);
    expect(vlinkerMock.getAdapterBaud()).toBe(1000000);
    expect(vlinkerMock.sentCommands).toContain('STSBR 1000000');
    expect(vlinkerMock.sentCommands.some((c) => c.startsWith('STWBR'))).toBe(false);
    expect(vlinkerMock.getConfigState()).toEqual({
      headersOn: true,
      echoOn: false,
      stcsegrOn: true,
      protocol: '6',
    });

    await vlinkerDriver.restoreDefaultBaudBeforeDisconnect();
    expect(vlinkerMock.getAdapterBaud()).toBe(115200);

    // 3. Cable configured at 125,000 bps -> auto-detected cleanly
    const baud125kMock = createMockUsbTransport({ nvmBaud: 125000, isStn: true });
    await baud125kMock.transport.connect({ baudRate: 115200 });
    const baud125kDriver = new StnDriver(baud125kMock.transport);
    const baud125kInfo = await baud125kDriver.initialize({ enableFastBaud: false });
    expect(baud125kInfo.baudRate).toBe(125000);
    expect(baud125kMock.getConfigState().protocol).toBe('6');

    // 4. Factory STN where 1 Mbps & 500k fail verification -> reverts cleanly AND STILL applies ATE0/ATH1/ATSP6/STCSEGR 1!
    const noisyMock = createMockUsbTransport({
      nvmBaud: 115200,
      isStn: true,
      failVerifyAtBauds: [1000000, 500000],
    });
    await noisyMock.transport.connect({ baudRate: 115200 });
    const noisyDriver = new StnDriver(noisyMock.transport);
    const noisyInfo = await noisyDriver.initialize({ enableFastBaud: true });
    expect(noisyInfo.baudRate).toBe(115200);
    expect(noisyInfo.baudAutoUpgraded).toBe(false);
    expect(noisyMock.getConfigState()).toEqual({
      headersOn: true,
      echoOn: false,
      stcsegrOn: true,
      protocol: '6',
    });

    // 5. Factory STN cable on host driver that rejects 1 Mbps -> cleanly falls back to 500 kbps
    const fallbackMock = createMockUsbTransport({
      nvmBaud: 115200,
      isStn: true,
      rejectHostBauds: [1000000],
    });
    await fallbackMock.transport.connect({ baudRate: 115200 });
    const fallbackDriver = new StnDriver(fallbackMock.transport);
    const fallbackInfo = await fallbackDriver.initialize({ enableFastBaud: true });
    expect(fallbackInfo.baudRate).toBe(500000);
    expect(fallbackInfo.baudAutoUpgraded).toBe(true);

    // 6. Classic ELM327 USB at 38,400 bps (non-STN) -> auto-detected, stays at 38,400 bps
    const elmMock = createMockUsbTransport({ nvmBaud: 38400, isStn: false });
    await elmMock.transport.connect({ baudRate: 115200 });
    const elmDriver = new StnDriver(elmMock.transport);
    const elmInfo = await elmDriver.initialize({ enableFastBaud: true });
    expect(elmInfo.isStnChipset).toBe(false);
    expect(elmInfo.baudRate).toBe(38400);
    expect(elmInfo.baudAutoUpgraded).toBe(false);
  });

  it('filters non-fault 0x10/0x40/0x50 UDS bytes and clears PENDIENTE DTCs via single-DTC, KWP 14 FF 00, and OBD-II Mode 04 fallback', async () => {
    // 1. Non-fault "testNotCompleted" bytes (0x10, 0x40, 0x50) must be ignored while real PENDIENTE (0x04) is kept
    const m3Sim = new BenchSimulatorTransport({ profile: 'master3_m9t', latencyMs: 0 });
    await m3Sim.connect();
    const m3Driver = new StnDriver(m3Sim);
    await m3Driver.initialize();
    const m3Uds = new UdsEngine(m3Driver);
    await m3Uds.selectEcu('7E0', '7E8', 'Master III ECM');

    const origSendRaw = m3Sim.sendRaw.bind(m3Sim);
    let dtcStore = [
      '20029209', // P2002-92 ACTIVO (0x09)
      '04091304', // P0409-13 PENDIENTE (0x04)
      '01001150', // P0100-11 NOT A FAULT (0x50 = testNotCompleted only)
    ];

    m3Sim.sendRaw = async (cmd: string, timeoutMs?: number) => {
      const c = cmd.trim().toUpperCase();
      if (c.startsWith('1902')) {
        return `7E85902FF${dtcStore.join('')}`;
      }
      if (c === '14040913') {
        dtcStore = dtcStore.filter((d) => !d.startsWith('040913'));
        return '7E854';
      }
      return origSendRaw(cmd, timeoutMs);
    };

    const read1 = await m3Uds.readDtcByStatusMask();
    expect(read1.map((d) => `${d.code}:${d.stateLabel}`)).toEqual([
      'P2002:ACTIVO',
      'P0409:PENDIENTE',
    ]);

    // Targeted pending-only clear deletes P0409-13 without wiping P2002-92
    const singleRes = await m3Uds.clearDtcsMultiProtocol({
      isEngineEcm: true,
      specificDtcHexList: ['040913'],
      settleDelayMs: 0,
    });
    expect(singleRes.cleared).toBe(true);
    expect(singleRes.methodUsed).toBe('UDS_SINGLE_DTC');
    expect(singleRes.remainingDtcs.map((d) => d.code)).toEqual(['P2002']);

    // 2. KWP2000-over-CAN fallback (14 FF FF FF rejected with NRC 0x13 -> succeeds with 14 FF 00)
    let kwpDtcs = ['03011304']; // P0301 PENDIENTE
    m3Sim.sendRaw = async (cmd: string, timeoutMs?: number) => {
      const c = cmd.trim().toUpperCase();
      if (c.startsWith('1902')) return `7E85902FF${kwpDtcs.join('')}`;
      if (c === '14030113') return '7E87F1431'; // Rejects single-DTC
      if (c === '14FFFFFF') return '7E87F1413'; // Rejects 4-byte UDS clear
      if (c === '14FF00') {
        kwpDtcs = [];
        return '7E854';
      }
      return origSendRaw(cmd, timeoutMs);
    };

    const kwpRes = await m3Uds.clearDtcsMultiProtocol({
      isEngineEcm: false,
      specificDtcHexList: ['030113'],
      settleDelayMs: 0,
    });
    expect(kwpRes.cleared).toBe(true);
    expect(kwpRes.methodsExecuted).toContain('KWP 14 FF 00');
    expect(kwpRes.remainingDtcs.length).toBe(0);

    // 3. ECM where 14 FF FF FF returns 54 but PENDIENTE remains -> automatically escalates to OBD-II Mode 04
    let obdPendingDtcs = ['04200004']; // P0420 PENDIENTE
    m3Sim.sendRaw = async (cmd: string, timeoutMs?: number) => {
      const c = cmd.trim().toUpperCase();
      if (c.startsWith('1902')) return `7E85902FF${obdPendingDtcs.join('')}`;
      if (c === '14042000') return '7E87F1431';
      if (c === '14FFFFFF') return '7E854'; // Positive response, but emission pending DTC stays!
      if (c === '04') {
        obdPendingDtcs = [];
        return '7E844';
      }
      return origSendRaw(cmd, timeoutMs);
    };

    const obdRes = await m3Uds.clearDtcsMultiProtocol({
      isEngineEcm: true,
      specificDtcHexList: ['042000'],
      settleDelayMs: 0,
    });
    expect(obdRes.cleared).toBe(true);
    expect(obdRes.methodsExecuted).toContain('OBD-II 04 (7E0)');
    expect(obdRes.remainingDtcs.length).toBe(0);
  });

  it('translates French Renault DDT2000 DTC & FTB descriptions to English while leaving English untouched', () => {
    // Pure English stays untouched
    expect(translateDtcDescriptionToEnglish('Mass Air Flow Sensor')).toBe('Mass Air Flow Sensor');
    expect(translateDtcDescriptionToEnglish('circuit short to ground')).toBe('circuit short to ground');

    // Pure French automotive DTCs -> English
    expect(translateDtcDescriptionToEnglish('Capteur vitesse roue AVD')).toBe(
      'Front right wheel speed sensor'
    );
    expect(translateDtcDescriptionToEnglish('Tension batterie')).toBe('Battery voltage');
    expect(translateDtcDescriptionToEnglish('Calculateur à changer suite à mise à feu')).toBe(
      'Control unit replacement required after deployment'
    );
    expect(translateDtcDescriptionToEnglish('EEPROM non programmée')).toBe('EEPROM not programmed');
    expect(translateDtcDescriptionToEnglish('Court-circuit à la masse')).toBe(
      'Circuit short to ground'
    );
    expect(translateDtcDescriptionToEnglish('Circuit ouvert')).toBe('Circuit open');
    expect(translateDtcDescriptionToEnglish('Vanne EGR')).toBe('EGR valve');

    // Bilingual DDT2000 formats + mojibake
    expect(
      translateDtcDescriptionToEnglish('Capteur Exterieur Gauche_Rear_Left_End_Sensor')
    ).toBe('Rear Left End Sensor');
    expect(
      translateDtcDescriptionToEnglish('Sortie pilotage descente lève vitre (Window control down output)')
    ).toBe('Window control down output');
    expect(translateDtcDescriptionToEnglish('DI_LEFT_SIDE (Sortie Clignotant gauche)')).toBe(
      'DI_LEFT_SIDE (Left turn signal output)'
    );
    expect(
      translateDtcDescriptionToEnglish('2 Enrouleurs pyrotechniques avant en sÃ©rie')
    ).toBe('2 front pyrotechnic retractors in series');
  });

  it('extracts DDT2000 Output Control actuators and executes EGR & individual cylinder injector 1-4 tests', async () => {
    const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
<xml xmlns:ddt="http://www-diag.renault.com/2002/ECU">
<ddt:Target Name="EDC17C42_Test">
<Function Name="ECM" Address="122"/>
<CAN BaudRate="500000"><SendId><CANId Value="2016"/></SendId><ReceiveId><CANId Value="2024"/></ReceiveId></CAN>
<Datas>
  <Data Name="Output Temporary Control List">
    <Bits><List>
      <Item Value="18" Text="EGR flap"/>
      <Item Value="53" Text="Fuel injector 1"/>
      <Item Value="99" Text="Wired alternator load output"/>
    </List></Bits>
  </Data>
</Datas>
<Requests Endian="Big"/>
</ddt:Target></xml>`;

    const parsed = parseDdt2000EcuXml(sampleXml, 'EDC17C42_Test.xml');
    expect(parsed.actuators.length).toBe(3);
    expect(parsed.actuators.find((a) => a.localIdHex === '12')?.startHex).toBe('301200');

    const merged = getActuatorsForEcu('7E0', parsed.actuators);
    // Built-in EGR (12), Injectors 1..4 (35..38) + extra DDT2000 actuator (63)
    expect(merged.some((a) => a.localIdHex === '12')).toBe(true);
    expect(merged.filter((a) => typeof a.cylinderNumber === 'number').length).toBe(4);
    expect(merged.some((a) => a.localIdHex === '63' && a.source === 'ddt2000')).toBe(true);

    // Strict exact-ECU mode returns ONLY the 3 actuators declared in the matched DDT2000 XML
    const strictOnly = getActuatorsForEcu('7E0', parsed.actuators, undefined, { strictDdtOnly: true });
    expect(strictOnly.length).toBe(3);
    expect(strictOnly.every((a) => a.source === 'ddt2000')).toBe(true);

    // Execute EGR & Injector 1 cut-off against BenchSimulatorTransport
    const m3Sim = new BenchSimulatorTransport({ profile: 'master3_m9t', latencyMs: 0 });
    await m3Sim.connect();
    const m3Driver = new StnDriver(m3Sim);
    await m3Driver.initialize();
    const m3Uds = new UdsEngine(m3Driver);
    await m3Uds.selectEcu('7E0', '7E8', 'Master III ECM');

    const ctrl = new ActuatorController(m3Uds);
    const egr = merged.find((a) => a.localIdHex === '12')!;
    const inj1 = merged.find((a) => a.cylinderNumber === 1)!;

    const egrStart = await ctrl.startActuator(egr);
    expect(egrStart.statusCode).toBe('running');
    expect(egrStart.rawResponseHex).toBe('701201');

    const egrPoll1 = await ctrl.pollActuatorStatus(egr);
    expect(egrPoll1.statusCode).toBe('running');
    const egrPoll2 = await ctrl.pollActuatorStatus(egr);
    expect(egrPoll2.statusCode).toBe('completed');

    const injStart = await ctrl.startActuator(inj1);
    expect(injStart.statusCode).toBe('running');
    expect(injStart.rawResponseHex).toBe('703501');

    const injStop = await ctrl.stopActuator(inj1);
    expect(injStop.statusCode).toBe('stopped');
    expect(injStop.rawResponseHex).toBe('703511');
  });

  it('identifies Renault Alaskan (D23 / H60A) via 3N6/VSK/8AN VINs, Nissan 21 83 ident, and x60A DDT2000 alias, and filters actuators by vehicle/fuel', async () => {
    const router = new WmiRouter();
    for (const vin of ['3N6CD33B5KK123456', 'VSKCTND23U0123456', '8ANBD33F0ML654321']) {
      const dec = router.resolve(vin);
      expect(dec.packageId).toBe('renault_dacia');
      expect(dec.inferredModelHint).toBe('Alaskan (D23)');
    }

    // Verify DDT2000 project alias D23 -> x60A / N_H60A_*
    const alaskanHdr = {
      fileName: 'N_H60A_ECM_COMM_20170612.xml',
      targetName: 'N_H60A_ECM_COMM_20170612',
      functionName: 'ECM',
      txId: '7E0',
      rxId: '7E8',
      baudRate: 500000,
      projects: ['x60A'],
      autoIdents: [{ diagVersion: '0', supplier: 'FT2', soft: '0000', version: '0000' }],
    };
    const matches = matchDdtIndexEntries([alaskanHdr], { txId: '7E0', project: 'D23' });
    expect(matches.length).toBe(1);
    expect(matches[0].score).toBeGreaterThanOrEqual(55);

    // Verify NissanIdentification (21 83) decoding when 22 F187 & 21 80 are rejected
    const sim2 = new BenchSimulatorTransport({ profile: 'master3_m9t', latencyMs: 0 });
    await sim2.connect();
    const drv2 = new StnDriver(sim2);
    await drv2.initialize();
    const uds2 = new UdsEngine(drv2);
    await uds2.selectEcu('7E0', '7E8', 'Alaskan ECM');
    const orig = sim2.sendRaw.bind(sim2);
    sim2.sendRaw = async (cmd: string, t?: number) => {
      const c = cmd.trim().toUpperCase();
      if (['22F187', '22F191', '22F195', '22F188', '22F194', '22F18A', '2180'].includes(c)) {
        return '7E87F2211';
      }
      if (c === '2183') {
        // 61 83 + "4KV0A" (5B) + diag 0x01 + "FT2" (3B) + "5J00A" (5B) + soft 1234 + ed 5678
        return '7E86183344B56304101465432354A3030411234567800000000000000';
      }
      return orig(cmd, t);
    };
    const id2183 = await uds2.readEcuIdentification();
    expect(id2183.partNumber).toBe('4KV0A');
    expect(id2183.supplierCode).toBe('FT2');
    expect(id2183.hardwareNumber).toBe('5J00A');
    expect(id2183.softwareVersion).toBe('1234_5678');

    // Verify vehicle/fuel actuator filtering
    const alaskanNissanActs = getActuatorsForEcu('7E0', [], {
      modelCode: 'D23',
      hardwareHint: '4KM3B (HW 4KV30) 427',
    });
    expect(alaskanNissanActs.find((a) => a.cylinderNumber === 1)?.startHex).toBe('300C2001');
    expect(alaskanNissanActs.find((a) => a.cylinderNumber === 2)?.startHex).toBe('300C2002');
    expect(alaskanNissanActs.some((a) => a.id === 'nissan_egr' && a.startHex === '302F2001')).toBe(true);

    // Bosch/Continental YS23 Alaskan still uses Renault 3-byte IDs
    const alaskanBoschActs = getActuatorsForEcu('7E0', [], {
      modelCode: 'D23',
      hardwareHint: 'BOSCH (037)',
      ddtTargetName: 'SID309_X62',
    });
    expect(alaskanBoschActs.some((a) => a.id === 'ecm_egr_flap')).toBe(true);
    expect(alaskanBoschActs.some((a) => a.id === 'ecm_5th_injector')).toBe(false);
    expect(alaskanBoschActs.some((a) => a.id === 'ecm_gas_coil_1')).toBe(false);

    const master3Acts = getActuatorsForEcu('7E0', [], { modelCode: 'X62' });
    expect(master3Acts.some((a) => a.id === 'ecm_5th_injector')).toBe(true);
    expect(master3Acts.some((a) => a.id === 'ecm_gas_throttle')).toBe(false);

    const loganGasActs = getActuatorsForEcu('7E0', [], { modelCode: 'X52', ddtTargetName: 'EMS3125_H4M' });
    expect(loganGasActs.some((a) => a.id === 'ecm_gas_throttle')).toBe(true);
    expect(loganGasActs.some((a) => a.id === 'ecm_gas_coil_1')).toBe(true);
    expect(loganGasActs.some((a) => a.id === 'ecm_glow_relay')).toBe(false);
    expect(loganGasActs.some((a) => a.id === 'ecm_vcv')).toBe(false);

    // Declarative ecu_capabilities.json routine filtering per selected ECU & fuel type
    expect(getSpecialRoutinesForEcu('7E0', { modelCode: 'X62' }).map((r) => r.id)).toEqual([
      'injectors_dpf',
      'edc17_maintenance',
    ]);
    expect(getSpecialRoutinesForEcu('7E0', { modelCode: 'X52', ddtTargetName: 'EMS3125_H4M' })).toEqual([]);
    expect(getSpecialRoutinesForEcu('742').map((r) => r.id)).toEqual(['eps']);
    expect(getSpecialRoutinesForEcu('752').map((r) => r.id)).toEqual(['airbag']);
    expect(getSpecialRoutinesForEcu('745').map((r) => r.id)).toEqual(['uch_keys', 'cluster_uch']);
    expect(getSpecialRoutinesForEcu('743').map((r) => r.id)).toEqual(['cluster_uch']);
    expect(getSpecialRoutinesForEcu('740')).toEqual([]);

    // Official EDC17C42 workshop routines (dynamic 31 09 + 2E oil drain & EGR resets with backup)
    const edc17Wiz = new Edc17RoutinesWizard(uds, backupManager);
    const railTest = EDC17C42_WORKSHOP_ROUTINES.find((r) => r.id === 'rail_pressure_test')!;
    const started = await edc17Wiz.startDynamicRoutine(railTest);
    expect(started.state).toBe('running');
    expect(started.rawResponseHex).toBe('710901');
    const stopped = await edc17Wiz.stopDynamicRoutine(railTest);
    expect(stopped.state).toBe('stopped');

    const oilReset = EDC17C42_WORKSHOP_ROUTINES.find((r) => r.id === 'oil_drain_reset')!;
    const oilRes = await edc17Wiz.executeResetRoutine(oilReset);
    expect(oilRes.success).toBe(true);
    expect((await uds.readDataByIdentifier('2112')).rawHex).toBe('01');

    const egrReset = EDC17C42_WORKSHOP_ROUTINES.find((r) => r.id === 'egr_reset')!;
    const egrRes = await edc17Wiz.executeResetRoutine(egrReset);
    expect(egrRes.success).toBe(true);
    expect((await uds.readDataByIdentifier('2429')).rawHex).toBe('0147');
  });

  it('reads DTC freeze frame context (19 04 / 19 06) and supports EDC17 RV/LV & VIN 3B 81 write with CRC-16/X-25', async () => {
    // Standard CRC-16/X-25 check vector ("123456789" -> 0x906E)
    expect(computeRenaultVinCrc16('123456789')).toBe('906E');
    expect(computeRenaultVinCrc16('93YMAF4CEJJ161087')).toMatch(/^[0-9A-F]{4}$/);

    await uds.selectEcu('7E0', '7E8', 'ECM');
    const dtcs = await uds.readDtcByStatusMask();
    expect(dtcs.length).toBeGreaterThan(0);

    const ctx = await uds.readDtcContext(dtcs[0].rawHex);
    expect(ctx.dtcRawHex).toBe(dtcs[0].rawHex);
    expect(ctx.fields.length).toBeGreaterThan(0);
    expect(['uds_1904', 'uds_1906']).toContain(ctx.source);

    // Master III EDC17C42 simulator profile for RV/LV (222F) & VIN write (3B 81)
    const m3Sim = new BenchSimulatorTransport({
      profile: 'master3_m9t',
      batteryVoltage: 12.8,
      latencyMs: 0,
    });
    await m3Sim.connect();
    const m3Driver = new StnDriver(m3Sim);
    await m3Driver.initialize();
    const m3Uds = new UdsEngine(m3Driver);
    const m3Wiz = new Edc17RoutinesWizard(m3Uds, backupManager);

    const beforeRvlv = await m3Wiz.readCruiseControlState();
    expect(beforeRvlv.enabled).toBe(true);
    await m3Wiz.setCruiseControlState(false);
    expect((await m3Wiz.readCruiseControlState()).enabled).toBe(false);
    await m3Wiz.setCruiseControlState(true);
    expect((await m3Wiz.readCruiseControlState()).enabled).toBe(true);

    await expect(m3Wiz.writeVin3B81('INVALID_VIN')).rejects.toThrow();
    const newVin = '93YMAF4CEJJ999888';
    const vinRes = await m3Wiz.writeVin3B81(newVin);
    expect(vinRes.success).toBe(true);
    expect(vinRes.vin).toBe(newVin);
    expect(vinRes.crcHex).toBe(computeRenaultVinCrc16(newVin));
    expect((await m3Uds.readDataByIdentifier('F190')).ascii).toBe(newVin);
  });

  it('decodes JR710E 21 01 road-test frames, evaluates ATSG Pages 5-6 specs, detects P0720 & solenoid faults, and simulates Alaskan 7E1', async () => {
    expect(JR710E_SOLENOID_CHART.length).toBeGreaterThanOrEqual(9);
    expect(JR710E_COMPONENT_CHART.length).toBe(11);

    // 1. Nominal D-3rd frame: all 9 solenoids should pass ATSG Page 6 specs
    const d3Hex = buildSyntheticJr710eFrame2101({
      rangeId: 'D-3rd',
      vehicleSpeedMtrKmh: 48,
      vehicleSpeedAtKmh: 48,
      engineRpm: 1900,
      atfTemp1C: 64,
      atfTemp2C: 66,
      batteryVolt: 14.1,
    });
    const d3 = decodeJr710eFrame2101(d3Hex)!;
    expect(d3).not.toBeNull();
    expect(d3.activeRangeId).toBe('D-3rd');
    expect(d3.vehicleSpeedMtrKmh).toBe(48);
    expect(d3.vehicleSpeedAtKmh).toBe(48);
    expect(d3.atfTemp1C).toBe(64);
    expect(d3.antiInterlockMonOn).toBe(true); // ON in D-1st..D-3rd

    const d3Eval = evaluateJr710eTelemetry(d3, 'alaskan_d23');
    expect(d3Eval.outOfSpecCount).toBe(0);
    expect(d3Eval.ratioInSpec).toBe(true);
    expect(d3Eval.alerts).toHaveLength(0);

    // 2. Fault injection in D-1st: Low Brake Sol "E" drops to 0.00A + OSS P0720 speed drop (42 vs 0 km/h)
    const faultHex = buildSyntheticJr710eFrame2101({
      rangeId: 'D-1st',
      vehicleSpeedMtrKmh: 42,
      vehicleSpeedAtKmh: 0,
      engineRpm: 2100,
      solMonOverrides: { low_brake: 0.0 },
      antiInterlockOverride: false,
    });
    const fault = decodeJr710eFrame2101(faultHex)!;
    const faultEval = evaluateJr710eTelemetry(fault, 'alaskan_d23');
    expect(faultEval.solenoids.low_brake.status).toBe('out_of_spec');
    expect(faultEval.solenoids.anti_interlock.status).toBe('out_of_spec');
    expect(faultEval.outOfSpecCount).toBe(2);
    expect(faultEval.alerts.some((a) => a.id === 'oss_p0720')).toBe(true);

    // 3. Alaskan D23 Park nuance: Anti-Interlock ON in Park is treated as modulating (not hard fail)
    const parkHex = buildSyntheticJr710eFrame2101({
      rangeId: 'Park',
      vehicleSpeedMtrKmh: 0,
      engineRpm: 750,
      antiInterlockOverride: true,
    });
    const parkEval = evaluateJr710eTelemetry(decodeJr710eFrame2101(parkHex)!);
    expect(parkEval.solenoids.anti_interlock.status).toBe('modulating');
    expect(parkEval.outOfSpecCount).toBe(0);

    // 4. End-to-end Alaskan D23 bench simulator: 7E1 requires 10 C0 then returns valid 61 01 frame
    const alaskanSim = new BenchSimulatorTransport({ profile: 'alaskan_d23', latencyMs: 0 });
    await alaskanSim.connect();
    const alaskanDriver = new StnDriver(alaskanSim);
    await alaskanDriver.initialize();
    const alaskanUds = new UdsEngine(alaskanDriver);
    await alaskanUds.selectEcu('7E1', '7E9', 'TCM_JR710E_Alaskan');
    await expect(alaskanUds.sendService('2101', 1000, 0)).rejects.toThrow(/0x7F|serviceNotSupportedInActiveSession/i);
    await alaskanUds.diagnosticSessionControl(UdsSession.RenaultSupplier);
    const live2101 = await alaskanUds.sendService('2101', 1000, 0);
    const decodedLive = decodeJr710eFrame2101(live2101);
    expect(decodedLive).not.toBeNull();
    expect(decodedLive!.atfTemp1C).toBe(63);
  });
});
