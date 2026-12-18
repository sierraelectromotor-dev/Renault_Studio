/**
 * Native Renault DDT2000 / DDT4ALL / Renolink XML Parser & AutoIdent Matcher.
 *
 * 100% pure TypeScript (zero external dependencies) — runs both in Node.js (local C:\DDT2000data
 * index/API bridge) and in the browser (manual .xml upload on Windows/Android).
 *
 * Supports:
 * - Fast header/AutoIdent indexing across 3,000+ DDT2000 XML files
 * - Exact matching via 21 80 fingerprint (DiagVersion, Supplier, Soft, Version, TxId/RxId, Project)
 * - Full native Renault live data extraction (21 XX & 22 XXXX read requests)
 * - Exact DDT4ALL bit/byte extraction, Big/Little endian, two's-complement signed,
 *   (raw * Step + Offset) / DivideBy scaling, Enum lists, and ASCII/Hex fields
 * - Native Renault DTCDeviceIdentifier (16-bit) & DTCFailureType (8-bit FTB) dictionaries
 */

import { hexToBytes } from './backup_manager';
import { decodeIso15031Dtc } from './uds_engine';
import { translateDtcDescriptionToEnglish } from './dtc_translator';
import {
  classifyActuatorCategory,
  inferActuatorPrecondition,
  type ActuatorDefinition,
} from './actuators';

export interface DdtAutoIdent {
  diagVersion: string;
  supplier: string;
  soft: string;
  version: string;
}

export interface DdtIndexEntry {
  fileName: string;
  targetName: string;
  functionName: string;
  txId: string | null;
  rxId: string | null;
  baudRate: number;
  projects: string[];
  autoIdents: DdtAutoIdent[];
}

export type DdtParamCategory =
  | 'Motor'
  | 'Combustible'
  | 'Turbo y DPF'
  | 'Admisión y Escape'
  | 'Inmovilizador'
  | 'Eléctrico'
  | 'Carrocería'
  | 'Chasis / Frenos'
  | 'General';

export interface DdtLiveParameter {
  id: string;
  name: string;
  comment?: string;
  mnemonic?: string;
  requestName: string;
  /** Hex request payload to send (e.g. "222001" or "2101") */
  requestHex: string;
  /** Expected positive reply prefix (e.g. "622001" or "6101") */
  replyPrefix: string;
  /** 1-based byte position in the full positive UDS/KWP reply */
  firstByte: number;
  /** 0-based bit offset from MSB within firstByte */
  bitOffset: number;
  /** Bit length (1..32, or byteCount*8) */
  bitCount: number;
  signed: boolean;
  endian: 'Big' | 'Little';
  isAscii: boolean;
  isRawBytes: boolean;
  step: number;
  offset: number;
  divideBy: number;
  unit: string;
  enumMap?: Record<number, string>;
  numeric: boolean;
  decimals: number;
  category: DdtParamCategory;
}

export interface DdtEcuDatabase {
  fileName: string;
  targetName: string;
  functionName: string;
  txId: string | null;
  rxId: string | null;
  projects: string[];
  parameters: DdtLiveParameter[];
  /** Native Renault Output Control (0x30) actuators extracted from the DDT2000 XML */
  actuators: ActuatorDefinition[];
  /** Maps ISO 15031-6 5-char code (e.g. "P0530") or 4-hex ("0530") -> Renault description */
  dtcDevices: Record<string, string>;
  /** Maps 2-char FTB hex (e.g. "17") -> Renault failure type description */
  dtcFailureTypes: Record<string, string>;
}

export interface DdtMatchQuery {
  txId?: string;
  rxId?: string;
  supplier?: string;
  soft?: string;
  version?: string;
  diagVersion?: string;
  project?: string;
  partNumber?: string;
}

export interface DdtMatchCandidate {
  entry: DdtIndexEntry;
  score: number;
  /** Estimated compatibility percentage (0..100) for UI ranking */
  compatibilityPct: number;
  /** True for the #1 recommended definition */
  recommended?: boolean;
  matchReason: string;
}

function unescapeXml(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .trim();
}

function getAttr(tag: string, attrName: string): string | undefined {
  const re = new RegExp(`\\b${attrName}\\s*=\\s*"([^"]*)"`, 'i');
  const m = tag.match(re);
  return m ? unescapeXml(m[1]) : undefined;
}

