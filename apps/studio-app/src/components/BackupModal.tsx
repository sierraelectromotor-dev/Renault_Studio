import React from 'react';
import {
  AlertTriangle,
  Binary,
  CheckCircle2,
  Download,
  FolderOpen,
  GitCompare,
  HardDrive,
  Loader2,
  RotateCcw,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  hexToBytes,
  UdsSession,
  type BackupManager,
  type DidSnapshotEntry,
  type EcuBackupRecord,
  type UdsEngine,
} from '@renault-studio/core-uds';
import { downloadBackupFile, type PlatformBackupStorage } from '../storage/platform_backup';

interface BackupModalProps {
  open: boolean;
  onClose: () => void;
  backups: EcuBackupRecord[];
  storage: PlatformBackupStorage;
  uds?: UdsEngine | null;
  backupManager?: BackupManager | null;
  connected?: boolean;
  onBackupsChanged?: () => void;
  onInspectHex: (title: string, hex: string, subtitle?: string) => void;
}

interface DidDiffRow {
  did: string;
  name: string;
  backupHex: string;
  currentHex: string;
  status: 'same' | 'changed' | 'unreadable' | 'skipped';
}

export const BackupModal: React.FC<BackupModalProps> = ({
  open,
  onClose,
  backups,
  storage,
  uds = null,
  backupManager = null,
  connected = false,
  onBackupsChanged,
  onInspectHex,
}) => {
  const [folderMsg, setFolderMsg] = React.useState<string | null>(null);
  const [compareTargetId, setCompareTargetId] = React.useState<string | null>(null);
  const [diffRows, setDiffRows] = React.useState<DidDiffRow[]>([]);
  const [busyAction, setBusyAction] = React.useState<'comparing' | 'restoring' | null>(null);
  const [actionMsg, setActionMsg] = React.useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  React.useEffect(() => {
    if (!open) {
      setCompareTargetId(null);
      setDiffRows([]);
      setActionMsg(null);
    }
  }, [open]);

  if (!open) return null;

  const isStandardDid = (did: string) => /^[0-9A-Fa-f]{4}$/.test(did.trim());

  const handleCompare = async (b: EcuBackupRecord) => {
    if (!uds || !connected) return;
    setCompareTargetId(b.id);
    setBusyAction('comparing');
    setActionMsg(null);
    setDiffRows([]);
    try {
      await uds.selectEcu(b.txId, b.rxId, b.ecuName);
      const rows: DidDiffRow[] = [];
      for (const entry of b.dids) {
        const cleanDid = entry.did.trim().toUpperCase();
        if (!isStandardDid(cleanDid) || !entry.rawHex || entry.rawHex === '--') {
          rows.push({
            did: cleanDid,
            name: entry.name,
            backupHex: entry.rawHex || '--',
            currentHex: '--',
            status: 'skipped',
          });
          continue;
        }
        try {
          const cur = await uds.readDataByIdentifier(cleanDid);
          const same = cur.rawHex.toUpperCase() === entry.rawHex.toUpperCase();
          rows.push({
            did: cleanDid,
            name: entry.name,
            backupHex: entry.rawHex.toUpperCase(),
            currentHex: cur.rawHex.toUpperCase(),
            status: same ? 'same' : 'changed',
          });
        } catch {
          rows.push({
            did: cleanDid,
            name: entry.name,
            backupHex: entry.rawHex.toUpperCase(),
            currentHex: 'No legible',
            status: 'unreadable',
          });
        }
      }
      setDiffRows(rows);
    } catch (err) {
      setActionMsg({ tone: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRestoreChanged = async (b: EcuBackupRecord) => {
    if (!uds || !backupManager || !connected) return;
    const toRestore = diffRows.filter((r) => r.status === 'changed');
    if (toRestore.length === 0) return;

    setBusyAction('restoring');
    setActionMsg(null);
    try {
      await uds.selectEcu(b.txId, b.rxId, b.ecuName);
      const preDids: DidSnapshotEntry[] = toRestore.map((r) => ({
        did: r.did,
        name: `${r.name} (pre-restore)`,
        rawHex: r.currentHex,
      }));
      await backupManager.createMandatoryBackup({
        vin: b.vin,
        brandPackage: b.brandPackage,
        ecuId: b.ecuId,
        ecuName: b.ecuName,
        txId: b.txId,
        rxId: b.rxId,
        operationReason: `Safety backup before restoring ${b.id}`,
        dids: preDids,
      });

      try {
        await uds.diagnosticSessionControl(UdsSession.RenaultSupplier);
      } catch {
        await uds.diagnosticSessionControl(UdsSession.ExtendedDiagnostic);
      }

      for (const row of toRestore) {
        await uds.writeDataByIdentifier(row.did, row.backupHex);
      }
      onBackupsChanged?.();
      setActionMsg({
        tone: 'ok',
        text: `Restaurados ${toRestore.length} DID(s) correctamente (se creó respaldo previo de seguridad).`,
      });
      await handleCompare(b);
    } catch (err) {
      setActionMsg({ tone: 'err', text: err instanceof Error ? err.message : String(err) });
      setBusyAction(null);
    }
  };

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
                    {connected && uds && b.dids.length > 0 && (
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => handleCompare(b)}
                        title="Comparar DIDs actuales de la ECU contra este respaldo y restaurar diferencias"
                        className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-40"
                      >
                        <GitCompare className="h-3 w-3" />
                        Comparar
                      </button>
                    )}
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

                {compareTargetId === b.id && (
                  <div className="mt-2 rounded-lg border border-renault-border bg-[#0A0F18] p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
                        Comparativa: Respaldo vs ECU Actual
                      </span>
                      {busyAction === 'comparing' && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-renault-gold">
                          <Loader2 className="h-3 w-3 animate-spin" /> Leyendo DIDs...
                        </span>
                      )}
                      {diffRows.some((r) => r.status === 'changed') && busyAction === null && (
                        <button
                          type="button"
                          onClick={() => handleRestoreChanged(b)}
                          className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1 text-[11px] font-bold text-slate-950 hover:bg-amber-400"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Restaurar {diffRows.filter((r) => r.status === 'changed').length} DID(s) diferentes
                        </button>
                      )}
                      {busyAction === 'restoring' && (
                        <span className="inline-flex items-center gap-1 text-[11px] text-amber-300">
                          <Loader2 className="h-3 w-3 animate-spin" /> Restaurando...
                        </span>
                      )}
                    </div>

                    {actionMsg && (
                      <div
                        className={`rounded border px-2.5 py-1.5 text-[11px] ${
                          actionMsg.tone === 'ok'
                            ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                            : 'border-rose-500/40 bg-rose-500/10 text-rose-200'
                        }`}
                      >
                        {actionMsg.text}
                      </div>
                    )}

                    {diffRows.length > 0 && (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left font-mono text-[10px]">
                          <thead className="text-slate-400 border-b border-slate-800">
                            <tr>
                              <th className="py-1 pr-2">DID</th>
                              <th className="py-1 pr-2">Parámetro</th>
                              <th className="py-1 pr-2">Respaldo</th>
                              <th className="py-1 pr-2">Actual</th>
                              <th className="py-1">Estado</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/60">
                            {diffRows.map((r) => (
                              <tr
                                key={r.did}
                                className={r.status === 'changed' ? 'bg-amber-500/10' : ''}
                              >
                                <td className="py-1 pr-2 text-amber-300">{r.did}</td>
                                <td className="py-1 pr-2 font-sans text-slate-300">{r.name}</td>
                                <td className="py-1 pr-2 text-emerald-300 break-all">{r.backupHex}</td>
                                <td className="py-1 pr-2 text-sky-300 break-all">{r.currentHex}</td>
                                <td className="py-1">
                                  {r.status === 'same' && (
                                    <span className="inline-flex items-center gap-0.5 text-emerald-400">
                                      <CheckCircle2 className="h-3 w-3" /> Igual
                                    </span>
                                  )}
                                  {r.status === 'changed' && (
                                    <span className="inline-flex items-center gap-0.5 text-amber-300 font-bold">
                                      <AlertTriangle className="h-3 w-3" /> Diferente
                                    </span>
                                  )}
                                  {r.status === 'unreadable' && (
                                    <span className="text-rose-400">Error</span>
                                  )}
                                  {r.status === 'skipped' && (
                                    <span className="text-slate-500">Omitido</span>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
