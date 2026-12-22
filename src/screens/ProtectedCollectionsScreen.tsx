import { useCallback, useEffect, useState } from 'react';
import { Modal, Switch, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { isAddress } from 'ethers';

import { Button } from '../components/Button';
import { ConfirmSheet } from '../components/ConfirmSheet';
import { ErrorBanner } from '../components/ErrorBanner';
import { ProtectedReauth } from '../components/ProtectedReauth';
import { Screen } from '../components/Screen';
import { WarningBanner } from '../components/WarningBanner';
import { useTheme, useThemedStyles, type Theme } from '../context/ThemeContext';
import { useWallet } from '../context/WalletContext';
import { CHAINS, CHAIN_LIST, type ChainId } from '../wallet/chains';
import {
  addAddressBookEntry,
  approvalWindowRemainingMs,
  closeApprovalWindow,
  DEFAULT_PROTECTED_POLICY,
  openApprovalWindow,
  removeAddressBookEntry,
  type ProtectedPolicy,
} from '../wallet/protected-policy';
import { addCustomAsset, removeCustomAsset, type CustomGuardStandard } from '../wallet/vault-guard';
import { fetchNfts, type NftItem } from '../wallet/nfts';
import { tokensForChain } from '../wallet/tokens';
import { revokeCalldata, scanProtectedApprovals, type LiveApproval } from '../wallet/protected-approvals';
import { sendWithBufferedGas } from '../wallet/gas-limit';
import { GAS_UNITS } from '../wallet/preflight';
import { connectedWallet, getProvider } from '../wallet/rpc';
import { loadProtectedPolicy, saveProtectedPolicy } from '../wallet/storage';
import { friendlyTxError } from '../wallet/tx-errors';
import { PROTECTED_ASSETS, type ProtectedAsset } from '../wallet/yuga-allowlist';

function styles_({ colors, card, field, spacing, type }: Theme) {
  return {
    section: { ...type.label, marginTop: spacing.sm },
    card: { ...card, gap: spacing.sm },
    row: { alignItems: 'center' as const, flexDirection: 'row' as const, gap: spacing.sm, justifyContent: 'space-between' as const },
    copy: { flex: 1, gap: 2 },
    label: { color: colors.text, fontWeight: '700' as const },
    help: type.meta,
    mono: { color: colors.text, fontFamily: 'monospace', fontSize: 12 },
    on: { color: colors.danger, fontWeight: '800' as const },
    input: field,
    backdrop: { backgroundColor: colors.overlay, flex: 1, justifyContent: 'center' as const, padding: spacing.lg },
    sheet: { ...card, gap: spacing.sm },
  };
}

function minutesLeft(ms: number): string {
  const total = Math.ceil(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

export function ProtectedCollectionsScreen() {
  const { colors } = useTheme();
  const styles = useThemedStyles(styles_);
  const { session } = useWallet();
  const [policy, setPolicy] = useState<ProtectedPolicy>(DEFAULT_PROTECTED_POLICY);
  const [now, setNow] = useState(Date.now());
  const [pendingAllow, setPendingAllow] = useState<ProtectedAsset | null>(null);
  const [newAddress, setNewAddress] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [approvals, setApprovals] = useState<LiveApproval[] | null>(null);
  const [scanNote, setScanNote] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [revoking, setRevoking] = useState<LiveApproval | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [customAddress, setCustomAddress] = useState('');
  const [customName, setCustomName] = useState('');
  const [customStandard, setCustomStandard] = useState<CustomGuardStandard>('ERC-721');
  const [customThreshold, setCustomThreshold] = useState('');
  const [customChain, setCustomChain] = useState<ChainId>(1);
  const [detected, setDetected] = useState<NftItem[]>([]);
  const [pendingCustomUnlock, setPendingCustomUnlock] = useState<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      void loadProtectedPolicy().then(setPolicy);
      if (session) {
        void fetchNfts(session.address, customChain)
          .then((result) => setDetected(result.items ?? []))
          .catch(() => setDetected([]));
      }
    }, [session, customChain]),
  );

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const save = async (next: ProtectedPolicy) => {
    setPolicy(next);
    await saveProtectedPolicy(next);
  };

  const scan = useCallback(async () => {
    if (!session) {
      return;
    }
    setScanning(true);
    setError(null);
    try {
      const result = await scanProtectedApprovals({
        owner: session.address,
        ethLogsBase: CHAINS[1].nftApi,
        call: (chainId, to, data) => getProvider(chainId as ChainId).call({ to, data }),
      });
      setApprovals(result.approvals);
      const notes: string[] = [];
      if (!result.logsChecked) {
        notes.push('Approval history could not be loaded, so only well-known marketplaces were checked.');
      }
      if (result.failedChains.length) {
        notes.push(`Could not check: ${result.failedChains.map((id) => CHAINS[id as ChainId].name).join(', ')}.`);
      }
      setScanNote(notes.join(' ') || null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Approval scan failed.');
    } finally {
      setScanning(false);
    }
  }, [session]);

  useEffect(() => {
    void scan();
  }, [scan]);

  if (!session) {
    return null;
  }

  const revoke = async () => {
    if (!revoking) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      let hash: string;
      if (session.kind === 'passkey' || !session.mnemonic) {
        const { sendFromSession } = await import('../wallet/smart-account/session-send');
        hash = await sendFromSession({
          session,
          to: revoking.asset.address,
          value: 0n,
          data: revokeCalldata(revoking),
          chainId: revoking.asset.chainId as ChainId,
        });
      } else {
        const wallet = await connectedWallet(session.mnemonic, revoking.asset.chainId as ChainId);
        const tx = await sendWithBufferedGas(
          wallet,
          { to: revoking.asset.address, data: revokeCalldata(revoking) },
          GAS_UNITS.erc20Approve,
        );
        hash = tx.hash;
      }
      setRevoking(null);
      setScanNote(`Revoke sent: ${hash}. Pull to refresh after it confirms.`);
    } catch (err) {
      setError(friendlyTxError(err, { fallback: 'Revoke failed.' }));
      setRevoking(null);
    } finally {
      setBusy(false);
    }
  };

  const nftAssets = PROTECTED_ASSETS;

  return (
    <Screen title="Vault Guard" subtitle="Yuga Labs · custom collections · high-value tokens" refreshing={scanning} onRefresh={() => void scan()}>
      <WarningBanner
        title="Guarded assets stay locked"
        lines={[
          'Approvals, transfers, WalletConnect requests and marketplace listings for guarded assets are blocked.',
          'Unlocking one turns itself off after 10 minutes and needs your PIN or biometrics.',
          'Built-in Yuga Labs / BAYC / ApeCoin / Yaper protection stays on.',
        ]}
      />
      {error ? <ErrorBanner message={error} /> : null}

      <Text style={styles.section}>Live approvals (on-chain)</Text>
      <View style={styles.card}>
        {scanning ? <Text style={styles.help}>Checking approvals on-chain…</Text> : null}
        {approvals && approvals.length === 0 && !scanning ? (
          <Text style={styles.help}>No live approvals on protected collections. Nothing can take your apes.</Text>
        ) : null}
        {(approvals ?? []).map((item) => (
          <View key={`${item.asset.key}-${item.spender}`} style={styles.row}>
            <View style={styles.copy}>
              <Text style={styles.label}>{`${item.asset.name} · ${CHAINS[item.asset.chainId as ChainId].name}`}</Text>
              <Text style={styles.help}>
                {item.kind === 'operator' ? 'Can take ALL items: ' : 'Can spend your APE: '}
                {item.spenderLabel}
              </Text>
              <Text selectable style={styles.mono}>
                {item.spender}
              </Text>
            </View>
            <Button label="Revoke" variant="danger" onPress={() => setRevoking(item)} />
          </View>
        ))}
        {scanNote ? <Text style={styles.help}>{scanNote}</Text> : null}
        <Button label="Check again" variant="secondary" loading={scanning} onPress={() => void scan()} />
        <Text style={styles.help}>
          Checks OpenSea, Seaport, Blur, LooksRare, X2Y2 and Permit2, plus every spender in this wallet's Ethereum approval history.
        </Text>
      </View>

      <Text style={styles.section}>Unlock built-in collections (10 minutes)</Text>
      <View style={styles.card}>
        {nftAssets.map((asset) => {
          const left = approvalWindowRemainingMs(policy, asset.key, now);
          return (
            <View key={asset.key} style={styles.row}>
              <View style={styles.copy}>
                <Text style={styles.label}>{`${asset.name}${asset.chainId !== 1 ? ` · ${CHAINS[asset.chainId as ChainId].name}` : ''}`}</Text>
                <Text style={left > 0 ? styles.on : styles.help}>
                  {left > 0 ? `Unlocked · turns off in ${minutesLeft(left)}` : 'Locked'}
                </Text>
              </View>
              {left > 0 ? (
                <Button label="Lock" variant="secondary" onPress={() => void save(closeApprovalWindow(policy, asset.key))} />
              ) : (
                <Button label="Unlock" variant="ghost" onPress={() => setPendingAllow(asset)} />
              )}
            </View>
          );
        })}
      </View>

      <Text style={styles.section}>Your guarded collections and tokens</Text>
      <View style={styles.card}>
        {policy.customAssets.length === 0 ? (
          <Text style={styles.help}>No custom assets yet. Add any NFT collection or high-value token below.</Text>
        ) : null}
        {policy.customAssets.map((asset) => {
          const left = approvalWindowRemainingMs(policy, asset.key, now);
          return (
            <View key={asset.key} style={styles.row}>
              <View style={styles.copy}>
                <Text style={styles.label}>{`${asset.name} · ${asset.standard} · ${CHAINS[asset.chainId as ChainId]?.name ?? asset.chainId}`}</Text>
                <Text selectable style={styles.mono}>{asset.address}</Text>
                <Text style={left > 0 ? styles.on : styles.help}>
                  {left > 0 ? `Unlocked · turns off in ${minutesLeft(left)}` : 'Locked'}
                  {asset.threshold ? ` · threshold ${asset.threshold}` : ''}
                </Text>
              </View>
              {left > 0 ? (
                <Button label="Lock" variant="secondary" onPress={() => void save(closeApprovalWindow(policy, asset.key))} />
              ) : (
                <Button label="Unlock" variant="ghost" onPress={() => setPendingCustomUnlock(asset.key)} />
              )}
              <Button label="Remove" variant="ghost" onPress={() => void save({ ...policy, customAssets: removeCustomAsset(policy.customAssets, asset.key) })} />
            </View>
          );
        })}
      </View>

      <Text style={styles.section}>Add a collection or token</Text>
      <View style={styles.card}>
        <Text style={styles.help}>Network</Text>
        <View style={styles.row}>
          {CHAIN_LIST.map((chain) => (
            <Button
              key={chain.id}
              label={chain.name}
              variant={customChain === chain.id ? 'primary' : 'ghost'}
              onPress={() => setCustomChain(chain.id)}
            />
          ))}
        </View>
        <TextInput
          value={customAddress}
          onChangeText={setCustomAddress}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="0x… contract address"
          placeholderTextColor={colors.muted}
          style={styles.input}
        />
        <TextInput
          value={customName}
          onChangeText={setCustomName}
          placeholder="Name (e.g. Azuki or USDC)"
          placeholderTextColor={colors.muted}
          style={styles.input}
        />
        <View style={styles.row}>
          {(['ERC-721', 'ERC-1155', 'ERC-20'] as const).map((standard) => (
            <Button
              key={standard}
              label={standard}
              variant={customStandard === standard ? 'primary' : 'ghost'}
              onPress={() => setCustomStandard(standard)}
            />
          ))}
        </View>
        {customStandard === 'ERC-20' ? (
          <TextInput
            value={customThreshold}
            onChangeText={setCustomThreshold}
            keyboardType="decimal-pad"
            placeholder="Optional threshold in base units"
            placeholderTextColor={colors.muted}
            style={styles.input}
          />
        ) : null}
        <Button
          label="Guard this asset"
          variant="secondary"
          disabled={!isAddress(customAddress.trim())}
          onPress={() => {
            try {
              const next = addCustomAsset(policy.customAssets, {
                chainId: customChain,
                address: customAddress.trim(),
                standard: customStandard,
                name: customName.trim() || customAddress.trim(),
                threshold: customStandard === 'ERC-20' ? customThreshold.trim() || null : null,
              });
              void save({ ...policy, customAssets: next });
              setCustomAddress('');
              setCustomName('');
              setCustomThreshold('');
              setError(null);
            } catch (err) {
              setError(err instanceof Error ? err.message : 'Could not add that asset.');
            }
          }}
        />
        <Text style={styles.help}>Detected NFTs in this wallet</Text>
        {[...new Map(detected.map((item) => [item.contract.toLowerCase(), item])).values()].slice(0, 12).map((item) => (
          <View key={`${item.chainId}:${item.contract}`} style={styles.row}>
            <View style={styles.copy}>
              <Text style={styles.label}>{item.collection || item.name}</Text>
              <Text selectable style={styles.mono}>{item.contract}</Text>
            </View>
            <Button
              label="Guard"
              variant="ghost"
              onPress={() => {
                try {
                  const next = addCustomAsset(policy.customAssets, {
                    chainId: item.chainId,
                    address: item.contract,
                    standard: item.standard,
                    name: item.collection || item.name,
                  });
                  void save({ ...policy, customAssets: next });
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Could not guard that collection.');
                }
              }}
            />
          </View>
        ))}
        <Text style={styles.help}>Wallet tokens on this network</Text>
        {tokensForChain(customChain).filter((token) => !token.native).map((token) => (
          <View key={token.address} style={styles.row}>
            <View style={styles.copy}>
              <Text style={styles.label}>{`${token.name} (${token.symbol})`}</Text>
              <Text selectable style={styles.mono}>{token.address}</Text>
            </View>
            <Button
              label="Guard"
              variant="ghost"
              onPress={() => {
                try {
                  const next = addCustomAsset(policy.customAssets, {
                    chainId: token.chainId,
                    address: token.address,
                    standard: 'ERC-20',
                    name: token.name,
                    short: token.symbol,
                  });
                  void save({ ...policy, customAssets: next });
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Could not guard that token.');
                }
              }}
            />
          </View>
        ))}
      </View>

      <Text style={styles.section}>Sending protected NFTs</Text>
      <View style={styles.card}>
        <View style={styles.row}>
          <View style={styles.copy}>
            <Text style={styles.label}>Address book only</Text>
            <Text style={styles.help}>When on, protected NFTs can only go to addresses saved below.</Text>
          </View>
          <Switch
            value={policy.addressBookOnly}
            onValueChange={(value) => void save({ ...policy, addressBookOnly: value })}
            trackColor={{ true: colors.accentDim, false: colors.border }}
            thumbColor={policy.addressBookOnly ? colors.accent : colors.muted}
          />
        </View>
        {policy.addressBook.map((entry) => (
          <View key={entry.address} style={styles.row}>
            <View style={styles.copy}>
              <Text style={styles.label}>{entry.label || 'Saved address'}</Text>
              <Text selectable style={styles.mono}>
                {entry.address}
              </Text>
            </View>
            <Button label="Remove" variant="ghost" onPress={() => void save(removeAddressBookEntry(policy, entry.address))} />
          </View>
        ))}
        <TextInput
          value={newAddress}
          onChangeText={setNewAddress}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="0x… address to trust"
          placeholderTextColor={colors.muted}
          style={styles.input}
        />
        <TextInput
          value={newLabel}
          onChangeText={setNewLabel}
          placeholder="Label (e.g. My cold wallet)"
          placeholderTextColor={colors.muted}
          style={styles.input}
        />
        <Button
          label="Save address"
          variant="secondary"
          disabled={!isAddress(newAddress.trim())}
          onPress={() => {
            void save(addAddressBookEntry(policy, newAddress.trim(), newLabel));
            setNewAddress('');
            setNewLabel('');
          }}
        />
      </View>

      <Modal transparent animationType="fade" visible={Boolean(pendingAllow)} onRequestClose={() => setPendingAllow(null)}>
        <View style={styles.backdrop}>
          <View style={styles.sheet}>
            <Text style={styles.label}>{`Unlock ${pendingAllow?.name ?? ''}?`}</Text>
            <WarningBanner
              danger
              lines={[
                'Only do this if you are about to send, list or approve on a site you trust and you started it yourself.',
                'Each action still shows the red warning and needs your PIN.',
                'This turns itself off after 10 minutes.',
              ]}
            />
            <ProtectedReauth
              reason="Unlock Vault Guard"
              confirmLabel="Unlock"
              onVerified={() => {
                if (pendingAllow) {
                  void save(openApprovalWindow(policy, pendingAllow.key));
                }
                setPendingAllow(null);
              }}
            />
            <Button label="Cancel" variant="secondary" onPress={() => setPendingAllow(null)} />
          </View>
        </View>
      </Modal>

      <Modal transparent animationType="fade" visible={Boolean(pendingCustomUnlock)} onRequestClose={() => setPendingCustomUnlock(null)}>
        <View style={styles.backdrop}>
          <View style={styles.sheet}>
            <Text style={styles.label}>Unlock this guarded asset?</Text>
            <WarningBanner
              danger
              lines={[
                'Approvals, transfers and listings stay blocked until you unlock.',
                'This turns itself off after 10 minutes.',
              ]}
            />
            <ProtectedReauth
              reason="Unlock Vault Guard"
              confirmLabel="Unlock"
              onVerified={() => {
                if (pendingCustomUnlock) {
                  void save(openApprovalWindow(policy, pendingCustomUnlock));
                }
                setPendingCustomUnlock(null);
              }}
            />
            <Button label="Cancel" variant="secondary" onPress={() => setPendingCustomUnlock(null)} />
          </View>
        </View>
      </Modal>

      <ConfirmSheet
        visible={Boolean(revoking)}
        title="Revoke approval"
        network={revoking ? CHAINS[revoking.asset.chainId as ChainId].name : ''}
        from={session.address}
        to={revoking?.asset.address}
        amount={revoking ? `Remove ${revoking.spenderLabel} from ${revoking.asset.name}` : undefined}
        fee="Network gas (quoted at broadcast)"
        extra={revoking ? [{ label: 'Spender', value: revoking.spender }] : []}
        warnings={['Revoking only removes access. It cannot move your NFTs or tokens.']}
        loading={busy}
        confirmLabel="Hold to revoke"
        onConfirm={() => void revoke()}
        onCancel={() => setRevoking(null)}
      />
    </Screen>
  );
}
