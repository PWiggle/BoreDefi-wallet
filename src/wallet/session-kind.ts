export type WalletKind = 'classic' | 'passkey';

export type WalletSession = {
  kind: WalletKind;
  /** BIP39 phrase for classic vaults. Always null for Passkey Smart Wallets. Never logged. */
  mnemonic: string | null;
  address: string;
  dek: Uint8Array | null;
};

export function classicMnemonic(session: { kind?: WalletKind; mnemonic: string | null } | null | undefined): string {
  if (!session?.mnemonic) {
    throw new Error('This action needs a classic self-custody wallet with a recovery phrase.');
  }
  return session.mnemonic;
}

export function isPasskeySession(session: { kind?: WalletKind; mnemonic: string | null } | null | undefined): boolean {
  return session?.kind === 'passkey' || (Boolean(session) && !session?.mnemonic);
}
