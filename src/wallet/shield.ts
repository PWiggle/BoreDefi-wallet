import { inspectDappApproval, isPermit2 } from './approval-risk';
import type { AddressReputation } from './goplus';
import { decodeMarketplacePayload, marketplacePayloadFromParams } from './marketplace-decode';
import { checkPhishing } from './security/phishing';
import type { Effect } from './tx-simulate';

/**
 * Scam / drainer shield. Pure: takes what the wallet already knows (decoded request, simulation effects, site, reputation
 * answers) and returns one plain-words verdict. Confirmed drainers, malicious approvals to flagged spenders, unlimited
 * permits, and zero-consideration marketplace listings are hard-blocked. Failed checks never show a safe badge.
 */
export type ShieldLevel = 'danger' | 'caution' | 'clear';
export type ShieldFinding = { level: 'danger' | 'caution'; text: string };
export type ShieldVerdict = {
  level: ShieldLevel;
  headline: string;
  findings: ShieldFinding[];
  /** What could not be checked (offline reputation, no simulation...). */
  unchecked: string[];
  /** Hard-block: the confirm button is withheld and signing refuses. */
  blocked: boolean;
  blockReasons: string[];
  /** True when a check timed out, went offline, errored, or the payload could not be decoded. */
  checkFailed: boolean;
};

export type ShieldInput = {
  method: string;
  params: unknown[];
  owner: string;
  origin?: string | null;
  effects: Effect[];
  simulated: boolean;
  simulationFailed?: boolean;
  /** True when simulation / RPC / decoding threw or timed out. */
  checkFailed?: boolean;
  /** GoPlus answers keyed by lowercase address. Missing key = not checked. */
  reputation?: Record<string, AddressReputation>;
  siteReputation?: { checked: boolean; phishing: boolean } | null;
};

export const CHECK_FAILED_WARNING = 'Security check failed to run — do not sign unless you trust this';

const BLIND_METHODS = new Set(['eth_sign']);
const ZERO = '0x0000000000000000000000000000000000000000';
const UNLIMITED_FLOOR = 2n ** 160n - 1n;
const SIGNING_METHODS = new Set([
  'eth_sendTransaction',
  'eth_signTransaction',
  'eth_sign',
  'personal_sign',
  'eth_signTypedData',
  'eth_signTypedData_v3',
  'eth_signTypedData_v4',
]);

