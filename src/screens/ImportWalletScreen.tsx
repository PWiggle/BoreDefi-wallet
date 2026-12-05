import { usePreventScreenCapture } from 'expo-screen-capture';
import { Fragment, useRef, useState } from 'react';
import { Text, TextInput } from 'react-native';

import { parseAnyBackupFile, parseAnyShareFile, restoreAnyBackup } from '../wallet/split-backup';
import { ShareQrScanner } from '../components/ShareQrScanner';
import { Button } from '../components/Button';
import { ErrorBanner } from '../components/ErrorBanner';
import { Screen } from '../components/Screen';
import { SecuringWallet } from '../components/SecuringWallet';
import { useTheme, useThemedStyles, type Theme } from '../context/ThemeContext';
import { useWallet } from '../context/WalletContext';

function importStyles({ field }: Theme) {
  return {
    input: {
      ...field,
      lineHeight: 24,
      minHeight: 180,
      paddingVertical: 14,
    },
  };
}

export function ImportWalletScreen() {
  const { colors } = useTheme();
  const styles = useThemedStyles(importStyles);
  const { importMnemonic, cancelOnboarding } = useWallet();
  // Seed phrase is typed here: block screenshots / screen recording like the other seed screens.
  usePreventScreenCapture();
  const [phrase, setPhrase] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const started = useRef(false);
  const [mode, setMode] = useState<'phrase' | 'shares'>('phrase');
  const [backupText, setBackupText] = useState('');
  const [shareText, setShareText] = useState(['', '']);
  const [sharePass, setSharePass] = useState(['', '']);
  const [scanSlot, setScanSlot] = useState<number | null>(null);

  const restoreShares = async () => {
    if (started.current) return;
    setError(null);
    const backup = parseAnyBackupFile(backupText.trim());
    const files = shareText.map((t) => parseAnyShareFile(t.trim()));
    if (!backup || files.some((f) => !f)) {
      setError('Paste the backup file and two share files.');
      return;
    }
    started.current = true;
    setImporting(true);
    // Old (1.0.11) and current backups both restore. Readiness then asks for a new-format backup.
    const r = await restoreAnyBackup(backup, files.map((share, i) => ({ share: share!, passphrase: sharePass[i] })));
    if (!r.ok) {
      started.current = false;
      setImporting(false);
      setError(r.error);
      return;
    }
    // The phrase stays in memory and goes straight into the normal import flow (new PIN next). It is never shown.
    importMnemonic(r.mnemonic).catch((err) => {
      started.current = false;
      setImporting(false);
      setError(err instanceof Error ? err.message : 'Could not restore.');
    });
  };

  const submit = () => {
    if (started.current) {
      return;
    }
    started.current = true;
    setError(null);
    setImporting(true);
    setTimeout(() => {
      importMnemonic(phrase).catch((err) => {
        started.current = false;
        setImporting(false);
        setError(err instanceof Error ? err.message : 'Could not import that phrase.');
      });
    }, 50);
  };

  return (
    <Screen
      title="Import wallet"
      subtitle="Enter your 12 or 24 word BIP39 recovery phrase. It is stored only on this device."
      footer={
        <>
          <Button label={mode === 'phrase' ? 'Import' : 'Restore'} onPress={mode === 'phrase' ? submit : restoreShares} loading={importing} />
          <Button
            label={mode === 'phrase' ? 'Restore from split backup instead' : 'Use recovery phrase instead'}
            variant="secondary"
            onPress={() => setMode(mode === 'phrase' ? 'shares' : 'phrase')}
            disabled={importing}
          />
          <Button label="Back" variant="ghost" onPress={cancelOnboarding} disabled={importing} />
        </>
      }
    >
      <ErrorBanner message={error} />
      {importing ? <SecuringWallet label="Importing wallet…" /> : null}
      {mode === 'phrase' ? (
        <TextInput
          multiline
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          spellCheck={false}
          importantForAutofill="no"
          editable={!importing}
          textAlignVertical="top"
          value={phrase}
          onChangeText={setPhrase}
          style={styles.input}
          placeholder="word1 word2 word3 …"
          placeholderTextColor={colors.muted}
        />
      ) : (
        <>
          <Text style={{ color: colors.muted, marginBottom: 8 }}>Paste the backup file, then any two share files with their passphrases.</Text>
          <TextInput multiline autoCapitalize="none" autoCorrect={false} editable={!importing} value={backupText} onChangeText={setBackupText} style={styles.input} placeholder="Backup file" placeholderTextColor={colors.muted} />
          {[0, 1].map((i) => (
            <Fragment key={i}>
              <Button label={`Scan share ${i + 1} QR`} variant="secondary" onPress={() => setScanSlot(i)} disabled={importing} />
              <TextInput multiline autoCapitalize="none" autoCorrect={false} editable={!importing} value={shareText[i]} onChangeText={(t) => setShareText(shareText.map((x, j) => (j === i ? t : x)))} style={styles.input} placeholder={`Share file ${i + 1}`} placeholderTextColor={colors.muted} />
              <TextInput secureTextEntry autoCapitalize="none" autoCorrect={false} editable={!importing} value={sharePass[i]} onChangeText={(t) => setSharePass(sharePass.map((x, j) => (j === i ? t : x)))} style={styles.input} placeholder={`Passphrase ${i + 1}`} placeholderTextColor={colors.muted} />
            </Fragment>
          ))}
        </>
      )}
      <ShareQrScanner
        visible={scanSlot !== null}
        onClose={() => setScanSlot(null)}
        onScan={(text) => {
          if (scanSlot !== null && parseAnyShareFile(text.trim())) {
            setShareText(shareText.map((x, j) => (j === scanSlot ? text.trim() : x)));
            setScanSlot(null);
          }
        }}
      />
    </Screen>
  );
}
