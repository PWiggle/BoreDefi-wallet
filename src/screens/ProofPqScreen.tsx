import { useEffect, useState } from 'react';
import { Text } from 'react-native';

import { Button } from '../components/Button';
import { Screen } from '../components/Screen';
import { TxPreviewCard } from '../components/TxPreviewCard';
import { useThemedStyles, type Theme } from '../context/ThemeContext';
import { btcAccount, btcKeyAt } from '../wallet/bitcoin/derive';
import { buildSignedTx, planSend } from '../wallet/bitcoin/send';
import { generateMnemonic, mnemonicToSeed } from '../wallet/mnemonic';
import { assessShield } from '../wallet/shield';
import { createSplitBackup, createSplitBackupV2, generatePassphrase, restoreAnyBackup, restoreFromSharesV2 } from '../wallet/split-backup';
import type { TxPreview } from '../wallet/tx-simulate';
import { encryptVault, encryptVaultPq } from '../wallet/vault-crypto';
import { memoryVaultStore } from '../wallet/vault-memory-store';
import { changePinCore, createVault, legacyPinHash, unlockWithBiometricsCore, unlockWithPinCore, vaultFormat, parseAnyVault } from '../wallet/vault-session';
import { openVaultV4WithDek } from '../wallet/vault-v4';

/**
 * Proof builds only (EXPO_PUBLIC_PROOF_MODE=1). Runs the post-quantum, split-backup, shield and Bitcoin code on the
 * device runtime (Hermes) with a throwaway random phrase that is never displayed, and shows PASS/FAIL plus timings.
 */
const styles = ({ colors, type, spacing }: Theme) => ({
  pass: { color: colors.accent, marginBottom: 2, fontSize: 13 },
  fail: { color: colors.danger, marginBottom: 2, fontSize: 13 },
  head: { color: colors.text, fontWeight: '700' as const, marginTop: spacing.md, marginBottom: spacing.xs },
  note: type.subtitle,
});

type Line = { ok: boolean; text: string };
const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

function previewFor(input: Parameters<typeof assessShield>[0]): TxPreview {
  const v = assessShield(input);
  return {
    status: 'simulated', willFail: false, failReason: null, gasUsed: null, note: 'Proof fixture (not a real request).',
    lines: [{ tone: v.level === 'clear' ? 'info' : 'danger', text: v.headline }, ...v.findings.map((f) => ({ tone: 'danger' as const, text: f.text }))],
    shield: v,
  };
}

const OWNER = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const SPENDER = '0x7f367cc41522ce07553e823bf3be79a889debe1b';
const TOKEN = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
const MAX = 'f'.repeat(64);
const approveData = `0x095ea7b3${'0'.repeat(24)}${SPENDER.slice(2)}${MAX}`;
const approveAllData = `0xa22cb465${'0'.repeat(24)}${SPENDER.slice(2)}${'0'.repeat(63)}1`;

