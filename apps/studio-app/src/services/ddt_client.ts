import type {
  DdtEcuDatabase,
  DdtMatchCandidate,
  DdtMatchQuery,
} from '@renault-studio/core-uds';

export interface DdtStatusResponse {
  available: boolean;
  ecusDir: string | null;
  totalEcus: number;
}

export interface DdtMatchResponse {
  available: boolean;
  totalEcus: number;
  matches: DdtMatchCandidate[];
}

export async function fetchDdtStatus(): Promise<DdtStatusResponse> {
  try {
    const res = await fetch('/api/ddt/status');
    if (!res.ok) return { available: false, ecusDir: null, totalEcus: 0 };
    return (await res.json()) as DdtStatusResponse;
  } catch {
    return { available: false, ecusDir: null, totalEcus: 0 };
  }
}

export async function matchDdtEcuFiles(query: DdtMatchQuery): Promise<DdtMatchResponse> {
  try {
    const params = new URLSearchParams();
    if (query.txId) params.set('txId', query.txId);
    if (query.rxId) params.set('rxId', query.rxId);
    if (query.supplier) params.set('supplier', query.supplier);
    if (query.soft) params.set('soft', query.soft);
    if (query.version) params.set('version', query.version);
    if (query.diagVersion) params.set('diagVersion', query.diagVersion);
    if (query.project) params.set('project', query.project);
    if (query.partNumber) params.set('partNumber', query.partNumber);

    const res = await fetch(`/api/ddt/match?${params.toString()}`);
    if (!res.ok) return { available: false, totalEcus: 0, matches: [] };
    return (await res.json()) as DdtMatchResponse;
  } catch {
    return { available: false, totalEcus: 0, matches: [] };
  }
}

export async function loadDdtEcuDatabase(fileName: string): Promise<DdtEcuDatabase | null> {
  try {
    const res = await fetch(`/api/ddt/ecu?file=${encodeURIComponent(fileName)}`);
    if (!res.ok) return null;
    return (await res.json()) as DdtEcuDatabase;
  } catch {
    return null;
  }
}

export async function lookupDtcDescriptions(
  codes: string[],
  txId?: string,
  project?: string
): Promise<Record<string, string>> {
  if (codes.length === 0) return {};
  try {
    const params = new URLSearchParams();
    params.set('codes', Array.from(new Set(codes)).join(','));
    if (txId) params.set('txId', txId);
    if (project && project !== 'ALL') params.set('project', project);
    const res = await fetch(`/api/ddt/lookup-dtcs?${params.toString()}`);
    if (!res.ok) return {};
    const data = (await res.json()) as { descriptions?: Record<string, string> };
    return data.descriptions ?? {};
  } catch {
    return {};
  }
}
