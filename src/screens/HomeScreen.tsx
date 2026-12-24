import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import * as Clipboard from 'expo-clipboard';

import { AssetRow } from '../components/AssetRow';
import { ChainPicker } from '../components/ChainPicker';
import { CircleAction } from '../components/CircleAction';
import { ErrorBanner } from '../components/ErrorBanner';
import { MarketRow } from '../components/MarketRow';
import { BitcoinHomeSection } from '../components/BitcoinHomeSection';
import { SolanaHomeSection } from '../components/SolanaHomeSection';
import { Screen } from '../components/Screen';
import { useThemedStyles, type Theme } from '../context/ThemeContext';
import { useWallet } from '../context/WalletContext';
import type { MainNavigation } from '../navigation';
import { fetchActivity, type ActivityItem } from '../wallet/activity';
import { formatNative, formatTimestamp, formatUsd, shortenAddress } from '../wallet/format';
import {
  fetchMarketDetails,
  fetchTopMarkets,
  fetchTrendingCoins,
  geckoIdForNative,
  geckoIdForToken,
  indexMarketsById,
  portfolioTokensForChain,
  portfolioUsdTotal,
  type MarketCoin,
  usdValueFromUnits,
} from '../wallet/markets';
import { fetchBalance } from '../wallet/rpc';
import { BUY_CRYPTO_VISIBLE } from '../wallet/onramp/config';
import { BITCOIN_ENABLED } from '../wallet/bitcoin/config';
import { SOLANA_ENABLED } from '../wallet/solana/config';
import { fetchTokenBalance } from '../wallet/swap';
import { type TokenConfig } from '../wallet/tokens';
import { useGas } from '../components/useGas';
import { GasSummary } from './GasScreen';
import { SmartWalletBadge } from '../components/SmartWalletBadge';

type TokenRow = {
  token: TokenConfig;
  amount: bigint;
  market: MarketCoin | undefined;
};

function homeStyles({ colors, type, card, radius, spacing }: Theme) {
  return {
    hero: {
      ...card,
      borderRadius: radius.lg,
      gap: spacing.xs,
      padding: spacing.lg,
    },
    heroTop: {
      alignItems: 'center' as const,
      flexDirection: 'row' as const,
      justifyContent: 'space-between' as const,
    },
    hide: {
      color: colors.accent,
      fontSize: 13,
      fontWeight: '700' as const,
    },
    heroLabel: type.label,
    heroUsd: {
      color: colors.text,
      fontSize: 36,
      fontWeight: '800' as const,
      letterSpacing: -0.8,
    },
    heroNative: {
      color: colors.muted,
      fontSize: 15,
      fontWeight: '600' as const,
    },
    address: {
      color: colors.accent,
      fontWeight: '700' as const,
    },
    rail: {
      flexDirection: 'row' as const,
      justifyContent: 'space-between' as const,
    },
    section: {
      gap: spacing.sm,
    },
    sectionHead: {
      alignItems: 'center' as const,
      flexDirection: 'row' as const,
      justifyContent: 'space-between' as const,
    },
    sectionTitle: {
      color: colors.text,
      fontSize: 18,
      fontWeight: '700' as const,
    },
    link: {
      color: colors.accent,
      fontSize: 13,
      fontWeight: '700' as const,
    },
    empty: {
      color: colors.muted,
    },
    tx: {
      ...card,
      gap: 2,
    },
    txDir: type.label,
    txAmt: {
      color: colors.text,
      fontWeight: '700' as const,
    },
    txMeta: type.meta,
  };
}