function canIdDecimalToHex(decStr?: string): string | null {
  if (!decStr) return null;
  const n = parseInt(decStr, 10);
  if (Number.isNaN(n) || n <= 0) return null;
  return n.toString(16).toUpperCase().padStart(3, '0');
}

function normalizeDiagVersion(val?: string): string {
  if (!val) return '';
  const clean = val.trim().toUpperCase();
  if (/^[0-9A-F]{1,2}$/.test(clean) && /[A-F]/.test(clean)) {
    return parseInt(clean, 16).toString(10);
  }
  const num = parseInt(clean, 10);
  return Number.isNaN(num) ? clean : num.toString(10);
}

/**
 * Ultra-fast header-only parser for indexing thousands of DDT2000 XML files.
 * Only inspects up to the opening `<Datas>` tag so indexing 3,000+ files takes ~1 second.
 */
export function parseDdt2000Header(xmlContent: string, fileName: string): DdtIndexEntry {
  const datasPos = xmlContent.indexOf('<Datas');
  const header = datasPos > 0 ? xmlContent.slice(0, datasPos) : xmlContent.slice(0, 12000);

  const targetMatch = header.match(/<ddt:Target\b[^>]*>/i);
  const targetName = (targetMatch && getAttr(targetMatch[0], 'Name')) || fileName.replace(/\.xml$/i, '');

  const funcMatch = header.match(/<Function\b[^>]*>/i);
  const functionName = (funcMatch && getAttr(funcMatch[0], 'Name')) || 'ECU';

  const canMatch = header.match(/<CAN\b[^>]*>/i);
  const baudRate = parseInt((canMatch && getAttr(canMatch[0], 'BaudRate')) || '500000', 10) || 500000;

  const sendCanMatch = header.match(/<SendId>\s*<CANId\b[^>]*Value="(\d+)"/i);
  const recvCanMatch = header.match(/<ReceiveId>\s*<CANId\b[^>]*Value="(\d+)"/i);
  const txId = canIdDecimalToHex(sendCanMatch?.[1]);
  const rxId = canIdDecimalToHex(recvCanMatch?.[1]);

  const projects: string[] = [];
  const projBlock = header.match(/<Projects\b[^>]*>([\s\S]*?)<\/Projects>/i);
  if (projBlock) {
    const tagRe = /<([A-Za-z0-9_-]+)\s*\/>/g;
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(projBlock[1])) !== null) {
      projects.push(m[1]);
    }
  }

  const autoIdents: DdtAutoIdent[] = [];
  const aiBlock = header.match(/<AutoIdents>([\s\S]*?)<\/AutoIdents>/i);
  if (aiBlock) {
    const aiRe = /<AutoIdent\b[^>]*>/gi;
    let m: RegExpExecArray | null;
    while ((m = aiRe.exec(aiBlock[1])) !== null) {
      autoIdents.push({
        diagVersion: normalizeDiagVersion(getAttr(m[0], 'DiagVersion')),
        supplier: (getAttr(m[0], 'Supplier') ?? '').toUpperCase(),
        soft: (getAttr(m[0], 'Soft') ?? '').toUpperCase(),
        version: (getAttr(m[0], 'Version') ?? '').toUpperCase(),
      });
    }
  }

  return {
    fileName,
    targetName,
    functionName,
    txId,
    rxId,
    baudRate,
    projects,
    autoIdents,
  };
}

const PROJECT_CODE_ALIASES: Record<string, string[]> = {
  d23: ['d23', 'u23', 'x60a', 'x60b', 'h60a', 'h60b'],
  xjd: ['xjd', 'hjd'],
  h79: ['h79', 'hs', 'x79'],
  x52: ['x52', 'l52', 'b52', 'k52'],
  x62: ['x62', 'x62ph2'],
  x70: ['x70'],
  x82: ['x82'],
  x95: ['x95', 'b95', 'k95', 'l38'],
};

/**
 * Matches a connected ECU's identification fingerprint (from 21 80 / 21 83 / F187 / TX/RX / model)
 * against the DDT2000 index, returning ranked candidates.
 */
