import { useState } from 'react';
import { Share, Text, TextInput, View } from 'react-native';
import { usePreventScreenCapture } from 'expo-screen-capture';
import QRCode from 'react-native-qrcode-svg';

import { Button } from '../components/Button';
import { ErrorBanner } from '../components/ErrorBanner';
import { Screen } from '../components/Screen';
import { useTheme, useThemedStyles, type Theme } from '../context/ThemeContext';
import { useWallet } from '../context/WalletContext';
import { checkPassphrase, generatePassphrase, MIN_PASSPHRASE_LEN } from '../wallet/split-backup';

function styles({ colors, type, spacing, field }: Theme) {
  return {
    input: { ...field, marginBottom: spacing.sm },
    note: { ...type.subtitle, marginBottom: spacing.sm },
    label: { color: colors.text, marginBottom: spacing.xs, fontWeight: '600' as const },
    box: { alignItems: 'center' as const, marginVertical: spacing.sm },
  };
}

const NAMES = ['Holder 1', 'Holder 2', 'Holder 3'];

export function SplitBackupScreen() {
  usePreventScreenCapture();
  const { colors } = useTheme();
  const st = useThemedStyles(styles);
  const { createSplitBackupFiles } = useWallet();
  const [pin, setPin] = useState('');
  const [labels, setLabels] = useState(NAMES);
  const [pass, setPass] = useState(['', '', '']);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ backup: string; shares: string[] } | null>(null);
  const [qr, setQr] = useState<number | null>(null);
  /** Which holders got a generated passphrase (shown once so it can be written down for that holder). */
  const [shown, setShown] = useState<boolean[]>([false, false, false]);
  const generate = (i: number) => {
    setPass(pass.map((l, j) => (j === i ? generatePassphrase() : l)));
    setShown(shown.map((v, j) => (j === i ? true : v)));
  };

  const create = async () => {
    setError(null);
    for (const p of pass) {
      const bad = checkPassphrase(p);
      if (bad) return setError(bad);
    }
    if (new Set(pass).size !== 3) return setError('Each holder needs a different passphrase.');
    setBusy(true);
    try {
      const out = await createSplitBackupFiles(pin, labels.map((label, i) => ({ label: label || NAMES[i], passphrase: pass[i] })));
      if (!out) setError('Incorrect PIN.');
      else setResult(out);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create the backup.');
    }
    setBusy(false);
    setPin('');
    setPass(['', '', '']);
    setShown([false, false, false]);
  };

  if (result) {
    return (
      <Screen
        title="Backup ready"
        subtitle="Any 2 of the 3 shares (with their passphrases) plus the backup file restore your wallet. The backup file alone, or with one share, cannot. Your PIN is not in any of these files."
      >
        <Button label="Share backup file (keep with any holder)" onPress={() => Share.share({ message: result.backup })} />
        {result.shares.map((s, i) => (
          <View key={i}>
            <Text style={st.label}>{labels[i] || NAMES[i]} share</Text>
            <Button label="Share encrypted share file" variant="secondary" onPress={() => Share.share({ message: s })} />
            <Button label={qr === i ? 'Hide QR' : 'Show QR (encrypted share only)'} variant="ghost" onPress={() => setQr(qr === i ? null : i)} />
            {qr === i ? (
              <View style={st.box}>
                <QRCode value={s} size={220} backgroundColor={colors.qrBg} color={colors.qrFg} />
              </View>
            ) : null}
          </View>
        ))}
        <Text style={st.note}>Tell each holder their passphrase in person. Do not send passphrase and share together.</Text>
        <Text style={st.note}>Made a split backup before this update? Delete that old backup file and its shares: the old format could be opened by guessing your PIN.</Text>
      </Screen>
    );
  }

  return (
    <Screen
      title="Split backup (2 of 3)"
      subtitle="Locks your recovery phrase with a new backup key and splits that key into 3 encrypted shares. Any 2 shares open it; one cannot. Your recovery phrase is never shown, and your PIN is not in any file."
      footer={<Button label="Create shares" loading={busy} onPress={create} />}
    >
      <ErrorBanner message={error} />
      <Text style={st.label}>Your PIN</Text>
      <TextInput style={st.input} secureTextEntry keyboardType="number-pad" maxLength={6} value={pin} onChangeText={setPin} placeholderTextColor={colors.muted} />
      {[0, 1, 2].map((i) => (
        <View key={i}>
          <TextInput style={st.input} value={labels[i]} onChangeText={(t) => setLabels(labels.map((l, j) => (j === i ? t : l)))} placeholder="Holder name" placeholderTextColor={colors.muted} />
          <TextInput
            style={st.input}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            value={pass[i]}
            onChangeText={(t) => setPass(pass.map((l, j) => (j === i ? t : l)))}
            placeholder={`Passphrase (${MIN_PASSPHRASE_LEN}+ characters)`}
            placeholderTextColor={colors.muted}
          />
          <Button label="Generate a strong passphrase" variant="ghost" onPress={() => generate(i)} />
          {shown[i] && pass[i] ? (
            <Text style={st.note} selectable>
              {labels[i] || NAMES[i]} passphrase: {pass[i]} (write it down for this holder only)
            </Text>
          ) : null}
        </View>
      ))}
    </Screen>
  );
}