export function ProofPqScreen() {
  const st = useThemedStyles(styles);
  const [lines, setLines] = useState<Line[]>([]);
  const [running, setRunning] = useState(false);

  const run = async () => {
    setRunning(true);
    const out: Line[] = [];
    const log = (ok: boolean, name: string, ms?: number) => {
      const text = `${ok ? 'PASS' : 'FAIL'} ${name}${ms !== undefined ? ` — ${ms.toFixed(0)} ms` : ''}`;
      out.push({ ok, text });
      console.log(`[PQPROOF] ${text}`);
      setLines([...out]);
    };
    const time = async <T,>(name: string, fn: () => Promise<T> | T, check: (v: T) => boolean = () => true) => {
      const t = now();
      try {
        const v = await fn();
        log(check(v), name, now() - t);
        return v;
      } catch (e) {
        log(false, `${name} (${e instanceof Error ? e.message : 'error'})`, now() - t);
        return null;
      }
    };
    try {
      const phrase = generateMnemonic(12);
      const pin = '482916';
      // In-memory stand-in for the phone's secure storage; same vault code the app runs.
      const store = memoryVaultStore();
      const made = await time('Create v4 vault (scrypt N=2^15 + device key + ML-KEM-768+X25519)', () => createVault(store, phrase, OWNER, pin), (v) => v.vault.version === 4);
      if (!made) throw new Error('vault');
      await time('UNLOCK v4 with PIN (scrypt + decapsulate + AES)', () => unlockWithPinCore(store, pin), (r) => r.status === 'ok' && r.opened.mnemonic === phrase);
      await time('Wrong PIN rejected', () => unlockWithPinCore(store, '000000'), (r) => r.status === 'wrong-pin');
      const keys = store.deviceKeys;
      store.deviceKeys = null;
      await time('Vault record + right PIN but no device keys: cannot open', () => unlockWithPinCore(store, pin), (r) => r.status === 'device-keys-missing');
      store.deviceKeys = keys;
      store.gatedDek = made.dek;
      await time('Biometric path (gated vault key) opens v4', () => unlockWithBiometricsCore(store, 'proof'), (r) => r.status === 'ok' && r.opened.mnemonic === phrase);
      await time('PIN change keeps the wallet', async () => (await changePinCore(store, pin, '135246')).status === 'ok' && (await unlockWithPinCore(store, '135246')).status === 'ok', (v) => v);
      for (const from of [1, 2, 3] as const) {
        const old = memoryVaultStore();
        if (from === 1) {
          old.vault = { version: 1, address: OWNER, mnemonic: phrase };
          old.pinRecord = { salt: 'proof-salt', hash: legacyPinHash(pin, 'proof-salt') };
        } else {
          old.vault = (from === 2 ? await encryptVault(phrase, OWNER, pin) : await encryptVaultPq(phrase, OWNER, pin)).vault;
        }
        await time(`Migrate v${from} -> v4 on PIN unlock`, () => unlockWithPinCore(old, pin), (r) => r.status === 'ok' && r.migratedFrom === from && vaultFormat(parseAnyVault(old.vault)) === 4 && !old.pinRecord);
        await time(`Migrated v${from} vault opens again with PIN`, () => unlockWithPinCore(old, pin), (r) => r.status === 'ok' && r.opened.mnemonic === phrase && r.migratedFrom === null);
      }
      const tampered = { ...made.vault, address: '0x0000000000000000000000000000000000000001' };
      await time('Tamper (address changed) detected', () => openVaultV4WithDek(tampered, made.dek), (v) => v === null);
      const holders = [
        { label: 'A', passphrase: generatePassphrase() },
        { label: 'B', passphrase: generatePassphrase() },
        { label: 'C', passphrase: generatePassphrase() },
      ];
      const split = await time('Split backup v2 2-of-3 (3 x scrypt + Shamir + ML-DSA-65 sign)', () => createSplitBackupV2({ mnemonic: phrase, address: OWNER }, holders, 2));
      if (split) {
        await time('Backup file has no PIN-wrapped key', () => JSON.stringify(split.backup), (t) => !/wrappedDek|salt|iterations/.test(t));
        await time('Restore v2 from shares 1+3', () => restoreFromSharesV2(split.backup, [0, 2].map((i) => ({ file: split.shares[i], passphrase: holders[i].passphrase }))), (v) => v.ok && v.mnemonic === phrase);
        await time('Backup file + 1 share cannot restore', () => restoreFromSharesV2(split.backup, [{ file: split.shares[0], passphrase: holders[0].passphrase }]), (v) => !v.ok);
      }
      const v3 = await encryptVaultPq(phrase, OWNER, pin);
      const legacyHolders = holders.map((h, i) => ({ label: h.label, passphrase: `legacy-proof-${i}-passphrase` }));
      const old = await time('Old (v1) backup still restores', async () => {
        const b = await createSplitBackup(v3.vault, v3.dek, legacyHolders, 2);
        return restoreAnyBackup({ version: 1, file: b.backup }, [0, 1].map((i) => ({ share: { version: 1 as const, file: b.shares[i] }, passphrase: legacyHolders[i].passphrase })));
      }, (r) => r.ok && r.mnemonic === phrase && r.legacy === true);
      void old;
      const seed = await mnemonicToSeed('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
      const acct = btcAccount(seed);
      await time('Bitcoin BIP84 address vector (bc1qcr8te4kr…)', () => btcKeyAt(acct, 0).address, (a) => a === 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu');
      await time('Bitcoin: build + sign segwit tx', () => {
        const k = btcKeyAt(acct, 0);
        const to = btcKeyAt(acct, 3).address;
        const plan = planSend([{ txid: 'aa'.repeat(32), vout: 0, value: 100000n, confirmed: true, key: k }], to, 30000n, 2);
        return buildSignedTx(acct, plan, to, btcKeyAt(acct, 0, true));
      }, (t) => t.hex.length > 200);
    } catch (e) {
      log(false, `Harness error ${e instanceof Error ? e.message : ''}`);
    }
    setRunning(false);
  };

  useEffect(() => {
    void run();
  }, []);

  const base = { method: 'eth_sendTransaction', owner: OWNER, effects: [], simulated: true };
  const fixtures: { title: string; preview: TxPreview }[] = [
    { title: 'Unlimited token approval', preview: previewFor({ ...base, params: [{ from: OWNER, to: TOKEN, data: approveData }] }) },
    { title: 'setApprovalForAll (all NFTs)', preview: previewFor({ ...base, params: [{ from: OWNER, to: TOKEN, data: approveAllData }] }) },
    { title: 'Phishing look-alike site', preview: previewFor({ ...base, params: [{ from: OWNER, to: TOKEN, data: '0x' }], origin: 'https://app.uniswap-0rg.com' }) },
  ];

  return (
    <Screen title="Post-quantum proof" subtitle="Runs on this device with a throwaway wallet. No recovery words are ever shown." footer={<Button label="Run again" loading={running} onPress={run} />}>
      <Text style={st.head}>Runtime checks</Text>
      {lines.map((l) => (
        <Text key={l.text} style={l.ok ? st.pass : st.fail}>{l.text}</Text>
      ))}
      <Text style={st.head}>Drainer shield verdicts</Text>
      {fixtures.map((f) => (
        <Text key={f.title} style={st.note}>{f.title}</Text>
      ))}
      {fixtures.map((f) => (
        <TxPreviewCard key={f.title} preview={f.preview} />
      ))}
    </Screen>
  );
}