export function matchDdtIndexEntries(
  entries: DdtIndexEntry[],
  query: DdtMatchQuery,
  limit = 60
): DdtMatchCandidate[] {
  const qTx = query.txId?.trim().toUpperCase();
  const qRx = query.rxId?.trim().toUpperCase();
  const qSup = query.supplier?.trim().toUpperCase();
  const qSoft = query.soft?.trim().toUpperCase();
  const qVer = query.version?.trim().toUpperCase();
  const qPart = query.partNumber?.trim().toUpperCase();
  const qDiag = query.diagVersion ? normalizeDiagVersion(query.diagVersion) : '';
  const qProj = query.project?.trim().toLowerCase();
  const projAliases = qProj ? PROJECT_CODE_ALIASES[qProj] ?? [qProj] : [];
  const isNissanEcu =
    (qSup ? ['427', 'FT2', '139', '278', 'A64'].includes(qSup) : false) ||
    (qPart ? /^4K[A-Z0-9]{2,3}$|^5J[A-Z0-9]{2,3}$|^X68[A-Z0-9]{2}$/.test(qPart) : false);
  const isAlaskanContext = qProj === 'd23' || isNissanEcu;
  const isCan11BitTx = Boolean(qTx && /^[0-9A-F]{3}$/.test(qTx));

  const scored: DdtMatchCandidate[] = [];

  for (const entry of entries) {
    let score = 0;
    const reasons: string[] = [];

    if (qTx) {
      if (isCan11BitTx && !entry.txId) continue; // Skip CAN bus catalog / non-addressed XMLs
      if (entry.txId && entry.txId !== qTx) continue; // Wrong CAN TX bus address
      if (entry.txId === qTx) score += 20;
    }
    if (qRx && entry.rxId && entry.rxId === qRx) {
      score += 10;
    }

    const targetLower = `${entry.targetName} ${entry.fileName}`.toLowerCase();
    const targetUpper = targetLower.toUpperCase();

    if (projAliases.length > 0) {
      const matchedProj =
        entry.projects.some((p) => {
          const pl = p.toLowerCase();
          return projAliases.some((a) => pl === a || pl.startsWith(a));
        }) || projAliases.some((a) => targetLower.includes(a));
      if (matchedProj) {
        score += 35;
        reasons.push(`Proyecto ${qProj!.toUpperCase()}`);
      }
    }

    if (isNissanEcu) {
      if (/^N_|N_H60|H60A|H60B|NISSAN/.test(targetUpper)) {
        score += 25;
        reasons.push('Plataforma Nissan');
      } else if (/EMS31|S3000|ME17|VALEO/.test(targetUpper)) {
        score -= 10;
      }
    }

    // Renault Alaskan (D23) / Navara TCM (TX 7E1) uses JATCO JR710E (RE7R01A) 7AT,
    // NOT Mercedes-Benz X-Class 470 VGS4-NAG2 (which also carries project tag x60B).
    if (isAlaskanContext && qTx === '7E1') {
      if (/N_H60B_TCM/i.test(targetUpper)) {
        score += 45;
        reasons.push('TCM 7AT JR710E / RE7R01A');
      } else if (/N_H60A_.*(CVT|TCM)/i.test(targetUpper)) {
        score += 35;
        reasons.push('TCM 7AT JR710E (19MY)');
      } else if (/VGS4NAG2|NAG2|470_VGS/i.test(targetUpper)) {
        score -= 35;
        reasons.push('Mercedes X-Class (no JR710E)');
      }
    }

    if (qPart && qPart.length >= 4 && targetUpper.includes(qPart)) {
      score += 40;
      reasons.push(`Ref ${qPart}`);
    }

    // Score AutoIdents
    let bestAiScore = 0;
    let bestAiReason = '';
    for (const ai of entry.autoIdents) {
      let aiScore = 0;
      const parts: string[] = [];
      if (qSup && ai.supplier === qSup) {
        aiScore += 30;
        parts.push(`Sup ${ai.supplier}`);
      }
      if (qSoft && ai.soft === qSoft) {
        aiScore += 55;
        parts.push(`Soft ${ai.soft}`);
      }
      if (qVer && ai.version === qVer) {
        aiScore += 30;
        parts.push(`Ver ${ai.version}`);
      } else if (qVer && ai.version && qVer.slice(0, 2) === ai.version.slice(0, 2)) {
        aiScore += 10;
      }
      if (qDiag && ai.diagVersion === qDiag) {
        aiScore += 15;
        parts.push(`Diag ${ai.diagVersion}`);
      }
      if (aiScore > bestAiScore) {
        bestAiScore = aiScore;
        bestAiReason = parts.join(' · ');
      }
    }

    if (bestAiScore > 0) {
      score += bestAiScore;
      reasons.push(bestAiReason);
    }

    // Filename/Target soft hint bonus if AutoIdents didn't list exact version
    if (qSoft && qSoft !== '0000' && targetUpper.includes(qSoft)) {
      score += 15;
    }

    // Keep all same-TX candidates available (minimum score 20 when TX matches)
    if (score >= 20) {
      const compatibilityPct = Math.max(15, Math.min(99, Math.round((score / 150) * 100)));
      scored.push({
        entry,
        score,
        compatibilityPct,
        matchReason: reasons.join(' | ') || entry.functionName,
      });
    }
  }

  scored.sort((a, b) => b.score - a.score || b.entry.fileName.localeCompare(a.entry.fileName));
  const top = scored.slice(0, limit);
  if (top.length > 0) {
    top[0] = { ...top[0], recommended: true };
  }
  return top;
}

