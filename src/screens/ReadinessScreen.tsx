import { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { useNavigation } from '@react-navigation/native';

import { Button } from '../components/Button';
import { Screen } from '../components/Screen';
import { useThemedStyles, useTheme, type Theme } from '../context/ThemeContext';
import { useWallet } from '../context/WalletContext';
import type { MainNavigation } from '../navigation';
import { assessReadiness, READINESS_FOOTER, type Readiness } from '../wallet/readiness';
import { fetchEvmNonces, fetchSolanaUsed } from '../wallet/readiness-runtime';
import { BITCOIN_ENABLED } from '../wallet/bitcoin/config';
import { scanAccount, summarizeBtc } from '../wallet/bitcoin/account';
import { btcAccount } from '../wallet/bitcoin/derive';
import { createEsplora } from '../wallet/bitcoin/esplora';
import { mnemonicToSeed } from '../wallet/mnemonic';
import { SOLANA_ENABLED } from '../wallet/solana/config';
import { loadSplitBackupAt, loadSplitBackupVersion, loadStoredVault } from '../wallet/storage';

function styles({ colors, type, spacing }: Theme) {
  return {
    big: { fontSize: 48, fontWeight: '800' as const, color: colors.text },
    label: { ...type.subtitle, marginBottom: spacing.md },
    card: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: 12, padding: spacing.md, marginBottom: spacing.sm },
    title: { color: colors.text, fontWeight: '700' as const, marginBottom: 4 },
    detail: { color: colors.muted },
    step: { color: colors.text, marginBottom: spacing.xs },
    head: { color: colors.text, fontWeight: '700' as const, marginTop: spacing.md, marginBottom: spacing.xs },
    honest: { color: colors.muted, marginTop: spacing.md, fontSize: 12 },
  };
}

export function ReadinessScreen() {
  const st = useThemedStyles(styles);
  const { colors } = useTheme();
  const nav = useNavigation<MainNavigation>();
  const { address, solanaAddress, session } = useWallet();
  const [r, setR] = useState<Readiness | null>(null);
  const [loading, setLoading] = useState(false);

  const run = useCallback(async () => {
    if (!address) return;
    setLoading(true);
    const [vault, splitBackupAt, splitBackupVersion, evmNonces, solUsed] = await Promise.all([
      loadStoredVault(),
      loadSplitBackupAt(),
      loadSplitBackupVersion(),
      fetchEvmNonces(address),
      SOLANA_ENABLED && solanaAddress ? fetchSolanaUsed(solanaAddress) : Promise.resolve(undefined),
    ]);
    let btc: Awaited<ReturnType<typeof summarizeBtc>> | null | undefined;
    if (BITCOIN_ENABLED && session?.mnemonic) {
      try {
        btc = summarizeBtc(await scanAccount(btcAccount(await mnemonicToSeed(session.mnemonic)), createEsplora()));
      } catch {
        btc = null;
      }
    }
    setR(assessReadiness({ vault, splitBackupAt, splitBackupVersion, evmNonces, solanaUsed: solUsed, btc }));
    setLoading(false);
  }, [address, solanaAddress, session]);

  useEffect(() => {
    void run();
  }, [run]);

  return (
    <Screen
      title="Quantum readiness"
      subtitle="Which of your keys and backups use post-quantum protection, and what to do next."
      footer={<Button label="Check again" variant="secondary" loading={loading} onPress={run} />}
    >
      {r ? (
        <>
          <Text style={st.big}>{r.score}/100</Text>
          <Text style={st.label}>{r.label}</Text>
          {r.items.map((i) => (
            <View key={i.id} style={st.card}>
              <Text style={[st.title, { color: i.status === 'good' ? colors.accent : i.status === 'attention' ? colors.warning : colors.text }]}>
                {i.status === 'good' ? '✓ ' : i.status === 'attention' ? '! ' : 'i '}
                {i.title}
              </Text>
              <Text style={st.detail}>{i.detail}</Text>
            </View>
          ))}
          {r.steps.length ? <Text style={st.head}>What to do</Text> : null}
          {r.steps.map((s) => (
            <Text key={s} style={st.step}>• {s}</Text>
          ))}
          {r.items.some((i) => i.id === 'backup' && i.status === 'attention') ? (
            <Button label={r.items.some((i) => i.id === 'backup' && /old format/.test(i.detail)) ? 'Make a new split backup' : 'Set up split backup'} onPress={() => nav.navigate('SplitBackup')} />
          ) : null}
          <Text style={st.honest}>{r.honesty}</Text>
          <Text style={st.honest}>{READINESS_FOOTER}</Text>
        </>
      ) : (
        <Text style={st.detail}>Checking…</Text>
      )}
    </Screen>
  );
}
