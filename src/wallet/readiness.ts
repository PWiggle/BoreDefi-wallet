import type { BtcExposure } from './bitcoin/account';
import type { AnyVault } from './vault-session';

/**
 * Quantum readiness. Honest scope:
 * - The SCORE only counts what this wallet controls (how the keys and backups are stored here, and whether the EVM
 *   public key has been revealed on-chain). It is out of 100.
 * - Chain-level exposure is listed separately and NOT scored where the wallet cannot fix it: Solana's address IS the
 *   public key, so it is classical-only until Solana ships post-quantum signatures. Ethereum has no post-quantum
 *   account type yet. Nothing here makes coins on those chains quantum-safe today.
 * Bitcoin is assessed only when Bitcoin is switched on: reuse and exposed public keys (an address that has sent coins).
 */
export type ReadinessStatus = 'good' | 'attention' | 'info';
export type ReadinessItem = {
  id: 'vault' | 'backup' | 'evm' | 'solana' | 'btc';
  title: string;
  status: ReadinessStatus;
  points: number;
  max: number;
  detail: string;
};

export type ReadinessInput = {
  vault: AnyVault | null;
  /** Epoch ms of the last split backup, or null if never made. */
  splitBackupAt: number | null;
  /** Format of that backup: 2 = current, 1 = old format (its file can be PIN-guessed; re-make it). Default 2. */
  splitBackupVersion?: number | null;
  /** EVM account nonce per chain (null = could not read). Nonce > 0 means a tx was signed, so the public key is revealed. */
  evmNonces: Record<number, number | null>;
  /** Solana: true when the address exists on-chain, null if unknown, undefined when Solana is off. */
  solanaUsed?: boolean | null;
  /** Bitcoin exposure: undefined = Bitcoin is off, null = could not read. */
  btc?: BtcExposure | null;
};

export type Readiness = { score: number; label: string; items: ReadinessItem[]; steps: string[]; honesty: string };

export const READINESS_HONESTY =
  'Bitcoin and Ethereum still need network upgrades before coins on them are fully quantum-safe. This score covers what BoreDefi can protect now: how your keys and backups are stored here.';

/** Footer line on the readiness screen. Wording rule: say quantum-ready; never claim to be first or proof against attack. */
export const READINESS_FOOTER =
  'BoreDefi is a quantum-ready multi-chain wallet. It protects your keys and backups on this phone now, and is ready to move your coins when the networks add post-quantum accounts.';

export function assessReadiness(input: ReadinessInput): Readiness {
  const items: ReadinessItem[] = [];
  const steps: string[] = [];

  const v = input.vault?.version === 4;
  items.push({
    id: 'vault',
    title: 'Key storage on this phone',
    status: v ? 'good' : 'attention',
    points: v ? 50 : 0,
    max: 50,
    detail: v
      ? "Your wallet key has three separate locks: your PIN, a secret kept in this phone's secure hardware, and a post-quantum key (ML-KEM-768 + X25519) also kept there. A copied wallet file cannot be opened, or PIN-guessed, without this phone."
      : 'Older storage format. Enter your PIN once and it upgrades by itself.',
  });
  if (!v) steps.push('Unlock the wallet with your PIN once to upgrade your key storage.');

  const hasBackup = input.splitBackupAt !== null;
  const oldBackup = hasBackup && (input.splitBackupVersion ?? 2) < 2;
  items.push({
    id: 'backup',
    title: 'Backup',
    status: hasBackup && !oldBackup ? 'good' : 'attention',
    points: hasBackup && !oldBackup ? 30 : 0,
    max: 30,
    detail: oldBackup
      ? 'Your split backup uses the old format. Its backup file could be opened by guessing your PIN. Make a new split backup, then delete the old backup file and old shares.'
      : hasBackup
        ? 'You made a 2-of-3 split backup. The backup file alone, or with just one share, cannot open your wallet. It takes 2 shares and their passphrases.'
        : 'No split backup yet. With a split backup, no single file or share can open your wallet.',
  });
  if (oldBackup) steps.push('Settings > Split backup (2 of 3): make a new backup, then delete the old backup file and old shares.');
  else if (!hasBackup) steps.push('Settings > Split backup (2 of 3): give three people or places one encrypted share each.');

  const read = Object.entries(input.evmNonces).filter(([, n]) => n !== null) as [string, number][];
  const exposed = read.filter(([, n]) => n > 0).map(([c]) => Number(c));
  const unknown = Object.keys(input.evmNonces).length > 0 && read.length === 0;
  const evmGood = !unknown && exposed.length === 0;
  items.push({
    id: 'evm',
    title: 'Ethereum-style address (all EVM chains)',
    status: unknown ? 'info' : evmGood ? 'good' : 'attention',
    points: evmGood ? (input.btc !== undefined ? 10 : 20) : 0,
    max: input.btc !== undefined ? 10 : 20,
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

  if (input.btc !== undefined) {
    const b = input.btc;
    if (b === null) {
      items.push({ id: 'btc', title: 'Bitcoin addresses', status: 'info', points: 0, max: 10, detail: 'Could not check right now. Try again with a connection.' });
    } else {
      const bad = b.fundsOnExposed > 0n;
      const notes: string[] = [];
      if (b.reusedAddresses > 0) notes.push(`${b.reusedAddresses} address${b.reusedAddresses === 1 ? ' was' : 'es were'} used to receive more than once`);
      if (b.exposedAddresses > 0) notes.push(`${b.exposedAddresses} address${b.exposedAddresses === 1 ? ' has' : 'es have'} sent coins, so ${b.exposedAddresses === 1 ? 'its' : 'their'} public key${b.exposedAddresses === 1 ? ' is' : 's are'} visible on-chain`);
      items.push({
        id: 'btc',
        title: 'Bitcoin addresses',
        status: bad ? 'attention' : 'good',
        points: bad ? 0 : 10,
        max: 10,
        detail: bad
          ? `Coins are still sitting on ${b.addressesToMove.length} address${b.addressesToMove.length === 1 ? '' : 'es'} with a visible public key or reused address (${notes.join('; ')}). Those are the first a future quantum computer could target.`
          : notes.length
            ? `No coins are left on exposed or reused addresses (${notes.join('; ')}). Each receive uses a new address.`
            : 'Every Bitcoin address is unused or fresh, so no public key is visible yet. Keep using a new address for each receive.',
      });
      if (bad) steps.push('Bitcoin screen > "Move to a fresh address": sends your coins from exposed or reused addresses to a brand-new one.');
    }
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
