import { NavigationContainer, DefaultTheme, createNavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Linking, Platform, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { initialWindowMetrics, SafeAreaProvider } from 'react-native-safe-area-context';

import { LaunchSplash } from './src/components/LaunchSplash';
import { WalletConnectOverlay } from './src/components/WalletConnectOverlay';
import { WebTestBanner } from './src/components/WebTestBanner';
import { LedgerProvider } from './src/context/LedgerContext';
import { ThemeProvider, useTheme, useThemedStyles } from './src/context/ThemeContext';
import { WalletConnectProvider } from './src/context/WalletConnectContext';
import { WalletProvider, useWallet } from './src/context/WalletContext';
import type { MainStackParamList } from './src/navigation';

import { MainTabs } from './src/navigation/MainTabs';
import { ActivityScreen } from './src/screens/ActivityScreen';
import { BackupSeedScreen } from './src/screens/BackupSeedScreen';
import { BridgeScreen } from './src/screens/BridgeScreen';
import { BuyScreen } from './src/screens/BuyScreen';
import { ChangePinScreen } from './src/screens/ChangePinScreen';
import { GasScreen } from './src/screens/GasScreen';
import { ImportWalletScreen } from './src/screens/ImportWalletScreen';
import { LedgerScreen } from './src/screens/LedgerScreen';
import { NftImportScreen } from './src/screens/NftImportScreen';
import { NftReceiveScreen } from './src/screens/NftReceiveScreen';
import { NftSendScreen } from './src/screens/NftSendScreen';
import { ProtectedCollectionsScreen } from './src/screens/ProtectedCollectionsScreen';
import { ReceiveScreen } from './src/screens/ReceiveScreen';
import { ResetWalletScreen } from './src/screens/ResetWalletScreen';
import { BitcoinScreen } from './src/screens/BitcoinScreen';
import { ReadinessScreen } from './src/screens/ReadinessScreen';
import { SplitBackupScreen } from './src/screens/SplitBackupScreen';
import { RevealSeedScreen } from './src/screens/RevealSeedScreen';
import { ScanQrScreen } from './src/screens/ScanQrScreen';
import { SendScreen } from './src/screens/SendScreen';
import { SetPinScreen } from './src/screens/SetPinScreen';
import { SolanaActivityScreen } from './src/screens/SolanaActivityScreen';
import { SolanaReceiveScreen } from './src/screens/SolanaReceiveScreen';
import { SolanaSendScreen } from './src/screens/SolanaSendScreen';
import { BUY_CRYPTO_VISIBLE } from './src/wallet/onramp/config';
import { SOLANA_ENABLED } from './src/wallet/solana/config';
import { StakeScreen } from './src/screens/StakeScreen';
import { SwapScreen } from './src/screens/SwapScreen';
import { SolanaSwapScreen } from './src/screens/SolanaSwapScreen';
import { UnlockScreen } from './src/screens/UnlockScreen';
import { VerifySeedScreen } from './src/screens/VerifySeedScreen';
import { WalletConnectScreen } from './src/screens/WalletConnectScreen';
import { WelcomeScreen } from './src/screens/WelcomeScreen';
import { phoneWidth } from './src/theme';
import { extractWalletConnectUri } from './src/wallet/wc';


/**
 * Proof screens are required only when EXPO_PUBLIC_PROOF_MODE is the literal '1'. babel-plugin-proof-mode-dce strips
 * the require()s in store builds so Metro never graphs those modules.
 * This must be a plain function called inline, NOT a <Component/>: React Navigation only accepts Screen, Group or
 * Fragment as direct children of a navigator, and anything else throws as soon as the navigator renders (right after unlock).
 */
function proofStackScreens(Stack: ReturnType<typeof createNativeStackNavigator<MainStackParamList>>) {
  if (process.env.EXPO_PUBLIC_PROOF_MODE !== '1') {
    return null;
  }
  const { ProofPqScreen } = require('./src/screens/ProofPqScreen') as typeof import('./src/screens/ProofPqScreen');
  const { ProofScreen } = require('./src/screens/ProofScreen') as typeof import('./src/screens/ProofScreen');
  return (
    <>
      <Stack.Screen name="ProofPq" component={ProofPqScreen} options={{ title: 'PQ proof' }} />
      <Stack.Screen name="Proof" component={ProofScreen} options={{ title: 'Proof' }} />
    </>
  );
}

const OnboardingStack = createNativeStackNavigator();
const MainStack = createNativeStackNavigator<MainStackParamList>();
const navigationRef = createNavigationContainerRef<MainStackParamList>();

function WalletConnectDeepLink() {
  const { phase } = useWallet();
  const pendingRef = useRef<string | null>(null);
  const initialHandled = useRef(false);
  useEffect(() => {
    const tryNavigate = (uri: string) => {
      if (phase !== 'unlocked' || !navigationRef.isReady()) {
        pendingRef.current = uri;
        return;
      }
      navigationRef.navigate('WalletConnect', { uri });
      pendingRef.current = null;
    };
    if (pendingRef.current) {
      tryNavigate(pendingRef.current);
    }
    const open = (url: string | null) => {
      const uri = url ? extractWalletConnectUri(url) : null;
      if (uri) {
        tryNavigate(uri);
      }
    };
    const sub = Linking.addEventListener('url', ({ url }) => open(url));
    // The launch URL is handled once; re-reading it after every lock/unlock would re-pair a used link.
    if (!initialHandled.current) {
      void Linking.getInitialURL().then((url) => {
        if (url && extractWalletConnectUri(url)) {
          initialHandled.current = true;
        }
        open(url);
      });
    }
    return () => sub.remove();
  }, [phase]);
  return null;
}

function useStackScreenOptions() {
  const { colors } = useTheme();
  return useMemo(
    () => ({
      headerStyle: { backgroundColor: colors.bg },
      headerTintColor: colors.text,
      headerTitleStyle: { fontWeight: '700' as const },
      headerShadowVisible: false,
      contentStyle: { backgroundColor: colors.bg },
    }),
    [colors],
  );
}

function BootScreen() {
  const { colors } = useTheme();
  const styles = useThemedStyles(({ colors: palette }) => ({
    boot: {
      alignItems: 'center' as const,
      backgroundColor: palette.bg,
      flex: 1,
      justifyContent: 'center' as const,
    },
  }));
  return (
    <View style={styles.boot}>
      <ActivityIndicator color={colors.accent} size="large" />
    </View>
  );
}

function RootNavigator() {
  const { phase } = useWallet();
  const stackScreenOptions = useStackScreenOptions();

  if (phase === 'booting') {
    return <BootScreen />;
  }

  if (phase === 'locked') {
    return <UnlockScreen />;
  }

  if (phase === 'unlocked') {
    return (
      <MainStack.Navigator screenOptions={stackScreenOptions}>
        <MainStack.Screen name="Tabs" component={MainTabs} options={{ headerShown: false }} />
        <MainStack.Screen name="Receive" component={ReceiveScreen} />
        {BUY_CRYPTO_VISIBLE ? <MainStack.Screen name="Buy" component={BuyScreen} options={{ title: 'Buy crypto' }} /> : null}
        <MainStack.Screen name="Send" component={SendScreen} initialParams={{}} />
        <MainStack.Screen name="ScanQr" component={ScanQrScreen} options={{ title: 'Scan QR' }} />
        <MainStack.Screen name="Swap" component={SwapScreen} initialParams={{}} />
        <MainStack.Screen name="Stake" component={StakeScreen} initialParams={{}} />
        <MainStack.Screen name="Bridge" component={BridgeScreen} />
        <MainStack.Screen name="Gas" component={GasScreen} options={{ title: 'Gas' }} />
        {proofStackScreens(MainStack)}
        {SOLANA_ENABLED ? (
          <MainStack.Screen name="SolanaReceive" component={SolanaReceiveScreen} options={{ title: 'Receive SOL' }} />
        ) : null}
        {SOLANA_ENABLED ? (
          <MainStack.Screen name="SolanaSend" component={SolanaSendScreen} options={{ title: 'Send on Solana' }} initialParams={{}} />
        ) : null}
        {SOLANA_ENABLED ? (
          <MainStack.Screen name="SolanaActivity" component={SolanaActivityScreen} options={{ title: 'Solana activity' }} />
        ) : null}
        {SOLANA_ENABLED ? (
          <MainStack.Screen name="SolanaSwap" component={SolanaSwapScreen} options={{ title: 'Swap on Solana' }} initialParams={{}} />
        ) : null}
        <MainStack.Screen name="Ledger" component={LedgerScreen} />
        <MainStack.Screen name="NftSend" component={NftSendScreen} options={{ title: 'Send NFT' }} initialParams={{}} />
        <MainStack.Screen name="NftReceive" component={NftReceiveScreen} options={{ title: 'Receive NFT' }} />
        <MainStack.Screen name="NftImport" component={NftImportScreen} options={{ title: 'Import NFT' }} />
        <MainStack.Screen name="WalletConnect" component={WalletConnectScreen} options={{ title: 'WalletConnect' }} />
        <MainStack.Screen
          name="ProtectedCollections"
          component={ProtectedCollectionsScreen}
          options={{ title: 'Protected collections' }}
        />
        <MainStack.Screen name="Activity" component={ActivityScreen} />
        <MainStack.Screen
          name="RevealSeed"
          component={RevealSeedScreen}
          options={{ title: 'Recovery phrase' }}
        />
        <MainStack.Screen name="Bitcoin" component={BitcoinScreen} options={{ title: 'Bitcoin' }} />
        <MainStack.Screen name="Readiness" component={ReadinessScreen} options={{ title: 'Quantum readiness' }} />
        <MainStack.Screen name="SplitBackup" component={SplitBackupScreen} options={{ title: 'Split backup' }} />
        <MainStack.Screen
          name="ChangePin"
          component={ChangePinScreen}
          options={{ title: 'Change PIN' }}
        />
        <MainStack.Screen
          name="ResetWallet"
          component={ResetWalletScreen}
          options={{ title: 'Delete wallet' }}
        />
      </MainStack.Navigator>
    );
  }

  return (
    <OnboardingStack.Navigator
      screenOptions={{
        ...stackScreenOptions,
        headerShown: false,
        headerBackVisible: false,
        gestureEnabled: false,
      }}
    >
      {phase === 'welcome' ? (
        <OnboardingStack.Screen name="Welcome" component={WelcomeScreen} />
      ) : null}
      {phase === 'backup' ? (
        <OnboardingStack.Screen name="Backup" component={BackupSeedScreen} />
      ) : null}
      {phase === 'verify' ? (
        <OnboardingStack.Screen name="Verify" component={VerifySeedScreen} />
      ) : null}
      {phase === 'import' ? (
        <OnboardingStack.Screen name="Import" component={ImportWalletScreen} />
      ) : null}
      {phase === 'set-pin' ? (
        <OnboardingStack.Screen name="SetPin" component={SetPinScreen} />
      ) : null}
    </OnboardingStack.Navigator>
  );
}

function ThemedApp() {
  const { colors, scheme } = useTheme();
  const [launchVisible, setLaunchVisible] = useState(true);
  const dismissLaunch = useCallback(() => setLaunchVisible(false), []);
  const styles = useThemedStyles(({ colors: palette }) => ({
    root: {
      backgroundColor: palette.canvas,
      flex: 1,
    },
    frame: {
      alignItems: 'center' as const,
      backgroundColor: palette.canvas,
      flex: 1,
    },
    phone: {
      backgroundColor: palette.bg,
      flex: 1,
      maxWidth: phoneWidth,
      overflow: 'hidden' as const,
      width: '100%' as const,
      ...(Platform.OS === 'web'
        ? {
            borderColor: palette.border,
            borderLeftWidth: 1,
            borderRightWidth: 1,
          }
        : null),
    },
  }));
  const navTheme = useMemo(
    () => ({
      ...DefaultTheme,
      dark: scheme === 'dark',
      colors: {
        ...DefaultTheme.colors,
        background: colors.bg,
        card: colors.bg,
        text: colors.text,
        border: colors.border,
        primary: colors.accent,
      },
    }),
    [colors, scheme],
  );

  return (
    <GestureHandlerRootView style={styles.root}>
      <View style={styles.frame}>
        <View style={styles.phone}>
          <SafeAreaProvider initialMetrics={initialWindowMetrics}>
            <WebTestBanner />
            <NavigationContainer ref={navigationRef} theme={navTheme}>
              <StatusBar hidden={false} style={scheme === 'dark' ? 'light' : 'dark'} />
              <RootNavigator />
              <WalletConnectDeepLink />
              <WalletConnectOverlay />
            </NavigationContainer>
            {launchVisible ? <LaunchSplash onDismiss={dismissLaunch} /> : null}
          </SafeAreaProvider>
        </View>
      </View>
    </GestureHandlerRootView>
  );
}

export default function App() {
  // iOS app-switcher blur and screen-capture blocking are OFF in this build. expo-screen-capture 57.0.2
  // re-parents the key window and adds a blur overlay on every willResignActive; the Face ID sheet
  // triggers both, which flickered the unlock screen and could leave the PIN pad unresponsive on
  // TestFlight build 30. Android keeps FLAG_SECURE, and the recovery-phrase screens keep their own
  // usePreventScreenCapture. Turn this back on after the library fix ships.
  return (
    <WalletProvider>
      <ThemeProvider>
        <LedgerProvider>
          <WalletConnectProvider>
            <ThemedApp />
          </WalletConnectProvider>
        </LedgerProvider>
      </ThemeProvider>
    </WalletProvider>
  );
}