function short(a: string): string {
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

function reputationOf(map: Record<string, AddressReputation> | undefined, address: string | null | undefined): AddressReputation | null {
  if (!address || !map) return null;
  return map[address.toLowerCase()] ?? null;
}

function isFlagged(rep: AddressReputation | null): boolean {
  return Boolean(rep?.checked && rep.hard.length);
}

/** Addresses worth a reputation lookup for this request (so the runtime fetches only what matters). */
export function addressesToCheck(input: Pick<ShieldInput, 'method' | 'params' | 'effects'> & { owner?: string }): string[] {
  const set = new Set<string>();
  const risk = inspectDappApproval(input.method, input.params);
  if (risk?.operator) set.add(risk.operator.toLowerCase());
  const tx = input.params[0] as { to?: string } | undefined;
  if (tx && typeof tx === 'object' && typeof tx.to === 'string') set.add(tx.to.toLowerCase());
  for (const e of input.effects) {
    if (e.type === 'approval') set.add(e.spender.toLowerCase());
    else if (e.type === 'out') set.add(e.counterparty.toLowerCase());
  }
  if (input.method.startsWith('eth_signTypedData')) {
    const decoded = decodeMarketplacePayload(marketplacePayloadFromParams(input.params), input.owner);
    if (decoded?.permitSpender) set.add(decoded.permitSpender.toLowerCase());
    if (decoded?.permitToken) set.add(decoded.permitToken.toLowerCase());
    for (const item of decoded?.offers ?? []) set.add(item.token.toLowerCase());
    for (const recipient of decoded?.recipients ?? []) set.add(recipient.toLowerCase());
  }
  set.delete(ZERO);
  return [...set].filter((a) => /^0x[0-9a-f]{40}$/.test(a)).slice(0, 8);
}

export function assessShield(input: ShieldInput): ShieldVerdict {
  const findings: ShieldFinding[] = [];
  const unchecked: string[] = [];
  const blockReasons: string[] = [];
  const add = (level: 'danger' | 'caution', text: string) => {
    if (!findings.some((f) => f.text === text)) findings.push({ level, text });
  };
  const block = (reason: string) => {
    if (!blockReasons.includes(reason)) blockReasons.push(reason);
    add('danger', reason);
  };

  if (BLIND_METHODS.has(input.method)) {
    block('This asks you to sign data you cannot read. A blind signature can approve anything, including emptying your wallet.');
  }

  const risk = inspectDappApproval(input.method, input.params);
  const spenderRep = reputationOf(input.reputation, risk?.operator ?? null);
  const spenderFlagged = isFlagged(spenderRep);

  if (risk) {
    const spender = risk.operator ? short(risk.operator) : 'an unknown address';
    if (risk.kind === 'setApprovalForAll') {
      add('danger', `This lets ${spender} take ALL your NFTs in this collection, any time. This drains wallets.`);
      if (spenderFlagged) {
        block(`Blocked: ${spender} is a confirmed drainer or flagged contract. This setApprovalForAll would hand over the collection.`);
      }
    } else if (risk.unlimited) {
      add('danger', `This lets ${spender} spend ALL of this token in your wallet, with no limit and no expiry. This is how wallets get drained.`);
      if (spenderFlagged) {
        block(`Blocked: unlimited approval to ${spender}, which is flagged as a drainer or malicious contract.`);
      }
    } else if (risk.kind === 'permit') {
      add('caution', `This signature gives ${spender} permission to spend your tokens without a separate transaction. Only sign it on a site you trust.`);
      if (spenderFlagged) {
        block(`Blocked: this permit names ${spender}, which is flagged as a drainer.`);
      }
    } else if (risk.kind === 'approve' || risk.kind === 'increaseAllowance') {
      add('caution', `This gives ${spender} permission to spend some of your tokens.`);
      if (spenderFlagged) {
        block(`Blocked: this approval names ${spender}, which is flagged as a drainer.`);
      }
    }
  }

  const typed = input.method.startsWith('eth_signTypedData');
  let decodedMarket = typed ? decodeMarketplacePayload(marketplacePayloadFromParams(input.params), input.owner) : null;
  if (typed) {
    const payload = marketplacePayloadFromParams(input.params);
    try {
      const obj = typeof payload === 'string' ? JSON.parse(payload) : payload;
      const vc = obj?.domain?.verifyingContract as string | undefined;
      if (isPermit2(vc, obj?.primaryType) || decodedMarket?.venue === 'Permit2' || decodedMarket?.venue === 'Permit') {
        add('caution', 'This is a Permit / Permit2 signature. It lets a contract move your tokens later without another approval. Drainer sites use it.');
      }
    } catch {
      add('caution', 'This signature request could not be read, so we cannot tell you what it does.');
      unchecked.push(CHECK_FAILED_WARNING);
    }
    if (payload && !decodedMarket) {
      try {
        const obj = typeof payload === 'string' ? JSON.parse(payload) : payload;
        if (!obj || typeof obj !== 'object') {
          unchecked.push(CHECK_FAILED_WARNING);
        }
      } catch {
        unchecked.push(CHECK_FAILED_WARNING);
      }
    }
  }

  if (decodedMarket) {
    for (const line of decodedMarket.lines) {
      add(decodedMarket.zeroConsideration || decodedMarket.attackerRecipient || decodedMarket.unlimitedPermit ? 'danger' : 'caution', line);
    }
    if (decodedMarket.zeroConsideration) {
      block('Blocked: this marketplace listing pays you 0. Drainers use zero-consideration orders to take NFTs.');
    }
    if (decodedMarket.attackerRecipient) {
      block('Blocked: payment from this listing goes to someone other than you.');
    }
    const permitSpenderFlagged = isFlagged(reputationOf(input.reputation, decodedMarket.permitSpender));
    const signatureTransfer = /transferfrom/i.test(decodedMarket.primaryType);
    if (signatureTransfer && (decodedMarket.unlimitedPermit || permitSpenderFlagged || decodedMarket.venue === 'Permit2')) {
      block(`Blocked: this ${decodedMarket.venue} signature can move your tokens immediately. Drainer sites use this.`);
    } else if (decodedMarket.unlimitedPermit && permitSpenderFlagged) {
      block(`Blocked: unlimited ${decodedMarket.venue} to ${decodedMarket.permitSpender ? short(decodedMarket.permitSpender) : 'a spender'}, which is flagged as a drainer.`);
    } else if (permitSpenderFlagged) {
      block(`Blocked: this ${decodedMarket.venue} names ${short(decodedMarket.permitSpender!)}, which is flagged as a drainer.`);
    } else if (decodedMarket.unlimitedPermit) {
      add('danger', `Unlimited ${decodedMarket.venue}: this can let a contract drain the token later. Reject unless you started this on a site you trust.`);
    }
    if (decodedMarket.primaryType === 'Root') {
      add('danger', 'Blur bulk listing hides the NFTs and prices. Do not sign unless you built this listing yourself.');
    }
  }

  for (const e of input.effects) {
    if (e.type === 'approval' && !e.revoke) {
      if (e.standard === 'nft-all') add('danger', `This lets ${short(e.spender)} take ALL your NFTs in a collection. This drains wallets.`);
      else if (e.amount !== null && e.amount >= UNLIMITED_FLOOR) add('danger', `This lets ${short(e.spender)} spend ALL of a token in your wallet, with no limit.`);
      if (isFlagged(reputationOf(input.reputation, e.spender))) {
        block(`Blocked: the preview shows an approval to ${short(e.spender)}, which is flagged as a drainer.`);
      }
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
    unchecked.push(CHECK_FAILED_WARNING);
  }

  if (input.simulationFailed) add('caution', 'This transaction would fail. Do not send it.');
  if (input.checkFailed) unchecked.push(CHECK_FAILED_WARNING);

  for (const [addr, rep] of Object.entries(input.reputation ?? {})) {
    if (!rep.checked) {
      if (!unchecked.includes('Address reputation could not be checked right now.')) unchecked.push('Address reputation could not be checked right now.');
      if (!unchecked.includes(CHECK_FAILED_WARNING)) unchecked.push(CHECK_FAILED_WARNING);
    } else if (rep.hard.length) {
      block(`${short(addr)} is reported as ${rep.hard.slice(0, 2).join(' and ')}. Do not continue.`);
    } else if (rep.soft.length) {
      add('caution', `${short(addr)} is reported as ${rep.soft[0]}.`);
    }
  }

  const txTo = (input.params[0] as { to?: string } | undefined)?.to;
  if (txTo && isFlagged(reputationOf(input.reputation, txTo))) {
    block(`Blocked: this request talks to ${short(txTo)}, a confirmed drainer or flagged contract.`);
  }

  if (input.origin) {
    const local = checkPhishing(input.origin);
    if (local.blocked) block(`This site is on a phishing list${local.reason ? ` (${local.reason})` : ''}. Do not connect or sign.`);
    else if (input.siteReputation?.checked && input.siteReputation.phishing) block('This site is reported as phishing. Do not connect or sign.');
    else if (input.siteReputation && !input.siteReputation.checked) {
      unchecked.push('Site reputation could not be checked right now.');
      if (!unchecked.includes(CHECK_FAILED_WARNING)) unchecked.push(CHECK_FAILED_WARNING);
    }
  }

  const checkFailed = unchecked.includes(CHECK_FAILED_WARNING) || Boolean(input.checkFailed);
  if (checkFailed) {
    add('caution', CHECK_FAILED_WARNING);
  }

  const blocked = blockReasons.length > 0;
  const level: ShieldLevel = blocked || findings.some((f) => f.level === 'danger') ? 'danger' : findings.length || checkFailed ? 'caution' : 'clear';
  const headline = blocked
    ? 'Blocked: this looks like a wallet drainer or scam. The wallet will not sign it.'
    : checkFailed
      ? CHECK_FAILED_WARNING
      : level === 'danger'
        ? 'Stop: this looks like a wallet drainer or scam.'
        : level === 'caution'
          ? 'Be careful: check this before you sign.'
          : 'No known risks found. This is not a guarantee.';
  findings.sort((a, b) => (a.level === b.level ? 0 : a.level === 'danger' ? -1 : 1));
  return { level, headline, findings, unchecked, blocked, blockReasons, checkFailed };
}

export function assertShieldClearance(verdict: ShieldVerdict): void {
  if (verdict.blocked) {
    throw new Error(verdict.blockReasons[0] ?? 'Blocked by Drainer Shield.');
  }
}

export function isSigningMethod(method: string): boolean {
  return SIGNING_METHODS.has(method);
}