function classifyDdtParameter(name: string, comment?: string): DdtParamCategory {
  const txt = `${name} ${comment ?? ''}`.toLowerCase();
  if (/dpf|fap|pf |soot|suie|turbo|boost|sural|vgt|wastegate|exhaust|echap|egt|nox|scr|urea|adblue|cata/.test(txt)) {
    return 'Turbo y DPF';
  }
  if (/rail|fuel|carbur|inject|diesel|gasoil|common|pression.*carb|debit.*inj/.test(txt)) {
    return 'Combustible';
  }
  if (/egr|maf|map|air|admis|intake|throttl|papillon|baro|atmosph|lambda|oxygen|o2/.test(txt)) {
    return 'Admisión y Escape';
  }
  if (/\bimmo|immobilizer|antid[eé]m|verrou logiciel|protected state|[eé]tat prot[eé]g[eé]|cranking.*autori|\bkey\b|\bcl[eé]\b|transpond|virgin|vierge|verlog|\buch\b|start.*auth|code.*anti/.test(txt)) {
    return 'Inmovilizador';
  }
  if (/batt|volt|tens|altern|relay|relais|glow|pr[eé]chauf|bougie|supply|alim|5v/.test(txt)) {
    return 'Eléctrico';
  }
  if (/speed|rpm|r[eé]gime|coolant|eau|huile|oil|torque|couple|pedal|p[eé]dale|crank|vileb|cam|aac|clutch|embray|brake|frein|odomet|distance|mileage|kilom|engine|moteur/.test(txt)) {
    return 'Motor';
  }
  if (/abs|esp|wheel|roue|steer|volant|angle|airbag|crash|pretens/.test(txt)) {
    return 'Chasis / Frenos';
  }
  if (/door|porte|wiper|essuie|light|feu|lamp|ac |a\/c|clim|cabin|window|vitre|lock/.test(txt)) {
    return 'Carrocería';
  }
  return 'General';
}

interface ParsedDataDef {
  name: string;
  comment?: string;
  mnemonic?: string;
  bitCount: number;
  signed: boolean;
  endian?: 'Big' | 'Little';
  isAscii: boolean;
  isRawBytes: boolean;
  step: number;
  offset: number;
  divideBy: number;
  unit: string;
  enumMap?: Record<number, string>;
  hasScaled: boolean;
}

function inferDecimals(step: number, divideBy: number): number {
  const effective = step / (divideBy || 1);
  if (Number.isInteger(effective)) return 0;
  if (effective >= 0.1) return 1;
  if (effective >= 0.01) return 2;
  return 3;
}

/**
 * Full DDT2000 ECU XML parser.
 * Extracts ALL readable live data parameters (21 XX / 22 XXXX) + DTC device & failure type dictionaries.
 */
