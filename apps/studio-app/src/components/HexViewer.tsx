import React from 'react';
import { Binary, Copy, Check } from 'lucide-react';
import { hexToBytes } from '@renault-studio/core-uds';

interface HexViewerProps {
  title: string;
  hexData: string;
  subtitle?: string;
}

export const HexViewer: React.FC<HexViewerProps> = ({ title, hexData, subtitle }) => {
  const [copied, setCopied] = React.useState(false);
  const bytes = React.useMemo(() => hexToBytes(hexData), [hexData]);

  const rows = React.useMemo(() => {
    const out: Array<{ offset: string; hexCols: string[]; ascii: string }> = [];
    for (let i = 0; i < bytes.length; i += 16) {
      const slice = bytes.slice(i, i + 16);
      const hexCols: string[] = [];
      let ascii = '';
      for (let j = 0; j < 16; j++) {
        if (j < slice.length) {
          const b = slice[j];
          hexCols.push(b.toString(16).toUpperCase().padStart(2, '0'));
          ascii += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.';
        } else {
          hexCols.push('  ');
          ascii += ' ';
        }
      }
      out.push({
        offset: i.toString(16).toUpperCase().padStart(6, '0'),
        hexCols,
        ascii,
      });
    }
    return out;
  }, [bytes]);

  const handleCopy = () => {
    navigator.clipboard?.writeText(hexData.toUpperCase()).catch(() => undefined);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="flex flex-col rounded-xl border border-renault-border bg-renault-panel overflow-hidden">
      <div className="flex items-center justify-between gap-2 border-b border-renault-border bg-renault-card/70 px-3.5 py-2">
        <div className="flex items-center gap-2 min-w-0">
          <Binary className="h-4 w-4 text-renault-gold shrink-0" />
          <div className="min-w-0">
            <h3 className="text-xs font-bold text-white truncate">{title}</h3>
            {subtitle && <p className="text-[11px] text-slate-400 truncate">{subtitle}</p>}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[10px] text-slate-300">
            {bytes.length} bytes
          </span>
          <button
            onClick={handleCopy}
            disabled={bytes.length === 0}
            className="inline-flex items-center gap-1 rounded border border-renault-border bg-slate-800/80 px-2 py-1 text-[11px] text-slate-200 hover:border-renault-gold/60 disabled:opacity-40"
          >
            {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
            {copied ? 'Copiado' : 'Copiar Hex'}
          </button>
        </div>
      </div>

      <div className="overflow-x-auto p-3 font-mono text-xs hex-grid max-h-64 overflow-y-auto">
        {rows.length === 0 ? (
          <div className="py-6 text-center text-slate-500 text-xs">
            Seleccione un DID, lectura UDS o respaldo .bin para inspeccionar su volcado hexadecimal.
          </div>
        ) : (
          <table className="w-full border-collapse">
            <thead>
              <tr className="text-[10px] text-slate-500 border-b border-renault-border/70">
                <th className="py-1 pr-3 text-left font-normal">OFFSET</th>
                <th className="py-1 pr-3 text-left font-normal">
                  00 01 02 03 04 05 06 07 &nbsp; 08 09 0A 0B 0C 0D 0E 0F
                </th>
                <th className="py-1 text-left font-normal">ASCII</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-renault-border/30">
              {rows.map((row) => (
                <tr key={row.offset} className="hover:bg-slate-800/40">
                  <td className="py-1 pr-3 text-amber-400/90 select-none">0x{row.offset}</td>
                  <td className="py-1 pr-3 whitespace-nowrap">
                    <span className="text-slate-200">
                      {row.hexCols.slice(0, 8).join(' ')}
                    </span>
                    <span className="mx-2 text-slate-600">·</span>
                    <span className="text-sky-200">
                      {row.hexCols.slice(8, 16).join(' ')}
                    </span>
                  </td>
                  <td className="py-1 text-emerald-300/90 whitespace-pre">{row.ascii}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
