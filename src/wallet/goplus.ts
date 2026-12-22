/**
 * GoPlus reputation lookups. Free: the public endpoints answer without a key (checked 2026-12-02). An optional key
 * (EXPO_PUBLIC_GOPLUS_API_KEY, sent as a Bearer token; header format UNVERIFIED because no account exists yet) only
 * raises rate limits. If GoPlus is slow or down the shield reports that the security check failed to run. It never shows a safe badge.
 * Privacy: the address or site host being checked is sent to GoPlus.
 */
export const GOPLUS_BASE = 'https://api.gopluslabs.io/api/v1';
const TIMEOUT_MS = 3_000;
const TTL_MS = 10 * 60_000;

const HARD_FLAGS: Record<string, string> = {
  stealing_attack: 'linked to stealing attacks',
  phishing_activities: 'linked to phishing',
  cybercrime: 'linked to cybercrime',
  honeypot_related_address: 'linked to honeypot scams',
  blackmail_activities: 'linked to blackmail',
  darkweb_transactions: 'linked to dark-web activity',
  financial_crime: 'linked to financial crime',
  malicious_mining_activities: 'linked to malicious mining',
  fake_token: 'a fake token',
  sanctioned: 'on a sanctions list',
  money_laundering: 'linked to money laundering',
};
const SOFT_FLAGS: Record<string, string> = {
  blacklist_doubt: 'on a watch list',
  mixer: 'a mixer',
  gas_abuse: 'linked to gas abuse',
  fake_kyc: 'linked to fake KYC',
};

export type AddressReputation = { checked: boolean; hard: string[]; soft: string[] };

type FetchLike = (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => Promise<{ ok: boolean; json: () => Promise<unknown> }>;

const cache = new Map<string, { at: number; value: unknown }>();

function apiKey(): string | null {
  try {
    const k = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.EXPO_PUBLIC_GOPLUS_API_KEY;
    return k && k.trim() ? k.trim() : null;
  } catch {
    return null;
  }
}

async function getJson(url: string, fetchImpl: FetchLike): Promise<unknown | null> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), TIMEOUT_MS) : null;
  try {
    const key = apiKey();
    const res = await fetchImpl(url, { headers: key ? { Authorization: `Bearer ${key}` } : {}, signal: ctrl?.signal });
    if (!res.ok) return null;
    const body = (await res.json()) as { code?: number; result?: unknown };
    if (body.code !== 1) return null;
    cache.set(url, { at: Date.now(), value: body.result });
    return body.result;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function parseAddressSecurity(result: unknown): AddressReputation {
  if (!result || typeof result !== 'object') return { checked: false, hard: [], soft: [] };
  const r = result as Record<string, unknown>;
  const hard = Object.keys(HARD_FLAGS).filter((k) => r[k] === '1').map((k) => HARD_FLAGS[k]);
  const soft = Object.keys(SOFT_FLAGS).filter((k) => r[k] === '1').map((k) => SOFT_FLAGS[k]);
  return { checked: true, hard, soft };
}

export async function checkAddress(chainId: number, address: string, fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<AddressReputation> {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return { checked: false, hard: [], soft: [] };
  const result = await getJson(`${GOPLUS_BASE}/address_security/${address.toLowerCase()}?chain_id=${chainId}`, fetchImpl);
  return parseAddressSecurity(result);
}

export async function checkSite(url: string, fetchImpl: FetchLike = fetch as unknown as FetchLike): Promise<{ checked: boolean; phishing: boolean }> {
  const result = (await getJson(`${GOPLUS_BASE}/phishing_site?url=${encodeURIComponent(url)}`, fetchImpl)) as { phishing_site?: number } | null;
  if (!result) return { checked: false, phishing: false };
  return { checked: true, phishing: result.phishing_site === 1 };
}