export function parseDdt2000EcuXml(xmlContent: string, fileName: string): DdtEcuDatabase {
  const header = parseDdt2000Header(xmlContent, fileName);

  // 1. Parse <Datas> definitions
  const dataDefs = new Map<string, ParsedDataDef>();
  const dtcDevices: Record<string, string> = {};
  const dtcFailureTypes: Record<string, string> = {};
  const actuators: ActuatorDefinition[] = [];
  const seenActuatorKeys = new Set<string>();

  const datasStart = xmlContent.indexOf('<Datas');
  const datasEnd = xmlContent.indexOf('</Datas>');
  const datasSection =
    datasStart >= 0 && datasEnd > datasStart ? xmlContent.slice(datasStart, datasEnd) : '';

  const dataBlockRe = /<Data\s+Name="([^"]+)"[^>]*>([\s\S]*?)<\/Data>/g;
  let dm: RegExpExecArray | null;
  while ((dm = dataBlockRe.exec(datasSection)) !== null) {
    const name = unescapeXml(dm[1]);
    const body = dm[2];

    const commentMatch = body.match(/<Comment>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/Comment>/i);
    const comment = commentMatch ? unescapeXml(commentMatch[1]) : undefined;
    const mnemMatch = body.match(/<Mnemonic>([^<]*)<\/Mnemonic>/i);
    const mnemonic = mnemMatch ? unescapeXml(mnemMatch[1]) : undefined;

    let bitCount = 8;
    let signed = false;
    let endian: 'Big' | 'Little' | undefined;
    let isAscii = false;
    let isRawBytes = false;
    let step = 1;
    let offset = 0;
    let divideBy = 1;
    let unit = '';
    let hasScaled = false;
    let enumMap: Record<number, string> | undefined;

    const bytesMatch = body.match(/<Bytes\b[^>]*>/i);
    const bitsMatch = body.match(/<Bits\b[^>]*>/i);

    if (bytesMatch) {
      const cnt = parseInt(getAttr(bytesMatch[0], 'count') || '1', 10);
      bitCount = Math.max(1, cnt) * 8;
      isAscii = getAttr(bytesMatch[0], 'ascii') === '1';
      isRawBytes = !isAscii;
    }

    if (bitsMatch) {
      const cnt = parseInt(getAttr(bitsMatch[0], 'count') || '8', 10);
      bitCount = Math.max(1, cnt);
      signed = getAttr(bitsMatch[0], 'signed') === '1';
      const e = getAttr(bitsMatch[0], 'endian');
      if (e === 'Little' || e === 'Big') endian = e;
    }

    const scaledMatch = body.match(/<Scaled\b[^>]*>/i);
    if (scaledMatch) {
      hasScaled = true;
      unit = getAttr(scaledMatch[0], 'Unit') ?? '';
      const s = parseFloat(getAttr(scaledMatch[0], 'Step') ?? '1');
      const o = parseFloat(getAttr(scaledMatch[0], 'Offset') ?? '0');
      const d = parseFloat(getAttr(scaledMatch[0], 'DivideBy') ?? '1');
      step = Number.isFinite(s) && s !== 0 ? s : 1;
      offset = Number.isFinite(o) ? o : 0;
      divideBy = Number.isFinite(d) && d !== 0 ? d : 1;
    }

    const listMatch = body.match(/<List>([\s\S]*?)<\/List>/i);
    if (listMatch) {
      const map: Record<number, string> = {};
      const itemRe = /<Item\b[^>]*>/gi;
      let im: RegExpExecArray | null;
      while ((im = itemRe.exec(listMatch[1])) !== null) {
        const valStr = getAttr(im[0], 'Value');
        const text = getAttr(im[0], 'Text');
        if (valStr !== undefined && text !== undefined) {
          const v = parseInt(valStr, 10);
          if (!Number.isNaN(v)) {
            map[v] = text;
          }
        }
      }
      if (Object.keys(map).length > 0) {
        enumMap = map;
      }
    }

    // Extract Renault native DTC descriptions if this Data is DTCDeviceIdentifier / FirstDTC / DTCFailureType
    if (
      enumMap &&
      (name === 'DTCDeviceIdentifier' || name === 'FirstDTC' || name === 'DTCDeviceAndFailureTypeOBD')
    ) {
      for (const [valNumStr, text] of Object.entries(enumMap)) {
        const valNum = Number(valNumStr);
        if (valNum >= 0 && valNum <= 0xffff) {
          const hi = (valNum >> 8) & 0xff;
          const lo = valNum & 0xff;
          const { code } = decodeIso15031Dtc(hi, lo, 0);
          const hex4 = valNum.toString(16).toUpperCase().padStart(4, '0');
          const translated = translateDtcDescriptionToEnglish(text);
          if (!dtcDevices[code]) dtcDevices[code] = translated;
          if (!dtcDevices[hex4]) dtcDevices[hex4] = translated;
        }
      }
    }
    if (enumMap && name === 'DTCFailureType') {
      for (const [valNumStr, text] of Object.entries(enumMap)) {
        const valNum = Number(valNumStr);
        if (valNum >= 0 && valNum <= 0xff) {
          const ftbHex = valNum.toString(16).toUpperCase().padStart(2, '0');
          dtcFailureTypes[ftbHex] = translateDtcDescriptionToEnglish(text);
        }
      }
    }

    // Extract native Renault Output Control (Service 0x30) actuator lists
    if (
      enumMap &&
      /^(Output\s*(?:Temporary|Permanent)\s*Control\s*List|Output(?:Temporary|Permanent)ControlList)$/i.test(
        name
      )
    ) {
      const isPermanent = /permanent/i.test(name);
      const startCmd = isPermanent ? '20' : '00';
      for (const [valNumStr, text] of Object.entries(enumMap)) {
        const valNum = Number(valNumStr);
        if (valNum <= 0 || valNum > 0xfe) continue;
        const lidHex = valNum.toString(16).toUpperCase().padStart(2, '0');
        const dedupKey = `kwp_30:${lidHex}`;
        if (seenActuatorKeys.has(dedupKey)) continue;
        seenActuatorKeys.add(dedupKey);

        const translatedName = translateDtcDescriptionToEnglish(text);
        const cylMatch = translatedName.match(/(?:fuel\s+)?injector\s*([1-4])\b/i);
        actuators.push({
          id: `ddt_act_${lidHex}`,
          name: translatedName,
          category: classifyActuatorCategory(translatedName, header.txId),
          protocol: 'kwp_30',
          localIdHex: lidHex,
          controlMode: isPermanent ? 'permanent' : 'temporary',
          startHex: `30${lidHex}${startCmd}`,
          statusHex: `30${lidHex}01`,
          stopHex: `30${lidHex}11`,
          precondition: inferActuatorPrecondition(translatedName, lidHex),
          cylinderNumber: cylMatch ? Number(cylMatch[1]) : undefined,
          source: 'ddt2000',
        });
      }
    }

    dataDefs.set(name, {
      name,
      comment,
      mnemonic,
      bitCount,
      signed,
      endian,
      isAscii,
      isRawBytes,
      step,
      offset,
      divideBy,
      unit,
      enumMap,
      hasScaled,
    });
  }

  // 2. Parse <Requests> to extract all readable 21 XX and 22 XXXX live parameters
  const reqStart = xmlContent.indexOf('<Requests');
  const reqEnd = xmlContent.indexOf('</Requests>');
  const reqSection =
    reqStart >= 0 && reqEnd > reqStart ? xmlContent.slice(reqStart, reqEnd) : '';

  const reqHeaderMatch = reqSection.match(/<Requests\b[^>]*>/i);
  const defaultEndian: 'Big' | 'Little' =
    reqHeaderMatch && getAttr(reqHeaderMatch[0], 'Endian') === 'Little' ? 'Little' : 'Big';

  const parameters: DdtLiveParameter[] = [];
  const seenKeys = new Set<string>();

  const reqBlockRe = /<Request\s+Name="([^"]+)"[^>]*>([\s\S]*?)<\/Request>/g;
  let rm: RegExpExecArray | null;
  while ((rm = reqBlockRe.exec(reqSection)) !== null) {
    const reqName = unescapeXml(rm[1]);
    const reqBody = rm[2];

    const sentMatch = reqBody.match(/<SentBytes>([0-9A-Fa-f\s]+)<\/SentBytes>/i);
    if (!sentMatch) continue;
    const sentHex = sentMatch[1].replace(/\s+/g, '').toUpperCase();

    // Only keep safe read requests: UDS 22 XXXX (6 hex chars) or KWP 21 XX (4 hex chars)
    const isUds22 = sentHex.startsWith('22') && sentHex.length === 6;
    const isKwp21 = sentHex.startsWith('21') && sentHex.length === 4;
    if (!isUds22 && !isKwp21) continue;

    // Skip identification/history/snapshot/bitmask-meta requests
    if (
      /^21(80|81|82|83|84|F0|F1|F2|F3|F4|F5|F6|F7|F8|F9|FA|FB|FC|FD|FE|FF)$/i.test(sentHex) ||
      /^22F1(8[0-9A-F]|9[0-9A-F])$/i.test(sentHex) ||
      /History\.Ident|Snapshot|FreezeFrame|DataWrite|DIDs supported in range/i.test(reqName)
    ) {
      continue;
    }

    const recvMatch = reqBody.match(/<Received\b[^>]*>([\s\S]*?)<\/Received>/i);
    if (!recvMatch) continue;
    const recvBody = recvMatch[1];

    const replyPrefix = isUds22
      ? `62${sentHex.slice(2)}`
      : `61${sentHex.slice(2)}`;

    const itemRe = /<DataItem\b[^>]*>/gi;
    let dim: RegExpExecArray | null;
    while ((dim = itemRe.exec(recvBody)) !== null) {
      const itemTag = dim[0];
      const dataName = getAttr(itemTag, 'Name');
      if (!dataName) continue;

      const def = dataDefs.get(dataName);
      if (!def) continue;

      // Skip DID-support bitmask meta items and huge raw hex blobs (> 8 bytes non-ASCII)
      if (/DIDs supported in range/i.test(def.name)) continue;
      if (def.isRawBytes && def.bitCount > 64) continue;

      const firstByte = parseInt(getAttr(itemTag, 'FirstByte') || (isUds22 ? '4' : '3'), 10);
      const bitOffset = parseInt(getAttr(itemTag, 'BitOffset') || '0', 10);
      const itemEndianAttr = getAttr(itemTag, 'Endian');
      const endian: 'Big' | 'Little' =
        itemEndianAttr === 'Little' || itemEndianAttr === 'Big'
          ? itemEndianAttr
          : def.endian ?? defaultEndian;

      const dedupKey = `${sentHex}:${firstByte}:${bitOffset}:${dataName}`;
      if (seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);

      const numeric = !def.isAscii && !def.isRawBytes && !def.enumMap && (def.hasScaled || def.bitCount <= 32);
      const decimals = numeric ? inferDecimals(def.step, def.divideBy) : 0;

      parameters.push({
        id: `ddt_${sentHex}_${firstByte}_${bitOffset}`,
        name: def.name,
        comment: def.comment,
        mnemonic: def.mnemonic,
        requestName: reqName,
        requestHex: sentHex,
        replyPrefix,
        firstByte,
        bitOffset,
        bitCount: def.bitCount,
        signed: def.signed,
        endian,
        isAscii: def.isAscii,
        isRawBytes: def.isRawBytes,
        step: def.step,
        offset: def.offset,
        divideBy: def.divideBy,
        unit: def.unit === '-' ? '' : def.unit,
        enumMap: def.enumMap,
        numeric,
        decimals,
        category: classifyDdtParameter(def.name, def.comment),
      });
    }
  }

  // Order workshop-critical live sensors first (Engine speed, coolant, rail, boost, battery, odometer, etc.)
  const categoryRank: Record<DdtParamCategory, number> = {
    Motor: 1,
    Combustible: 2,
    'Turbo y DPF': 3,
    'Admisión y Escape': 4,
    Eléctrico: 5,
    Inmovilizador: 6,
    'Chasis / Frenos': 7,
    Carrocería: 8,
    General: 9,
  };
  const priorityScore = (p: DdtLiveParameter): number => {
    const n = p.name.toLowerCase();
    const core = n
      .replace(/^dataread_\$[0-9a-f]+_#\d+_bit\d+_/, '')
      .replace(/^dataread_\$[0-9a-f]+_#\d+_/, '');
    if (
      core === 'engine speed' ||
      core === 'engine coolant temperature' ||
      core === 'vehicle speed' ||
      core === 'output rev' ||
      core === 'vhcl/s se-a/t' ||
      core === 'atf temp 1' ||
      core === 'atf temp 2' ||
      core === 'slct lvr posi' ||
      core === 'gear' ||
      core === 'input speed' ||
      core === 'estm vsp sig'
    ) {
      return 0;
    }
    if (
      /rail pressure|battery volt|battery voltage|total vehicle distance|boost pressure|atmospheric pressure|fuel temperature|oil temperature|key state|engine status|pedal|protected state|immobilizer - engine not running|cranking autorisation|sol mon|f carr gr rev|tc slip speed|gear ratio|f-safe ind|shift mode|atf temp se|line pres sol|on off sol|shift ind signal/.test(
        core
      )
    ) {
      return 1;
    }
    return 2;
  };
  parameters.sort(
    (a, b) =>
      priorityScore(a) - priorityScore(b) ||
      categoryRank[a.category] - categoryRank[b.category] ||
      a.requestHex.localeCompare(b.requestHex)
  );

  return {
    fileName: header.fileName,
    targetName: header.targetName,
    functionName: header.functionName,
    txId: header.txId,
    rxId: header.rxId,
    projects: header.projects,
    parameters,
    actuators,
    dtcDevices,
    dtcFailureTypes,
  };
}

/**
 * Decodes a single DDT2000 parameter out of a full positive UDS/KWP reply payload
 * (e.g. replyPayloadHex = "6220010BA4" where FirstByte="4" -> bytes[3..4] = 0x0BA4).
 */
export function decodeDdtParameterValue(
  param: DdtLiveParameter,
  replyPayloadHex: string
): { displayValue: string; numericValue: number | null; rawSliceHex: string } {
  const bytes = hexToBytes(replyPayloadHex);
  const startIdx = Math.max(0, param.firstByte - 1);
  const byteSpan = Math.ceil((param.bitOffset + param.bitCount) / 8);

  if (startIdx + byteSpan > bytes.length) {
    return { displayValue: '--', numericValue: null, rawSliceHex: '' };
  }

  const slice = bytes.slice(startIdx, startIdx + byteSpan);
  const rawSliceHex = Array.from(slice)
    .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
    .join('');

  if (param.isAscii) {
    let ascii = '';
    for (let i = 0; i < slice.length; i++) {
      if (slice[i] >= 0x20 && slice[i] <= 0x7e) ascii += String.fromCharCode(slice[i]);
    }
    return { displayValue: ascii.trim() || rawSliceHex, numericValue: null, rawSliceHex };
  }

  if (param.isRawBytes && !param.enumMap) {
    return { displayValue: rawSliceHex, numericValue: null, rawSliceHex };
  }

  // Extract bit field (Big-endian or Little-endian)
  let rawInt = 0;
  if (param.endian === 'Little' && param.bitOffset === 0 && param.bitCount % 8 === 0) {
    for (let i = slice.length - 1; i >= 0; i--) {
      rawInt = rawInt * 256 + slice[i];
    }
  } else {
    for (let i = 0; i < slice.length; i++) {
      rawInt = rawInt * 256 + slice[i];
    }
    const totalBits = slice.length * 8;
    const rightShift = totalBits - param.bitOffset - param.bitCount;
    if (rightShift > 0) {
      rawInt = Math.floor(rawInt / Math.pow(2, rightShift));
    }
    if (param.bitCount < 32) {
      rawInt = rawInt % Math.pow(2, param.bitCount);
    }
  }

  // Two's complement signed conversion
  if (param.signed && param.bitCount > 1 && param.bitCount <= 32) {
    const signBit = Math.pow(2, param.bitCount - 1);
    if (rawInt >= signBit) {
      rawInt -= Math.pow(2, param.bitCount);
    }
  }

  // Enum lookup
  if (param.enumMap) {
    const label = param.enumMap[rawInt];
    return {
      displayValue: label ?? `0x${(rawInt >>> 0).toString(16).toUpperCase()} (${rawInt})`,
      numericValue: rawInt,
      rawSliceHex,
    };
  }

  // Scaled numeric value: (raw * Step + Offset) / DivideBy
  const scaled = (rawInt * param.step + param.offset) / (param.divideBy || 1);
  const displayValue =
    param.decimals === 0 ? Math.round(scaled).toString() : scaled.toFixed(param.decimals);

  return {
    displayValue,
    numericValue: scaled,
    rawSliceHex,
  };
}
