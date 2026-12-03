import { inspectDappApproval, isPermit2 } from './approval-risk';
import type { AddressReputation } from './goplus';
import { checkPhishing } from './security/phishing';
import type { Effect } from './tx-simulate';

/**
 * Scam / drainer shield. Pure: takes what the wallet already knows (decoded request, simulation effects, site, reputation
 * answers) and returns one plain-words verdict. It reduces risk, it cannot promise safety: "no known risks" is the best
 * answer it ever gives.
 */
export type ShieldLevel = 'danger' | 'caution' | 'clear';
export type ShieldFinding = { level: 'danger' | 'caution'; text: string };
export type ShieldVerdict = {
  level: ShieldLevel;
  headline: string;
  findings: ShieldFinding[];
  /** What could not be checked (offline reputation, no simulation...). */
  unchecked: string[];
};

export type ShieldInput = {
  method: string;
  params: unknown[];
  owner: string;
  origin?: string | null;
  effects: Effect[];
  simulated: boolean;
  simulationFailed?: boolean;
  /** GoPlus answers keyed by lowercase address. Missing key = not checked. */
  reputation?: Record<string, AddressReputation>;
  siteReputation?: { checked: boolean; phishing: boolean } | null;
};

const BLIND_METHODS = new Set(['eth_sign']);
const ZERO = '0x0000000000000000000000000000000000000000';

function short(a: string): string {
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

/** Addresses worth a reputation lookup for this request (so the runtime fetches only what matters). */
export function addressesToCheck(input: Pick<ShieldInput, 'method' | 'params' | 'effects'>): string[] {
  const set = new Set<string>();
  const risk = inspectDappApproval(input.method, input.params);
  if (risk?.operator) set.add(risk.operator.toLowerCase());
  const tx = input.params[0] as { to?: string } | undefined;
  if (tx && typeof tx === 'object' && typeof tx.to === 'string') set.add(tx.to.toLowerCase());
  for (const e of input.effects) {
    if (e.type === 'approval') set.add(e.spender.toLowerCase());
    else if (e.type === 'out') set.add(e.counterparty.toLowerCase());
  }
  set.delete(ZERO);
  return [...set].filter((a) => /^0x[0-9a-f]{40}$/.test(a)).slice(0, 6);
}

export function assessShield(input: ShieldInput): ShieldVerdict {
  const findings: ShieldFinding[] = [];
  const unchecked: string[] = [];
  const add = (level: 'danger' | 'caution', text: string) => {
    if (!findings.some((f) => f.text === text)) findings.push({ level, text });
  };

  if (BLIND_METHODS.has(input.method)) {
    add('danger', 'This asks you to sign data you cannot read. A blind signature can approve anything, including emptying your wallet.');
  }

  const risk = inspectDappApproval(input.method, input.params);
  if (risk) {
    const spender = risk.operator ? short(risk.operator) : 'an unknown address';
    if (risk.kind === 'setApprovalForAll') {
      add('danger', `This lets ${spender} take ALL your NFTs in this collection, any time. This drains wallets.`);
    } else if (risk.unlimited) {
      add('danger', `This lets ${spender} spend ALL of this token in your wallet, with no limit and no expiry. This is how wallets get drained.`);
    } else if (risk.kind === 'permit') {
      add('caution', `This signature gives ${spender} permission to spend your tokens without a separate transaction. Only sign it on a site you trust.`);
    } else if (risk.kind === 'approve' || risk.kind === 'increaseAllowance') {
      add('caution', `This gives ${spender} permission to spend some of your tokens.`);
    }
  }

  const typed = input.method.startsWith('eth_signTypedData');
  if (typed) {
    const payload = input.params.find((p) => typeof p === 'string' && p.trim().startsWith('{')) ?? input.params[1];
    try {
      const obj = typeof payload === 'string' ? JSON.parse(payload) : payload;
      const vc = obj?.domain?.verifyingContract as string | undefined;
      if (isPermit2(vc, obj?.primaryType)) {
        add('caution', 'This is a Permit2 signature. It lets a contract move your tokens later without another approval. Drainer sites use it.');
      }
    } catch {
      add('caution', 'This signature request could not be read, so we cannot tell you what it does.');
    }
  }

  for (const e of input.effects) {
    if (e.type === 'approval' && !e.revoke) {
      if (e.standard === 'nft-all') add('danger', `This lets ${short(e.spender)} take ALL your NFTs in a collection. This drains wallets.`);
      else if (e.amount !== null && e.amount >= 2n ** 200n) add('danger', `This lets ${short(e.spender)} spend ALL of a token in your wallet, with no limit.`);
    }
  }
  if (input.simulated && !input.simulationFailed) {
    const outs = input.effects.filter((e) => e.type === 'out');
    const ins = input.effects.filter((e) => e.type === 'in');
    const tx = input.params[0] as { data?: string } | undefined;
    const isContractCall = Boolean(tx && typeof tx === 'object' && typeof tx.data === 'string' && tx.data.length > 2);
    if (isContractCall && outs.length > 0 && ins.length === 0) {
      add('caution', 'You would send assets and get nothing back from this contract call. Make sure that is what you expect.');
    }
    if (outs.length >= 3) add('danger', `This moves ${outs.length} different assets out of your wallet at once. Drainers do this.`);
  } else if (!input.simulated && input.method.includes('send')) {
    unchecked.push('Could not preview what this transaction does.');
  }

  if (input.simulationFailed) add('caution', 'This transaction would fail. Do not send it.');

  for (const [addr, rep] of Object.entries(input.reputation ?? {})) {
    if (!rep.checked) {
      if (!unchecked.includes('Address reputation could not be checked right now.')) unchecked.push('Address reputation could not be checked right now.');
    } else if (rep.hard.length) {
      add('danger', `${short(addr)} is reported as ${rep.hard.slice(0, 2).join(' and ')}. Do not continue.`);
    } else if (rep.soft.length) {
      add('caution', `${short(addr)} is reported as ${rep.soft[0]}.`);
    }
  }

  if (input.origin) {
    const local = checkPhishing(input.origin);
    if (local.blocked) add('danger', `This site is on a phishing list${local.reason ? ` (${local.reason})` : ''}. Do not connect or sign.`);
    else if (input.siteReputation?.checked && input.siteReputation.phishing) add('danger', 'This site is reported as phishing. Do not connect or sign.');
    else if (input.siteReputation && !input.siteReputation.checked) unchecked.push('Site reputation could not be checked right now.');
  }

  const level: ShieldLevel = findings.some((f) => f.level === 'danger') ? 'danger' : findings.length ? 'caution' : 'clear';
  const headline =
    level === 'danger'
      ? 'Stop: this looks like a wallet drainer or scam.'
      : level === 'caution'
        ? 'Be careful: check this before you sign.'
        : 'No known risks found. This is not a guarantee.';
  findings.sort((a, b) => (a.level === b.level ? 0 : a.level === 'danger' ? -1 : 1));
  return { level, headline, findings, unchecked };
}
