/**
 * Dynamic WMI (World Manufacturer Identifier) VIN Router.
 *
 * Parses the 17-character ISO 3779 VIN, validates format, decodes WMI / VDS / VIS,
 * and routes the diagnostic session to the matching brand package.
 * Designed so additional OEM packs (Stellantis, VAG, Nissan/Mitsubishi, Ford) can
 * be registered without altering the core UDS engine.
 */

export type BrandPackageId =
  | 'renault_dacia'
  | 'nissan_alliance'
  | 'stellantis'
  | 'vag'
  | 'generic_obd2';

export interface WmiEntry {
  wmi: string;
  manufacturer: string;
  brand: string;
  country: string;
  packageId: BrandPackageId;
  notes?: string;
}

export interface DecodedVin {
  vin: string;
  isValidFormat: boolean;
  wmi: string;
  vds: string;
  vis: string;
  modelYear?: number;
  plantCode: string;
  serialNumber: string;
  matchedEntry: WmiEntry | null;
  packageId: BrandPackageId;
  manufacturer: string;
  brand: string;
  country: string;
  inferredModelHint?: string;
}

/**
 * Built-in WMI routing table.
 * Primary focus: Renault / Dacia / Renault Samsung / Alpine / Renault LatAm & Mercosur.
 */
const DEFAULT_WMI_TABLE: WmiEntry[] = [
  // Renault / Dacia core WMIs
  { wmi: 'VF1', manufacturer: 'Renault S.A.S.', brand: 'Renault', country: 'Francia', packageId: 'renault_dacia', notes: 'Turismos y comerciales Renault Europa (Master, Trafic, Megane, Clio, Duster)' },
  { wmi: 'VF6', manufacturer: 'Renault Trucks / LCV', brand: 'Renault', country: 'Francia', packageId: 'renault_dacia', notes: 'Vehículos comerciales pesados y Master Red Edition / Trafic' },
  { wmi: 'VN1', manufacturer: 'SOVAB Renault Batilly', brand: 'Renault', country: 'Francia', packageId: 'renault_dacia', notes: 'Planta Batilly — Renault Master III / LCV' },
  { wmi: 'UU1', manufacturer: 'Automobile Dacia S.A.', brand: 'Dacia / Renault', country: 'Rumanía', packageId: 'renault_dacia', notes: 'Duster, Logan, Sandero II, Dokker, Lodgy' },
  { wmi: '9FB', manufacturer: 'Renault-Sofasa S.A.S.', brand: 'Renault', country: 'Colombia', packageId: 'renault_dacia', notes: 'Duster, Logan, Sandero, Stepway, Oroch (Región Andina/LatAm)' },
  { wmi: '8A1', manufacturer: 'Renault Argentina S.A.', brand: 'Renault', country: 'Argentina', packageId: 'renault_dacia', notes: 'Kangoo, Logan, Sandero, Alaskan, Fluence (Planta Santa Isabel)' },
  { wmi: '8AN', manufacturer: 'Nissan / Renault Argentina', brand: 'Renault Alaskan / Frontier', country: 'Argentina', packageId: 'renault_dacia', notes: 'Planta Santa Isabel Córdoba — Alaskan / Navara D23' },
  { wmi: '93Y', manufacturer: 'Renault do Brasil', brand: 'Renault', country: 'Brasil', packageId: 'renault_dacia', notes: 'Duster, Oroch, Master III, Logan, Sandero, Kwid' },
  { wmi: 'VS5', manufacturer: 'Renault España', brand: 'Renault', country: 'España', packageId: 'renault_dacia', notes: 'Palencia / Valladolid (Megane, Captur, Kadjar)' },
  { wmi: 'VSK', manufacturer: 'Nissan Motor Ibérica (Alaskan)', brand: 'Renault Alaskan', country: 'España', packageId: 'renault_dacia', notes: 'Planta Barcelona — Renault Alaskan / Navara NP300 D23' },
  { wmi: 'X7L', manufacturer: 'Renault Russia (Avtoframos)', brand: 'Renault', country: 'Rusia', packageId: 'renault_dacia', notes: 'Logan, Sandero, Duster, Kaptur' },
  { wmi: 'KNM', manufacturer: 'Renault Korea Motors', brand: 'Renault / Samsung', country: 'Corea del Sur', packageId: 'renault_dacia', notes: 'Koleos, Fluence, Latitude, Arkana' },
  { wmi: '3N6', manufacturer: 'Nissan Mexicana (Alaskan)', brand: 'Renault Alaskan', country: 'México', packageId: 'renault_dacia', notes: 'Renault Alaskan / Plataforma Navara D23' },
  { wmi: 'MNT', manufacturer: 'Nissan Motor Thailand', brand: 'Renault / Nissan', country: 'Tailandia', packageId: 'renault_dacia', notes: 'Alaskan / Navara Alianza' },
  { wmi: 'VFA', manufacturer: 'Automobiles Alpine', brand: 'Alpine / Renault', country: 'Francia', packageId: 'renault_dacia' },

  // Extensibility stubs for future brand packages
  { wmi: 'JN1', manufacturer: 'Nissan Motor Co.', brand: 'Nissan', country: 'Japón', packageId: 'nissan_alliance' },
  { wmi: 'SJN', manufacturer: 'Nissan Motor UK', brand: 'Nissan', country: 'Reino Unido', packageId: 'nissan_alliance' },
  { wmi: 'VF3', manufacturer: 'Automobiles Peugeot', brand: 'Peugeot', country: 'Francia', packageId: 'stellantis' },
  { wmi: 'VF7', manufacturer: 'Automobiles Citroën', brand: 'Citroën', country: 'Francia', packageId: 'stellantis' },
  { wmi: 'WVW', manufacturer: 'Volkswagen AG', brand: 'Volkswagen', country: 'Alemania', packageId: 'vag' },
];

