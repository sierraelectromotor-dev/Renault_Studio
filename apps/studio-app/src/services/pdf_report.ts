import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  resolveDtcDescription,
  type AdapterInfo,
  type DecodedDtc,
  type DecodedVin,
  type EcuDefinition,
  type VehicleDetectionResult,
} from '@renault-studio/core-uds';
import type { EcuScanStatus } from '../components/EcuTree';

export interface ScanSnapshotDtc {
  ecuId: string;
  ecuName: string;
  txId: string;
  code: string;
  ftbHex: string;
  stateLabel: string;
}

export interface ScanSnapshotRecord {
  vin: string;
  createdAtIso: string;
  modelLabel: string;
  dtcs: ScanSnapshotDtc[];
}

const PRESCAN_PREFIX = 'renault_studio_prescan_v1_';

export function buildScanSnapshot(
  vin: string,
  modelLabel: string,
  ecus: EcuDefinition[],
  scanMap: Record<string, EcuScanStatus>
): ScanSnapshotRecord {
  const dtcs: ScanSnapshotDtc[] = [];
  for (const ecu of ecus) {
    const st = scanMap[ecu.id];
    if (!st?.online || !st.dtcs) continue;
    for (const d of st.dtcs) {
      dtcs.push({
        ecuId: ecu.id,
        ecuName: ecu.displayName,
        txId: ecu.txId,
        code: d.code,
        ftbHex: d.ftbHex,
        stateLabel: d.stateLabel,
      });
    }
  }
  return {
    vin: vin.trim().toUpperCase() || 'NO_VIN',
    createdAtIso: new Date().toISOString(),
    modelLabel,
    dtcs,
  };
}

export function savePreScanSnapshot(snapshot: ScanSnapshotRecord): void {
  try {
    localStorage.setItem(`${PRESCAN_PREFIX}${snapshot.vin}`, JSON.stringify(snapshot));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadPreScanSnapshot(vin: string): ScanSnapshotRecord | null {
  try {
    const key = `${PRESCAN_PREFIX}${vin.trim().toUpperCase() || 'NO_VIN'}`;
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as ScanSnapshotRecord) : null;
  } catch {
    return null;
  }
}

export function clearPreScanSnapshot(vin: string): void {
  try {
    localStorage.removeItem(`${PRESCAN_PREFIX}${vin.trim().toUpperCase() || 'NO_VIN'}`);
  } catch {
    // ignore
  }
}

export interface DiagnosticReportInput {
  ecus: EcuDefinition[];
  scanMap: Record<string, EcuScanStatus>;
  detectedVehicle: VehicleDetectionResult | null;
  decodedVin: DecodedVin | null;
  selectedModelLabel: string;
  adapterInfo: AdapterInfo | null;
  batteryVoltage: number | null;
  dtcDictionary: Record<string, string>;
  workshopName?: string;
  mileageKm?: string;
  technicianNotes?: string;
  preScanSnapshot?: ScanSnapshotRecord | null;
}

function sanitizeFilePart(raw: string): string {
  return raw
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 32);
}

/**
 * Generates and downloads a branded PDF diagnostic report summarizing all scanned
 * modules, their fault counts, and detailed DTCs with status (ACTIVO / MEMORIZADO / PENDIENTE).
 */
