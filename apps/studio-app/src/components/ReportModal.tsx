import React from 'react';
import { BookmarkPlus, FileDown, RefreshCw, Trash2, X } from 'lucide-react';
import type { ScanSnapshotRecord } from '../services/pdf_report';

interface ReportModalProps {
  open: boolean;
  onClose: () => void;
  vin: string;
  modelLabel: string;
  preScan: ScanSnapshotRecord | null;
  generating: boolean;
  onSavePreScan: () => void;
  onClearPreScan: () => void;
  onGenerate: (opts: {
    workshopName: string;
    mileageKm: string;
    technicianNotes: string;
    includePreScan: boolean;
  }) => void;
}

export const ReportModal: React.FC<ReportModalProps> = ({
  open,
  onClose,
  vin,
  modelLabel,
  preScan,
  generating,
  onSavePreScan,
  onClearPreScan,
  onGenerate,
}) => {
  const [workshopName, setWorkshopName] = React.useState('Sierra Electromotor');
  const [mileageKm, setMileageKm] = React.useState('');
  const [technicianNotes, setTechnicianNotes] = React.useState('');
  const [includePreScan, setIncludePreScan] = React.useState(true);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-renault-border bg-renault-panel shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-renault-border bg-renault-card px-5 py-3.5">
          <div className="flex items-center gap-2">
            <FileDown className="h-4 w-4 text-renault-gold" />
            <div>
              <h2 className="text-sm font-bold text-white">Informe PDF · Pre-Scan / Post-Scan</h2>
              <p className="font-mono text-[10px] text-slate-400">
                {modelLabel} · VIN: {vin || 'No detectado'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-3.5 text-xs">
          {/* Pre-Scan Snapshot Box */}
          <div className="rounded-xl border border-renault-border bg-[#0A0F18] p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-slate-200">Comparativa Pre-Scan</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={onSavePreScan}
                  className="inline-flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-200 hover:bg-sky-500/25"
                >
                  <BookmarkPlus className="h-3 w-3" />
                  Guardar actual como Pre-Scan
                </button>
                {preScan && (
                  <button
                    type="button"
                    onClick={onClearPreScan}
                    title="Eliminar Pre-Scan guardado para este VIN"
                    className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-1 text-rose-300 hover:bg-rose-500/20"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
            {preScan ? (
              <div className="space-y-1.5">
                <div className="font-mono text-[10px] text-emerald-300">
                  Pre-Scan guardado: {new Date(preScan.createdAtIso).toLocaleString('es-CO')} ·{' '}
                  {preScan.dtcs.length} DTC(s)
                </div>
                <label className="inline-flex items-center gap-1.5 cursor-pointer text-slate-300">
                  <input
                    type="checkbox"
                    checked={includePreScan}
                    onChange={(e) => setIncludePreScan(e.target.checked)}
                    className="h-3.5 w-3.5 accent-renault-gold"
                  />
                  Incluir tabla comparativa (RESUELTO / PERSISTENTE / NUEVO)
                </label>
              </div>
            ) : (
              <p className="text-[11px] text-slate-400">
                No hay Pre-Scan guardado para este VIN. Guarde el escaneo inicial antes de reparar para generar la comparativa.
              </p>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 block">
              <span className="text-[11px] font-semibold text-slate-300">Taller / Técnico</span>
              <input
                type="text"
                value={workshopName}
                onChange={(e) => setWorkshopName(e.target.value)}
                className="w-full rounded-lg border border-renault-border bg-renault-slate px-2.5 py-1.5 text-xs text-white focus:border-renault-gold focus:outline-none"
              />
            </label>
            <label className="space-y-1 block">
              <span className="text-[11px] font-semibold text-slate-300">Kilometraje (km)</span>
              <input
                type="text"
                value={mileageKm}
                onChange={(e) => setMileageKm(e.target.value)}
                placeholder="ej. 142500"
                className="w-full rounded-lg border border-renault-border bg-renault-slate px-2.5 py-1.5 font-mono text-xs text-white focus:border-renault-gold focus:outline-none"
              />
            </label>
          </div>

          <label className="space-y-1 block">
            <span className="text-[11px] font-semibold text-slate-300">Observaciones</span>
            <textarea
              rows={3}
              value={technicianNotes}
              onChange={(e) => setTechnicianNotes(e.target.value)}
              placeholder="Trabajos realizados, hallazgos, pruebas en carretera..."
              className="w-full rounded-lg border border-renault-border bg-renault-slate px-2.5 py-1.5 text-xs text-white focus:border-renault-gold focus:outline-none resize-none"
            />
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-renault-border bg-renault-card px-3 py-1.5 text-xs text-slate-200 hover:border-slate-500"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={generating}
              onClick={() =>
                onGenerate({
                  workshopName,
                  mileageKm,
                  technicianNotes,
                  includePreScan: Boolean(preScan && includePreScan),
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg bg-renault-gold px-4 py-1.5 text-xs font-bold text-slate-950 hover:bg-yellow-300 disabled:opacity-40"
            >
              {generating ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FileDown className="h-3.5 w-3.5" />
              )}
              {generating ? 'Generando...' : 'Descargar PDF'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