const MODEL_YEAR_CODES: Record<string, number> = {
  A: 2010, B: 2011, C: 2012, D: 2013, E: 2014, F: 2015, G: 2016, H: 2017,
  J: 2018, K: 2019, L: 2020, M: 2021, N: 2022, P: 2023, R: 2024, S: 2025,
  T: 2026, V: 2027, W: 2028, X: 2029, Y: 2030,
  '1': 2001, '2': 2002, '3': 2003, '4': 2004, '5': 2005, '6': 2006, '7': 2007, '8': 2008, '9': 2009,
};

/** Renault VDS project code hints (exact 3-char prefix match, checked first) */
const RENAULT_VDS_HINTS: Record<string, string> = {
  HJD: 'Duster II (XJD / HJD)',
  HSD: 'Duster I (HS / H79)',
  HSA: 'Duster I 4x2 (H79)',
  L52: 'Logan II (L52 / X52)',
  B52: 'Sandero II / Stepway (B52 / X52)',
  FMA: 'Master III (X62)',
  FV0: 'Master III (X62 — Furgón)',
  FDC: 'Master II (X70 — Furgón)',
  FDB: 'Master II (X70 — Furgón)',
  FDE: 'Master II (X70 — Furgón)',
  FD0: 'Master II (X70)',
  JDC: 'Master II (X70 — Combi/Bus)',
  EDC: 'Master II (X70 — Chasis Cabina)',
  HDC: 'Master II (X70 — Doble Cabina)',
  UDC: 'Master II (X70 — Plataforma)',
  NDC: 'Master II (X70)',
  FL0: 'Trafic III (X82)',
  FG0: 'Trafic III (X82)',
  BZ0: 'Megane III (X95)',
  KZ0: 'Megane III Estate (X95)',
  LZ0: 'Fluence (L38)',
  RFB: 'Megane IV (BFB / XFB)',
  D23: 'Alaskan (D23)',
  U23: 'Alaskan (D23)',
};

/**
 * 2-char Renault VDS family prefixes (e.g. VF1MA000..., 93YMAF4..., VF1FVB..., VF1EV0..., VF1JV0...).
 * Covers all Renault Master III (X62) European & LatAm/Mercosur body codes.
 */