export function HomeScreen() {
  const styles = useThemedStyles(homeStyles);
  const navigation = useNavigation<MainNavigation>();
  const { session, selectedChain, setSelectedChain, settings, setHideBalances, passkeyAccount, customTokens } = useWallet();
  const [balance, setBalance] = useState<bigint | null>(null);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [marketsError, setMarketsError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [tokens, setTokens] = useState<TokenRow[]>([]);
  const [portfolioTotal, setPortfolioTotal] = useState<number | null>(null);
  const [nativeMarket, setNativeMarket] = useState<MarketCoin | undefined>(undefined);
  const [strip, setStrip] = useState<MarketCoin[]>([]);

  const load = useCallback(async () => {
    if (!session) {
      return;
    }
    setError(null);
    setMarketsError(null);
    try {
      const portfolio = portfolioTokensForChain(selectedChain.id);
      const nativeId = geckoIdForNative(selectedChain.id);
      const geckoIds = [...new Set([nativeId, ...portfolio.map((item) => geckoIdForToken(item))].filter((id): id is string => Boolean(id)))];
      const [nextBalance, nextActivity, details, nextStrip] = await Promise.all([
        fetchBalance(session.address, selectedChain.id),
        // Indexers are optional. A Blockscout outage must not hide a live balance.
        fetchActivity(session.address, selectedChain.id, 5).catch(() => [] as ActivityItem[]),
        fetchMarketDetails(geckoIds).catch(() => {
          setMarketsError('Could not load live BoreDash prices.');
          return [] as MarketCoin[];
        }),
        fetchTopMarkets(8).catch(() => fetchTrendingCoins().catch(() => [] as MarketCoin[])),
      ]);
      const byId = indexMarketsById(details);
      const erc20 = portfolio.filter((item) => !item.native);
      const erc20Balances = await Promise.all(
        erc20.map((item) => fetchTokenBalance(session.address, item, selectedChain.id).catch(() => 0n)),
      );
      const amountByAddress = new Map(
        erc20.map((item, index) => [item.address.toLowerCase(), erc20Balances[index] ?? 0n]),
      );
      const nextTokens: TokenRow[] = portfolio.map((item) => {
        const geckoId = geckoIdForToken(item);
        const amount = item.native ? nextBalance : (amountByAddress.get(item.address.toLowerCase()) ?? 0n);
        return {
          token: item,
          amount,
          market: geckoId ? byId.get(geckoId) : undefined,
        };
      });
      setBalance(nextBalance);
      setActivity(nextActivity);
      setTokens(nextTokens);
      setPortfolioTotal(
        portfolioUsdTotal(nextTokens.map((row) => ({ token: row.token, amount: row.amount, priceUsd: row.market?.priceUsd }))),
      );
      setNativeMarket(nativeId ? byId.get(nativeId) : undefined);
      setStrip(nextStrip.slice(0, 6));
      if (details.length === 0 && nextStrip.length === 0) {
        setMarketsError('Could not load live BoreDash prices.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not refresh wallet.');
    }
  }, [selectedChain.id, session, customTokens]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );
  // One gas read each time Home is focused (the Gas screen itself refreshes every 12 s).
  const gas = useGas({ poll: false });

  if (!session) {
    return null;
  }

  const copy = async () => {
    await Clipboard.setStringAsync(session.address);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  // Every held token (native, stables, WETH, stETH, APE…) priced by its CoinGecko id; native-only until tokens load.
  const usdTotal =
    balance === null ? null : tokens.length ? portfolioTotal : usdValueFromUnits(balance, 18, nativeMarket?.priceUsd);

  return (
    <Screen
      inset="tab"
      title="Wallet"
      subtitle={selectedChain.name}
      refreshing={refreshing}
      onRefresh={async () => {
        setRefreshing(true);
        await load();
        setRefreshing(false);
      }}
    >
      <ChainPicker selected={selectedChain.id} onSelect={setSelectedChain} />
      {session.kind === 'passkey' ? <SmartWalletBadge deployed={passkeyAccount?.deployed ?? null} /> : null}
      <View style={styles.hero}>
        <View style={styles.heroTop}>
          <Text style={styles.heroLabel}>Available</Text>
          <Pressable onPress={() => setHideBalances(!settings.hideBalances)}>
            <Text style={styles.hide}>{settings.hideBalances ? 'Show' : 'Hide'}</Text>
          </Pressable>
        </View>
        <Text style={styles.heroUsd}>{settings.hideBalances ? '••••' : formatUsd(usdTotal)}</Text>
        <Text style={styles.heroNative}>
          {settings.hideBalances ? '••••' : balance === null ? '—' : formatNative(balance)} {selectedChain.symbol}
        </Text>
        <Pressable onPress={copy}>
          <Text style={styles.address}>{copied ? 'Copied' : shortenAddress(session.address)}</Text>
        </Pressable>
      </View>
      <View style={styles.rail}>
        <CircleAction label="Send" name="send" onPress={() => navigation.navigate('Send', {})} />
        <CircleAction label="Receive" name="receive" onPress={() => navigation.navigate('Receive')} />
        {BUY_CRYPTO_VISIBLE ? <CircleAction label="Buy" name="buy" onPress={() => navigation.navigate('Buy')} /> : null}
        <CircleAction label="Swap" name="swap" onPress={() => navigation.navigate('Swap', {})} />
        <CircleAction label="Stake" name="stake" onPress={() => navigation.navigate('Stake', {})} />
        <CircleAction label="Bridge" name="bridge" onPress={() => navigation.navigate('Bridge')} />
      </View>
      <Pressable onPress={() => navigation.navigate('Gas')} style={styles.section}>
        <View style={styles.sectionHead}>
          <Text style={styles.sectionTitle}>Ethereum gas</Text>
          <Text style={styles.link}>Live chart</Text>
        </View>
        <GasSummary snapshot={gas.snapshot} />
      </Pressable>
      <ErrorBanner message={error} />
      <ErrorBanner message={marketsError} />
      <View style={styles.section}>
        <View style={styles.sectionHead}>
          <Text style={styles.sectionTitle}>Tokens</Text>
          <Pressable onPress={() => navigation.navigate('TokenImport')}>
            <Text style={styles.link}>Import</Text>
          </Pressable>
        </View>
        {tokens.length === 0 ? (
          <Text style={styles.empty}>Loading token prices…</Text>
        ) : (
          tokens.map((row) => (
            <AssetRow
              key={`${row.token.chainId}-${row.token.address}-${row.token.symbol}`}
              token={row.token}
              amount={row.amount}
              market={row.market}
              hideBalances={settings.hideBalances}
              onPress={() =>
                row.token.native
                  ? navigation.navigate('Send', {})
                  : navigation.navigate('Swap', { fromSymbol: row.token.symbol })
              }
            />
          ))
        )}
      </View>
      {BITCOIN_ENABLED ? <BitcoinHomeSection /> : null}
      {SOLANA_ENABLED ? <SolanaHomeSection /> : null}
      <View style={styles.section}>
        <View style={styles.sectionHead}>
          <Text style={styles.sectionTitle}>Markets</Text>
          <Pressable onPress={() => navigation.navigate('Markets')}>
            <Text style={styles.link}>See all</Text>
          </Pressable>
        </View>
        {strip.length === 0 ? (
          <Text style={styles.empty}>Live BoreDash markets are offline or busy. Pull to refresh.</Text>
        ) : (
          strip.map((coin) => (
            <MarketRow key={coin.id} coin={coin} onPress={() => navigation.navigate('Markets')} />
          ))
        )}
      </View>
      <View style={styles.section}>
        <View style={styles.sectionHead}>
          <Text style={styles.sectionTitle}>Recent</Text>
          <Pressable onPress={() => navigation.navigate('Activity')}>
            <Text style={styles.link}>Activity</Text>
          </Pressable>
        </View>
        {activity.length === 0 ? (
          <Text style={styles.empty}>No transactions on {selectedChain.name} yet.</Text>
        ) : (
          activity.slice(0, 3).map((item) => (
            <Pressable key={item.hash} onPress={() => navigation.navigate('Activity')} style={styles.tx}>
              <Text style={styles.txDir}>{item.inbound ? 'Received' : 'Sent'}</Text>
              <Text style={styles.txAmt}>
                {item.inbound ? '+' : '−'}
                {settings.hideBalances ? '••••' : formatNative(item.valueWei)} {selectedChain.symbol}
              </Text>
              <Text style={styles.txMeta}>{formatTimestamp(item.timestamp)}</Text>
            </Pressable>
          ))
        )}
      </View>
    </Screen>
  );
}
