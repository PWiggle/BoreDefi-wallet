import { useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';

import { Button } from '../components/Button';
import { ErrorBanner } from '../components/ErrorBanner';
import { Screen } from '../components/Screen';
import { WarningBanner } from '../components/WarningBanner';
import { useTheme, useThemedStyles, type Theme } from '../context/ThemeContext';
import { useWallet } from '../context/WalletContext';
import { CHAIN_LIST } from '../wallet/chains';
import type { CustomNetworkRecord } from '../wallet/custom-networks';

function networksStyles({ colors, card, field, spacing, type }: Theme) {
  return {
    card: { ...card, gap: spacing.sm },
    label: type.label,
    input: field,
    help: type.meta,
    name: { color: colors.text, fontWeight: '700' as const },
    row: { flexDirection: 'row' as const, gap: spacing.sm, flexWrap: 'wrap' as const },
    item: {
      ...card,
      gap: spacing.xs,
    },
  };
}

const EMPTY = { name: '', rpcUrl: '', chainId: '', symbol: '', explorerUrl: '' };

export function NetworksScreen() {
  const { colors } = useTheme();
  const styles = useThemedStyles(networksStyles);
  const { customNetworks, saveCustomNetwork, deleteCustomNetwork, setSelectedChain } = useWallet();
  const [form, setForm] = useState(EMPTY);
  const [editingId, setEditingId] = useState<number | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const startEdit = (network: CustomNetworkRecord) => {
    setEditingId(network.id);
    setForm({
      name: network.name,
      rpcUrl: network.rpcUrl,
      chainId: String(network.id),
      symbol: network.symbol,
      explorerUrl: network.explorerUrl,
    });
    setError(null);
  };

  const save = async () => {
    setError(null);
    setBusy(true);
    try {
      await saveCustomNetwork(form, editingId);
      setForm(EMPTY);
      setEditingId(undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save that network.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen title="Networks" subtitle="Built-in EVM chains and custom RPCs">
      <WarningBanner
        title="Custom RPCs stay on this device"
        lines={[
          'Use a public https:// RPC. Localhost and private network addresses are blocked.',
          'BoreDefi checks eth_chainId before saving so the RPC matches the chain ID you entered.',
          'Drainer Shield and Vault Guard stay on for custom networks.',
        ]}
      />
      <ErrorBanner message={error} />
      <Text style={styles.label}>Built-in networks</Text>
      <View style={styles.card}>
        {CHAIN_LIST.map((chain) => (
          <Text key={chain.id} style={styles.help}>
            {chain.name} · {chain.symbol} · chain {chain.id}
          </Text>
        ))}
      </View>
      <Text style={styles.label}>Custom networks</Text>
      {customNetworks.length === 0 ? (
        <Text style={styles.help}>No custom networks yet.</Text>
      ) : (
        customNetworks.map((network) => (
          <View key={network.id} style={styles.item}>
            <Text style={styles.name}>
              {network.name} · {network.symbol} · chain {network.id}
            </Text>
            <Text style={styles.help}>{network.rpcUrl}</Text>
            <View style={styles.row}>
              <Button label="Use" variant="secondary" onPress={() => void setSelectedChain(network.id)} />
              <Button label="Edit" variant="ghost" onPress={() => startEdit(network)} />
              <Button
                label="Remove"
                variant="ghost"
                onPress={() => {
                  void deleteCustomNetwork(network.id).catch((err) => {
                    setError(err instanceof Error ? err.message : 'Could not remove that network.');
                  });
                }}
              />
            </View>
          </View>
        ))
      )}
      <Text style={styles.label}>{editingId ? 'Edit custom network' : 'Add custom network'}</Text>
      <TextInput value={form.name} onChangeText={(name) => setForm({ ...form, name })} placeholder="Network name" placeholderTextColor={colors.muted} style={styles.input} />
      <TextInput value={form.rpcUrl} onChangeText={(rpcUrl) => setForm({ ...form, rpcUrl })} placeholder="https://rpc.example" placeholderTextColor={colors.muted} autoCapitalize="none" autoCorrect={false} style={styles.input} />
      <TextInput value={form.chainId} onChangeText={(chainId) => setForm({ ...form, chainId })} placeholder="Chain ID" placeholderTextColor={colors.muted} keyboardType="number-pad" style={styles.input} />
      <TextInput value={form.symbol} onChangeText={(symbol) => setForm({ ...form, symbol })} placeholder="Currency symbol" placeholderTextColor={colors.muted} autoCapitalize="characters" style={styles.input} />
      <TextInput value={form.explorerUrl} onChangeText={(explorerUrl) => setForm({ ...form, explorerUrl })} placeholder="Block explorer URL (optional)" placeholderTextColor={colors.muted} autoCapitalize="none" autoCorrect={false} style={styles.input} />
      <Button label={editingId ? 'Save network' : 'Add network'} loading={busy} onPress={() => void save()} />
      {editingId ? (
        <Pressable
          onPress={() => {
            setEditingId(undefined);
            setForm(EMPTY);
          }}
        >
          <Text style={styles.help}>Cancel edit</Text>
        </Pressable>
      ) : null}
    </Screen>
  );
}