const RENAULT_VDS_PREFIX2_HINTS: Array<{ prefix: string; hint: string; modelCode: string }> = [
  // Renault Master III (X62) — Furgón, Chasis, Combi, Minibus, Doble Cabina, RWD
  { prefix: 'MA', hint: 'Master III (X62)', modelCode: 'X62' },
  { prefix: 'MB', hint: 'Master III (X62 — Tracción Trasera / RWD)', modelCode: 'X62' },
  { prefix: 'MC', hint: 'Master III (X62 — Chasis)', modelCode: 'X62' },
  { prefix: 'MF', hint: 'Master III (X62 — Furgón)', modelCode: 'X62' },
  { prefix: 'ML', hint: 'Master III (X62)', modelCode: 'X62' },
  { prefix: 'MM', hint: 'Master III (X62)', modelCode: 'X62' },
  { prefix: 'MR', hint: 'Master III (X62)', modelCode: 'X62' },
  { prefix: 'MS', hint: 'Master III (X62)', modelCode: 'X62' },
  { prefix: 'MT', hint: 'Master III (X62)', modelCode: 'X62' },
  { prefix: 'MV', hint: 'Master III (X62)', modelCode: 'X62' },
  { prefix: 'FV', hint: 'Master III (X62 — Furgón)', modelCode: 'X62' },
  { prefix: 'EV', hint: 'Master III (X62 — Chasis Cabina)', modelCode: 'X62' },
  { prefix: 'JV', hint: 'Master III (X62 — Combi/Bus)', modelCode: 'X62' },
  { prefix: 'UV', hint: 'Master III (X62 — Plataforma)', modelCode: 'X62' },
  { prefix: 'HV', hint: 'Master III (X62 — Doble Cabina)', modelCode: 'X62' },
  { prefix: 'NV', hint: 'Master III (X62)', modelCode: 'X62' },
  // Renault Master II (X70)
  { prefix: 'FD', hint: 'Master II (X70 — Furgón)', modelCode: 'X70' },
  { prefix: 'JD', hint: 'Master II (X70 — Combi/Bus)', modelCode: 'X70' },
  { prefix: 'ED', hint: 'Master II (X70 — Chasis Cabina)', modelCode: 'X70' },
  { prefix: 'HD', hint: 'Master II (X70 — Doble Cabina)', modelCode: 'X70' },
  { prefix: 'UD', hint: 'Master II (X70 — Plataforma)', modelCode: 'X70' },
  { prefix: 'ND', hint: 'Master II (X70)', modelCode: 'X70' },
  // Renault Trafic III (X82)
  { prefix: 'FL', hint: 'Trafic III (X82)', modelCode: 'X82' },
  { prefix: 'FG', hint: 'Trafic III (X82)', modelCode: 'X82' },
  { prefix: 'JL', hint: 'Trafic III (X82 — Pasajeros)', modelCode: 'X82' },
  { prefix: 'EL', hint: 'Trafic III (X82 — Plataforma)', modelCode: 'X82' },
];

export function matchRenaultVdsPrefix2(vds: string): { hint: string; modelCode: string } | undefined {
  const p2 = vds.slice(0, 2).toUpperCase();
  return RENAULT_VDS_PREFIX2_HINTS.find((entry) => entry.prefix === p2);
}

export class WmiRouter {
  private registry = new Map<string, WmiEntry>();

  constructor(initialEntries: WmiEntry[] = DEFAULT_WMI_TABLE) {
    for (const entry of initialEntries) {
      this.registry.set(entry.wmi.toUpperCase(), entry);
    }
  }

  /** Registers or overrides a WMI rule at runtime to plug in new brands */
  registerWmi(entry: WmiEntry): void {
    this.registry.set(entry.wmi.toUpperCase(), { ...entry, wmi: entry.wmi.toUpperCase() });
  }

  /** Lists all registered WMIs, optionally filtered by brand package */
  listWmis(packageId?: BrandPackageId): WmiEntry[] {
    const all = Array.from(this.registry.values());
    return packageId ? all.filter((e) => e.packageId === packageId) : all;
  }

  /**
   * Decodes a 17-character VIN and resolves its target brand package.
   */
  resolve(rawVin: string): DecodedVin {
    const vin = rawVin.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    // ISO 3779 excludes I, O, Q in standard VINs
    const isValidFormat = /^[A-HJ-NPR-Z0-9]{17}$/.test(vin);
    const wmi = vin.slice(0, 3);
    const vds = vin.slice(3, 9);
    const vis = vin.slice(9, 17);
    const yearChar = vin.charAt(9);
    const plantCode = vin.charAt(10);
    const serialNumber = vin.slice(11, 17);

    const matchedEntry = this.registry.get(wmi) ?? null;
    const vdsPrefix = vds.slice(0, 3);
    const isAlaskanWmi = ['3N6', 'VSK', '8AN', 'MNT'].includes(wmi);
    const isAlaskanVds = /D23|U23|^(?:CD3|DD3|BD3|AD3|CTN|CVN|CND|M23)/.test(vds);
    const inferredModelHint =
      isAlaskanWmi || (wmi === '8A1' && isAlaskanVds) || isAlaskanVds
        ? 'Alaskan (D23)'
        : matchedEntry?.packageId === 'renault_dacia'
        ? RENAULT_VDS_HINTS[vdsPrefix] ?? matchRenaultVdsPrefix2(vds)?.hint
        : undefined;

    return {
      vin,
      isValidFormat,
      wmi,
      vds,
      vis,
      modelYear: MODEL_YEAR_CODES[yearChar],
      plantCode,
      serialNumber,
      matchedEntry,
      packageId: matchedEntry?.packageId ?? 'generic_obd2',
      manufacturer: matchedEntry?.manufacturer ?? 'Desconocido (OBD2 Genérico)',
      brand: matchedEntry?.brand ?? 'Genérico',
      country: matchedEntry?.country ?? 'N/A',
      inferredModelHint,
    };
  }
}

export const defaultWmiRouter = new WmiRouter();
