import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';

import { useThemedStyles, type Theme } from '../context/ThemeContext';
import { useWallet } from '../context/WalletContext';
import type { MainNavigation } from '../navigation';
import { scanAccount } from '../wallet/bitcoin/account';
import { btcAccount } from '../wallet/bitcoin/derive';
import { createEsplora } from '../wallet/bitcoin/esplora';
import { btcText } from '../wallet/bitcoin/format';
import { formatUsd } from '../wallet/format';
import { mnemonicToSeed } from '../wallet/mnemonic';
import { fetchMarketDetails, usdValueFromUnits } from '../wallet/markets';

function btcStyles({ colors, card, radius, spacing, type }: Theme) {
  return {
    section: { gap: spacing.sm },
    head: { alignItems: 'center' as const, flexDirection: 'row' as const, justifyContent: 'space-between' as const },
    title: { color: colors.text, fontSize: 18, fontWeight: '700' as const },
    link: { color: colors.accent, fontSize: 13, fontWeight: '700' as const },
    card: { ...card, borderRadius: radius.lg, gap: spacing.xs },
    usd: { color: colors.text, fontSize: 24, fontWeight: '800' as const },
    native: { color: colors.muted, fontSize: 14, fontWeight: '600' as const },
    hint: type.meta,
    actions: { flexDirection: 'row' as const, gap: spacing.sm, marginTop: spacing.xs },
    action: {
      backgroundColor: colors.accentDim,
      borderRadius: radius.pill,
      flex: 1,
      paddingVertical: spacing.sm,
    },
    actionText: { color: colors.accent, fontWeight: '700' as const, textAlign: 'center' as const },
  };
}

const api = createEsplora();
const BTC_GECKO_ID = 'bitcoin';
const BTC_DECIMALS = 8;

/**
 * Home card for the Bitcoin account (rendered only when BITCOIN_ENABLED).
 * Does not advance the receive-address index; Receive on the Bitcoin screen still issues a fresh address.
 */
export function BitcoinHomeSection() {
  const styles = useThemedStyles(btcStyles);
  const navigation = useNavigation<MainNavigation>();
  const { session, settings } = useWallet();
  const [balance, setBalance] = useState<bigint | null>(null);
  const [usd, setUsd] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!session?.mnemonic) {
      return;
    }
    setError(null);
    try {
      const account = btcAccount(await mnemonicToSeed(session.mnemonic));
      const scan = await scanAccount(account, api);
      setBalance(scan.balance);
      const markets = await fetchMarketDetails([BTC_GECKO_ID]).catch(() => []);
      const price = markets.find((m) => m.id === BTC_GECKO_ID)?.priceUsd;
      setUsd(usdValueFromUnits(scan.balance, BTC_DECIMALS, price));
    } catch {
      setError('Could not load your Bitcoin balance. Pull to refresh, or open Bitcoin for receive and send.');
    }
  }, [session]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  if (!session) {
    return null;
  }
  const hide = settings.hideBalances;
  const open = () => navigation.navigate('Bitcoin');

  return (
    <View style={styles.section} testID="bitcoin-home-section">
      <View style={styles.head}>
        <Text style={styles.title}>Bitcoin</Text>
        <Pressable onPress={open} accessibilityRole="button" accessibilityLabel="Open Bitcoin">
          <Text style={styles.link}>Open</Text>
        </Pressable>
      </View>
      <Pressable style={styles.card} onPress={open} accessibilityRole="button" accessibilityLabel="Bitcoin balance, opens receive and send">
        <Text style={styles.usd}>{hide ? '••••' : formatUsd(usd)}</Text>
        <Text style={styles.native}>{hide ? '••••' : balance === null ? '—' : btcText(balance)}</Text>
        <Text style={styles.hint}>Native SegWit · tap to receive or send</Text>
        {error ? <Text style={styles.hint}>{error}</Text> : null}
        <View style={styles.actions}>
          <Pressable style={styles.action} onPress={open} accessibilityRole="button" accessibilityLabel="Receive Bitcoin">
            <Text style={styles.actionText}>Receive</Text>
          </Pressable>
          <Pressable style={styles.action} onPress={open} accessibilityRole="button" accessibilityLabel="Send Bitcoin">
            <Text style={styles.actionText}>Send</Text>
          </Pressable>
        </View>
      </Pressable>
    </View>
  );
}
