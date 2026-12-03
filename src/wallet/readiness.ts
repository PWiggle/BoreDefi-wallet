import { isVaultV3, type StoredVault } from './vault-crypto';

/**
 * Quantum readiness. Honest scope:
 * - The SCORE only counts what this wallet controls (how the keys and backups are stored here, and whether the EVM
 *   public key has been revealed on-chain). It is out of 100.
 * - Chain-level exposure is listed separately and NOT scored where the wallet cannot fix it: Solana's address IS the
 *   public key, so it is classical-only until Solana ships post-quantum signatures. Ethereum has no post-quantum
 *   account type yet. Nothing here makes coins on those chains quantum-safe today.
 * Bitcoin is not supported by this wallet, so it is not assessed.
 */
export type ReadinessStatus = 'good' | 'attention' | 'info';
export type ReadinessItem = {
  id: 'vault' | 'backup' | 'evm' | 'solana';
  title: string;
  status: ReadinessStatus;
  points: number;
  max: number;
  detail: string;
};

export type ReadinessInput = {
  vault: StoredVault | null;
  /** Epoch ms of the last split backup, or null if never made. */
  splitBackupAt: number | null;
  /** EVM account nonce per chain (null = could not read). Nonce > 0 means a tx was signed, so the public key is revealed. */
  evmNonces: Record<number, number | null>;
  /** Solana: true when the address exists on-chain, null if unknown, undefined when Solana is off. */
  solanaUsed?: boolean | null;
};

export type Readiness = { score: number; label: string; items: ReadinessItem[]; steps: string[]; honesty: string };

export const READINESS_HONESTY =
  'Bitcoin and Ethereum still need network upgrades before coins on them are fully quantum-safe. This score covers what BoreDefi can protect now: how your keys and backups are stored here.';

export function assessReadiness(input: ReadinessInput): Readiness {
  const items: ReadinessItem[] = [];
  const steps: string[] = [];

  const v = input.vault && input.vault.version === 2 && isVaultV3(input.vault);
  items.push({
    id: 'vault',
    title: 'Key storage on this phone',
    status: v ? 'good' : 'attention',
    points: v ? 50 : 0,
    max: 50,
    detail: v
      ? 'Your wallet key is protected with post-quantum encryption (ML-KEM) and signing (ML-DSA) on top of your PIN.'
      : 'Not upgraded yet. Unlock the wallet with your PIN once and it upgrades by itself.',
  });
  if (!v) steps.push('Unlock the wallet with your PIN to upgrade your key storage.');

  const hasBackup = input.splitBackupAt !== null;
  items.push({
    id: 'backup',
    title: 'Backup',
    status: hasBackup ? 'good' : 'attention',
    points: hasBackup ? 30 : 0,
    max: 30,
    detail: hasBackup
      ? 'You made a 2-of-3 split backup. One lost or stolen share cannot open your wallet.'
      : 'No split backup yet. Splitting it means one lost phone or leaked file cannot empty your wallet.',
  });
  if (!hasBackup) steps.push('Settings > Split backup (2 of 3): give three people or places one encrypted share each.');

  const read = Object.entries(input.evmNonces).filter(([, n]) => n !== null) as [string, number][];
  const exposed = read.filter(([, n]) => n > 0).map(([c]) => Number(c));
  const unknown = Object.keys(input.evmNonces).length > 0 && read.length === 0;
  const evmGood = !unknown && exposed.length === 0;
  items.push({
    id: 'evm',
    title: 'Ethereum-style address (all EVM chains)',
    status: unknown ? 'info' : evmGood ? 'good' : 'attention',
    points: evmGood ? 20 : 0,
    max: 20,
    detail: unknown
      ? 'Could not check right now. Try again with a connection.'
      : evmGood
        ? 'This address has never sent a transaction, so its public key is still hidden behind a hash. That helps until you first send from it.'
        : `This address has sent transactions (seen on ${exposed.length} chain${exposed.length === 1 ? '' : 's'}), so its public key is visible on-chain. Today that is normal. A future quantum computer could target visible keys.`,
  });
  if (!evmGood && !unknown) {
    steps.push('For larger savings, create a fresh wallet and use it as receive-only storage: an address that has never sent keeps its public key hidden.');
    steps.push('Do not reuse an address after sending from it when you have a choice. When Ethereum offers post-quantum accounts, BoreDefi will guide you through moving.');
  }

  if (input.solanaUsed !== undefined) {
    items.push({
      id: 'solana',
      title: 'Solana address',
      status: 'info',
      points: 0,
      max: 0,
      detail:
        'On Solana the address is the public key itself, so it is always visible. This cannot be fixed inside a wallet until Solana adds post-quantum signatures. Not counted in your score. Keep only what you need on Solana.',
    });
  }

  const max = items.reduce((a, i) => a + i.max, 0);
  const got = items.reduce((a, i) => a + i.points, 0);
  const score = max === 0 ? 0 : Math.round((got / max) * 100);
  const label = score >= 90 ? 'Well prepared' : score >= 50 ? 'Partly prepared' : 'Getting started';
  return { score, label, items, steps, honesty: READINESS_HONESTY };
}
