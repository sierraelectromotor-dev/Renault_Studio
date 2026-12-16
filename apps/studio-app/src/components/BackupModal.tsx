import React from 'react';
import {
  Binary,
  Download,
  FolderOpen,
  HardDrive,
  ShieldCheck,
  X,
} from 'lucide-react';
import { hexToBytes, type EcuBackupRecord } from '@renault-studio/core-uds';
import { downloadBackupFile, type PlatformBackupStorage } from '../storage/platform_backup';

interface BackupModalProps {
  open: boolean;
  onClose: () => void;
  backups: EcuBackupRecord[];
  storage: PlatformBackupStorage;
  onInspectHex: (title: string, hex: string, subtitle?: string) => void;
}

export const BackupModal: React.FC<BackupModalProps> = ({
  open,
  onClose,
  backups,
  storage,
  onInspectHex,
}) => {
  const [folderMsg, setFolderMsg] = React.useState<string | null>(null);

  if (!open) return null;

  const handleChooseFolder = async () => {
    setFolderMsg(null);
    try {
      const name = await storage.selectDesktopBackupFolder();
      if (name) {
        setFolderMsg(`Carpeta vinculada: "${name}". Los nuevos respaldos .json y .bin se guardarán automáticamente ahí.`);
      }
    } catch (err) {
      setFolderMsg(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="flex max-h-[85vh] w-full max-w-3xl flex-col rounded-2xl border border-renault-border bg-renault-panel shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between border-b border-renault-border bg-renault-card px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="h-5 w-5 text-renault-gold" />
            <div>
              <h2 className="text-sm font-bold text-white">
                Bóveda de Respaldos Automáticos (.json / .bin)
              </h2>
              <p className="text-[11px] text-slate-400">Destino actual: {storage.storageName}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="border-b border-renault-border bg-[#0C121E] px-5 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] text-slate-400">
            Todo procedimiento de escritura genera obligatoriamente un snapshot con integridad CRC32.
          </span>
          <button
            onClick={handleChooseFolder}
            className="inline-flex items-center gap-1.5 rounded-lg border border-renault-gold/40 bg-renault-gold/10 px-3 py-1.5 text-xs font-semibold text-renault-gold hover:bg-renault-gold/20"
          >
            <FolderOpen className="h-3.5 w-3.5" />
            Vincular Carpeta Local (PC)
          </button>
        </div>

        {folderMsg && (
          <div className="bg-sky-500/10 border-b border-sky-500/30 px-5 py-2 text-xs text-sky-200">
            {folderMsg}
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-4 space-y-2.5">
          {backups.length === 0 ? (
            <div className="py-12 text-center text-slate-500 text-xs">
              <HardDrive className="h-8 w-8 mx-auto mb-2 text-slate-600" />
              Aún no se han generado respaldos. Ejecute cualquier asistente de escritura para crear uno automáticamente.
            </div>
          ) : (
            backups.map((b) => (
              <div
                key={b.id}
                className="rounded-xl border border-renault-border bg-renault-card/80 p-3.5 space-y-2"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold text-white">{b.ecuName}</div>
                    <div className="font-mono text-[11px] text-amber-300">{b.operationReason}</div>
                    <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                      VIN: {b.vin} · TX {b.txId}/RX {b.rxId} · CRC32: {b.crc32} ·{' '}
                      {new Date(b.createdAtIso).toLocaleString('es-ES')}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      onClick={() => {
                        onInspectHex(
                          `Respaldo ${b.binFileName}`,
                          b.rawDumpHex,
                          `${b.ecuName} · CRC32 ${b.crc32}`
                        );
                        onClose();
                      }}
                      className="inline-flex items-center gap-1 rounded border border-renault-border bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:border-renault-gold/60"
                    >
                      <Binary className="h-3 w-3 text-renault-gold" />
                      Hex
                    </button>
                    <button
                      onClick={() =>
                        downloadBackupFile(
                          b.jsonFileName,
                          JSON.stringify(b, null, 2),
                          'application/json'
                        )
                      }
                      className="inline-flex items-center gap-1 rounded border border-renault-border bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:border-renault-gold/60"
                    >
                      <Download className="h-3 w-3 text-sky-400" />
                      .JSON
                    </button>
                    <button
                      onClick={() =>
                        downloadBackupFile(
                          b.binFileName,
                          hexToBytes(b.rawDumpHex),
                          'application/octet-stream'
                        )
                      }
                      className="inline-flex items-center gap-1 rounded border border-renault-border bg-slate-800 px-2.5 py-1 text-[11px] text-slate-200 hover:border-renault-gold/60"
                    >
                      <Download className="h-3 w-3 text-emerald-400" />
                      .BIN
                    </button>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
