import { nativePasskeyStore } from '../passkey/native-store';
import { classicMnemonic, type WalletSession } from '../session-kind';
import type { ChainId } from '../chains';
import { sendContractCall, sendNativeTransfer } from '../rpc';
import { sendSmartWalletCall } from './send';

export async function sendFromSession(input: {
  session: WalletSession;
  to: string;
  value: bigint;
  data?: string | null;
  chainId: ChainId;
  native?: boolean;
}): Promise<string> {
  if (input.session.kind === 'passkey' || !input.session.mnemonic) {
    const account = await nativePasskeyStore.loadAccount();
    const owner = account?.owners[0]?.publicKey;
    if (!account || !owner) {
      throw new Error('Passkey Smart Wallet is locked or missing.');
    }
    const sent = await sendSmartWalletCall({
      store: nativePasskeyStore,
      sender: input.session.address,
      ownerQx: owner.x,
      ownerQy: owner.y,
      to: input.to,
      value: input.value,
      data: input.data ?? '0x',
      chainId: input.chainId,
    });
    return sent.hash;
  }
  const mnemonic = classicMnemonic(input.session);
  if (input.native || !input.data) {
    return (await sendNativeTransfer(mnemonic, input.to, input.value, input.chainId)).hash;
  }
  return (await sendContractCall(mnemonic, input.to, input.data, input.chainId)).hash;
}