export function generateDiagnosticPdfReport(input: DiagnosticReportInput): string {
  const {
    ecus,
    scanMap,
    detectedVehicle,
    decodedVin,
    selectedModelLabel,
    adapterInfo,
    batteryVoltage,
    dtcDictionary,
    workshopName,
    mileageKm,
    technicianNotes,
    preScanSnapshot,
  } = input;

  const scannedEntries = ecus
    .filter((e) => scanMap[e.id]?.online)
    .map((ecu) => {
      const status = scanMap[ecu.id];
      const dtcs: DecodedDtc[] = status.dtcs ?? [];
      const active = dtcs.filter((d) => d.stateLabel === 'ACTIVO').length;
      const memorized = dtcs.filter((d) => d.stateLabel === 'MEMORIZADO').length;
      const pending = dtcs.filter((d) => d.stateLabel === 'PENDIENTE').length;
      return { ecu, status, dtcs, active, memorized, pending };
    });

  const totalActive = scannedEntries.reduce((s, e) => s + e.active, 0);
  const totalMemorized = scannedEntries.reduce((s, e) => s + e.memorized, 0);
  const totalPending = scannedEntries.reduce((s, e) => s + e.pending, 0);
  const totalDtcs = totalActive + totalMemorized + totalPending;

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const now = new Date();
  const dateStr = now.toLocaleString('es-CO', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });

  // 1. Dark Navy Header Banner + Renault Gold Accent
  doc.setFillColor(14, 20, 32);
  doc.rect(0, 0, pageWidth, 28, 'F');
  doc.setFillColor(239, 223, 0);
  doc.rect(0, 28, pageWidth, 1.8, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(17);
  doc.text('RENAULT STUDIO', 14, 13);

  doc.setTextColor(239, 223, 0);
  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'normal');
  const brandSubtitle = workshopName?.trim() || 'Sierra Electromotor';
  doc.text(`By ${brandSubtitle}  ·  Informe de Diagnostico Electronico`, 14, 20);

  doc.setTextColor(203, 213, 225);
  doc.setFontSize(8.5);
  doc.text(`Fecha: ${dateStr}`, pageWidth - 14, 12, { align: 'right' });
  if (batteryVoltage !== null) {
    doc.text(`Bateria: ${batteryVoltage.toFixed(1)} V`, pageWidth - 14, 18, { align: 'right' });
  }
  const adapterName = adapterInfo
    ? (adapterInfo.stiResponse ?? adapterInfo.atiResponse).split('(')[0].trim()
    : 'N/A';
  doc.text(`Interfaz: ${adapterName}`, pageWidth - 14, 24, { align: 'right' });

  // 2. Vehicle Info Box
  let y = 36;
  const vehicleTitle =
    detectedVehicle?.detectedModelName ??
    decodedVin?.inferredModelHint ??
    (selectedModelLabel || 'Vehiculo Renault / Dacia');
  const vinText = detectedVehicle?.vin ?? 'No detectado';
  const manufacturerText = decodedVin?.manufacturer ?? 'N/A';
  const protocolText =
    detectedVehicle?.detectedViaProtocol === 'KWP2000_KLINE'
      ? 'K-Line KWP2000'
      : 'CAN 500 kbps (UDS / KWP2000)';

  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(14, y, pageWidth - 28, 22, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text('VEHICULO:', 18, y + 6.5);
  doc.text('VIN:', 18, y + 12.5);
  doc.text('FABRICANTE:', 18, y + 18.5);

  doc.setFont('helvetica', 'normal');
  doc.setTextColor(30, 41, 59);
  doc.text(vehicleTitle, 44, y + 6.5);
  doc.setFont('courier', 'bold');
  doc.text(vinText, 44, y + 12.5);
  doc.setFont('helvetica', 'normal');
  doc.text(manufacturerText, 44, y + 18.5);

  doc.setFont('helvetica', 'bold');
  doc.setTextColor(15, 23, 42);
  doc.text('PROTOCOLO:', 118, y + 6.5);
  doc.text('REF. ECM / KM:', 118, y + 12.5);
  doc.text('TOTAL FALLAS:', 118, y + 18.5);

  doc.setFont('helvetica', 'normal');
  doc.setTextColor(30, 41, 59);
  doc.text(protocolText, 145, y + 6.5);
  const refKm = [detectedVehicle?.ecmPartNumber ?? 'N/A', mileageKm?.trim() ? `${mileageKm.trim()} km` : null]
    .filter(Boolean)
    .join(' · ');
  doc.text(refKm, 145, y + 12.5);
  doc.setFont('helvetica', 'bold');
  doc.text(`${totalDtcs}`, 145, y + 18.5);

  // 3. KPI Summary Strip
  y += 26;
  const kpis = [
    { label: 'MODULOS REVISADOS', value: scannedEntries.length, bg: [241, 245, 249], fg: [15, 23, 42] },
    { label: 'ACTIVOS', value: totalActive, bg: [254, 226, 226], fg: [185, 28, 28] },
    { label: 'MEMORIZADOS', value: totalMemorized, bg: [254, 243, 199], fg: [180, 83, 9] },
    { label: 'PENDIENTES', value: totalPending, bg: [224, 242, 254], fg: [3, 105, 161] },
  ] as const;
  const boxW = (pageWidth - 28 - 9) / 4;
  kpis.forEach((k, idx) => {
    const bx = 14 + idx * (boxW + 3);
    doc.setFillColor(k.bg[0], k.bg[1], k.bg[2]);
    doc.roundedRect(bx, y, boxW, 14, 1.5, 1.5, 'F');
    doc.setTextColor(k.fg[0], k.fg[1], k.fg[2]);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text(String(k.value), bx + boxW / 2, y + 7.2, { align: 'center' });
    doc.setFontSize(6.5);
    doc.text(k.label, bx + boxW / 2, y + 11.8, { align: 'center' });
  });

  // 4. Module Summary Table
  y += 20;
  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('1. Resumen de Modulos Revisados', 14, y);
  y += 3;

  autoTable(doc, {
    startY: y,
    margin: { left: 14, right: 14 },
    head: [['Modulo / ECU', 'CAN TX/RX', 'Referencia', 'Estado', 'Act / Mem / Pend']],
    body:
      scannedEntries.length === 0
        ? [['Sin modulos escaneados en esta sesion', '-', '-', '-', '-']]
        : scannedEntries.map(({ ecu, status, dtcs, active, memorized, pending }) => {
            const count = Math.max(status.dtcCount, dtcs.length);
            return [
              ecu.displayName,
              `${ecu.txId} / ${ecu.rxId}`,
              status.partNumber ?? '-',
              count === 0 ? 'OK (Sin fallas)' : `${count} falla(s)`,
              `${active} / ${memorized} / ${pending}`,
            ];
          }),
    styles: { fontSize: 8.5, cellPadding: 2.4, textColor: [30, 41, 59] },
    headStyles: { fillColor: [14, 20, 32], textColor: [255, 255, 255], fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: {
      1: { halign: 'center', cellWidth: 24, font: 'courier' },
      2: { cellWidth: 30, font: 'courier' },
      3: { halign: 'center', cellWidth: 28, fontStyle: 'bold' },
      4: { halign: 'center', cellWidth: 30 },
    },
    didParseCell: (data) => {
      if (data.section === 'body' && data.column.index === 3) {
        const txt = String(data.cell.raw ?? '');
        if (txt.startsWith('OK')) {
          data.cell.styles.textColor = [21, 128, 61];
        } else if (txt.includes('falla')) {
          data.cell.styles.textColor = [185, 28, 28];
        }
      }
    },
  });

  // 5. Detailed DTCs per Module
  const lastTableY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? y + 20;
  y = lastTableY + 10;

  if (y > pageHeight - 35) {
    doc.addPage();
    y = 18;
  }

  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('2. Detalle de Codigos de Falla (DTC)', 14, y);
  y += 5;

  const faultyModules = scannedEntries.filter((e) => e.dtcs.length > 0);
  if (faultyModules.length === 0) {
    doc.setFillColor(220, 252, 231);
    doc.setTextColor(21, 128, 61);
    doc.roundedRect(14, y, pageWidth - 28, 12, 1.5, 1.5, 'F');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.text('No se detectaron codigos de falla en ninguno de los modulos revisados.', 19, y + 7.5);
  } else {
    for (const { ecu, status, dtcs } of faultyModules) {
      if (y > pageHeight - 38) {
        doc.addPage();
        y = 18;
      }

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.setTextColor(15, 23, 42);
      const refSuffix = status.partNumber ? `  ·  Ref: ${status.partNumber}` : '';
      doc.text(`${ecu.displayName}  (${ecu.txId}/${ecu.rxId})${refSuffix}`, 14, y);
      y += 2.5;

      autoTable(doc, {
        startY: y,
        margin: { left: 14, right: 14 },
        head: [['Codigo', 'Estado', 'Byte', 'Descripcion (EN)']],
        body: dtcs.map((d) => {
          const resolved = resolveDtcDescription(
            d.code,
            d.ftbHex,
            d.rawHex,
            undefined,
            undefined,
            dtcDictionary
          );
          return [
            `${d.code}-${d.ftbHex}`,
            d.stateLabel,
            `0x${d.status.rawByte.toString(16).toUpperCase().padStart(2, '0')}`,
            resolved.fullText,
          ];
        }),
        styles: { fontSize: 8.2, cellPadding: 2.2, textColor: [30, 41, 59] },
        headStyles: { fillColor: [37, 49, 71], textColor: [255, 255, 255], fontStyle: 'bold' },
        alternateRowStyles: { fillColor: [248, 250, 252] },
        columnStyles: {
          0: { cellWidth: 24, font: 'courier', fontStyle: 'bold' },
          1: { cellWidth: 26, halign: 'center', fontStyle: 'bold' },
          2: { cellWidth: 14, halign: 'center', font: 'courier' },
        },
        didParseCell: (data) => {
          if (data.section === 'body' && data.column.index === 1) {
            const st = String(data.cell.raw ?? '');
            if (st === 'ACTIVO') data.cell.styles.textColor = [185, 28, 28];
            else if (st === 'MEMORIZADO') data.cell.styles.textColor = [180, 83, 9];
            else if (st === 'PENDIENTE') data.cell.styles.textColor = [3, 105, 161];
          }
        },
      });

      y =
        ((doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? y + 18) +
        7;
    }
  }

  // 5b. Optional Pre-Scan vs Post-Scan Comparison
  if (preScanSnapshot) {
    if (faultyModules.length === 0) {
      y += 18;
    }
    if (y > pageHeight - 45) {
      doc.addPage();
      y = 18;
    }
    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    const preDate = new Date(preScanSnapshot.createdAtIso).toLocaleString('es-CO');
    doc.text(`3. Comparativa Pre-Scan vs Post-Scan (Pre: ${preDate})`, 14, y);
    y += 3;

    const currentFlat: ScanSnapshotDtc[] = [];
    for (const { ecu, dtcs } of scannedEntries) {
      for (const d of dtcs) {
        currentFlat.push({
          ecuId: ecu.id,
          ecuName: ecu.displayName,
          txId: ecu.txId,
          code: d.code,
          ftbHex: d.ftbHex,
          stateLabel: d.stateLabel,
        });
      }
    }
    const keyOf = (d: ScanSnapshotDtc) => `${d.txId}|${d.code}-${d.ftbHex}`;
    const preMap = new Map(preScanSnapshot.dtcs.map((d) => [keyOf(d), d]));
    const curMap = new Map(currentFlat.map((d) => [keyOf(d), d]));
    const allKeys = Array.from(new Set([...preMap.keys(), ...curMap.keys()]));

    const diffBody =
      allKeys.length === 0
        ? [['-', '-', 'Sin DTCs en Pre-Scan ni Post-Scan', 'OK']]
        : allKeys.map((k) => {
            const pre = preMap.get(k);
            const cur = curMap.get(k);
            const ref = cur ?? pre!;
            const verdict = pre && !cur ? 'RESUELTO' : !pre && cur ? 'NUEVO' : 'PERSISTENTE';
            return [
              `${ref.code}-${ref.ftbHex}`,
              `${ref.ecuName} (${ref.txId})`,
              `${pre ? pre.stateLabel : '—'} -> ${cur ? cur.stateLabel : '—'}`,
              verdict,
            ];
          });

    autoTable(doc, {
      startY: y,
      margin: { left: 14, right: 14 },
      head: [['Codigo', 'Modulo', 'Pre -> Post', 'Resultado']],
      body: diffBody,
      styles: { fontSize: 8.2, cellPadding: 2.2, textColor: [30, 41, 59] },
      headStyles: { fillColor: [14, 20, 32], textColor: [255, 255, 255], fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [248, 250, 252] },
      didParseCell: (data) => {
        if (data.section === 'body' && data.column.index === 3) {
          const v = String(data.cell.raw ?? '');
          if (v === 'RESUELTO' || v === 'OK') data.cell.styles.textColor = [21, 128, 61];
          else if (v === 'PERSISTENTE') data.cell.styles.textColor = [180, 83, 9];
          else if (v === 'NUEVO') data.cell.styles.textColor = [185, 28, 28];
          data.cell.styles.fontStyle = 'bold';
        }
      },
    });
    y = ((doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? y + 18) + 6;
  }

  // 5c. Optional Technician Notes
  if (technicianNotes?.trim()) {
    if (y > pageHeight - 32) {
      doc.addPage();
      y = 18;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(15, 23, 42);
    doc.text('Observaciones del Tecnico:', 14, y);
    y += 4.5;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(51, 65, 85);
    const wrapped = doc.splitTextToSize(technicianNotes.trim(), pageWidth - 28);
    doc.text(wrapped, 14, y);
  }

  // 6. Footer on every page
  const pageCount = doc.getNumberOfPages();
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    doc.setDrawColor(203, 213, 225);
    doc.line(14, pageHeight - 12, pageWidth - 14, pageHeight - 12);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text('Renault Studio v1.0  ·  By Sierra Electromotor', 14, pageHeight - 7);
    doc.text(`Pagina ${i} de ${pageCount}`, pageWidth - 14, pageHeight - 7, { align: 'right' });
  }

  const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate()
  ).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(
    2,
    '0'
  )}`;
  const modelPart = sanitizeFilePart(
    detectedVehicle?.vin ?? detectedVehicle?.detectedModelCode ?? selectedModelLabel ?? 'Vehiculo'
  );
  const fileName = `Informe_Renault_${modelPart}_${stamp}.pdf`;
  doc.save(fileName);
  return fileName;
}
