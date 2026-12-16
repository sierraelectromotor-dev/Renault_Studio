import React from 'react';
import { Send, Terminal, Trash2 } from 'lucide-react';
import type { UdsLogEntry } from '@renault-studio/core-uds';

interface UdsConsoleProps {
  logs: UdsLogEntry[];
  onClear: () => void;
  connected: boolean;
  onSendManualUds: (hexPayload: string) => Promise<void>;
  onInspectHex: (title: string, hex: string, subtitle?: string) => void;
}

export const UdsConsole: React.FC<UdsConsoleProps> = ({
  logs,
  onClear,
  connected,
  onSendManualUds,
  onInspectHex,
}) => {
  const [commandInput, setCommandInput] = React.useState('22F190');
  const [sending, setSending] = React.useState(false);
  const [filter, setFilter] = React.useState('');
  const listContainerRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    const el = listContainerRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [logs.length]);

  const filtered = React.useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return logs;
    return logs.filter(
      (l) =>
        l.payloadHex.toLowerCase().includes(q) ||
        l.serviceName.toLowerCase().includes(q) ||
        l.summary.toLowerCase().includes(q) ||
        l.ecuName.toLowerCase().includes(q)
    );
  }, [logs, filter]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commandInput.trim() || !connected || sending) return;
    setSending(true);
    try {
      await onSendManualUds(commandInput.trim());
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex flex-col rounded-xl border border-renault-border bg-renault-panel overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-renault-border bg-renault-card/70 px-3.5 py-2">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-renault-gold" />
          <h3 className="text-xs font-bold text-white">Consola de Protocolo UDS / ISO-TP</h3>
          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
            {logs.length} tramas
          </span>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filtrar servicio / hex / NRC..."
            className="rounded border border-renault-border bg-renault-slate px-2 py-1 text-[11px] text-slate-200 placeholder:text-slate-500 focus:border-renault-gold focus:outline-none w-44"
          />
          <button
            onClick={onClear}
            className="inline-flex items-center gap-1 rounded border border-renault-border bg-slate-800 px-2 py-1 text-[11px] text-slate-300 hover:text-white"
          >
            <Trash2 className="h-3 w-3" />
            Limpiar
          </button>
        </div>
      </div>

      {/* Live Frame List */}
      <div
        ref={listContainerRef}
        className="h-52 overflow-y-auto bg-[#080C13] p-2.5 font-mono text-[11px] space-y-1"
      >
        {filtered.length === 0 ? (
          <div className="py-10 text-center text-slate-500">
            Sin tráfico UDS registrado. Conéctese al Simulador o a una interfaz vLinker para ver tramas TX/RX en tiempo real.
          </div>
        ) : (
          filtered.map((entry) => {
            const time = new Date(entry.timestamp).toLocaleTimeString('es-ES', {
              hour12: false,
              hour: '2-digit',
              minute: '2-digit',
              second: '2-digit',
            });
            const badgeStyle =
              entry.direction === 'TX'
                ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
                : entry.direction === 'RX'
                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                : entry.direction === 'ERROR'
                ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                : 'bg-slate-700/50 text-slate-300 border-slate-600';

            return (
              <div
                key={entry.id}
                onClick={() => {
                  if (/^[0-9A-F]+$/i.test(entry.payloadHex) && entry.payloadHex.length >= 2) {
                    onInspectHex(
                      `Trama ${entry.direction} — ${entry.serviceName}`,
                      entry.payloadHex,
                      `${entry.ecuName} (TX ${entry.txId} / RX ${entry.rxId})`
                    );
                  }
                }}
                className="flex items-start gap-2 rounded px-1.5 py-0.5 hover:bg-slate-800/60 cursor-pointer"
              >
                <span className="text-slate-500 shrink-0">{time}</span>
                <span
                  className={`rounded border px-1 text-[10px] font-bold shrink-0 ${badgeStyle}`}
                >
                  {entry.direction}
                </span>
                <span className="text-amber-300/90 shrink-0">
                  {entry.direction === 'TX' ? entry.txId : entry.rxId}
                </span>
                <span className="text-white font-semibold break-all">{entry.payloadHex}</span>
                <span className="text-slate-400 truncate">— {entry.summary}</span>
              </div>
            );
          })
        )}
      </div>

      {/* Manual UDS Sender */}
      <form
        onSubmit={handleSubmit}
        className="flex items-center gap-2 border-t border-renault-border bg-renault-card/50 p-2"
      >
        <span className="font-mono text-[11px] text-amber-400 pl-1">UDS&gt;</span>
        <input
          type="text"
          value={commandInput}
          onChange={(e) => setCommandInput(e.target.value.toUpperCase())}
          disabled={!connected || sending}
          placeholder="Ej: 22F190, 1003, 1902FF, 3E00..."
          className="flex-1 rounded border border-renault-border bg-renault-slate px-2.5 py-1.5 font-mono text-xs text-white focus:border-renault-gold focus:outline-none disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={!connected || sending}
          className="inline-flex items-center gap-1.5 rounded bg-renault-gold px-3 py-1.5 text-xs font-bold text-slate-950 hover:bg-yellow-300 disabled:opacity-40"
        >
          <Send className="h-3.5 w-3.5" />
          Enviar
        </button>
      </form>
    </div>
  );
};
