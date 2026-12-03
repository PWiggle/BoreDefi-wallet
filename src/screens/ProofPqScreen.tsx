import { useEffect, useState } from 'react';
import { Text } from 'react-native';

import { Button } from '../components/Button';
import { Screen } from '../components/Screen';
import { TxPreviewCard } from '../components/TxPreviewCard';
import { useThemedStyles, type Theme } from '../context/ThemeContext';
import { btcAccount, btcKeyAt } from '../wallet/bitcoin/derive';
import { buildSignedTx, planSend } from '../wallet/bitcoin/send';
import { generateMnemonic, mnemonicToSeed } from '../wallet/mnemonic';
import { openFromRecipient, sealToRecipient, signDeviceChallenge, verifyDeviceChallenge } from '../wallet/pq-vault';
import { assessShield } from '../wallet/shield';
import { createSplitBackup, restoreFromShares } from '../wallet/split-backup';
import type { TxPreview } from '../wallet/tx-simulate';
import { addPqLayer, decryptVault, encryptVault, encryptVaultPq, loadPqSecrets, tryDecryptVault, tryOpenVaultWithDek, tryUpgradeToPq } from '../wallet/vault-crypto';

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
      const created = await time('Create v3 vault (ML-KEM+X25519 + ML-DSA keygen, PBKDF2 210k)', () => encryptVaultPq(phrase, OWNER, pin), (v) => !!v.vault.pq);
      if (!created) throw new Error('vault');
      const { vault, dek } = created;
      await time('UNLOCK: PIN -> PBKDF2 210k -> AES + ML-DSA signature check', () => decryptVault(vault, pin), (o) => o.mnemonic === phrase);
      await time('Wrong PIN rejected', () => tryDecryptVault(vault, '000000'), (v) => v === null);
      const v2 = (await encryptVault(phrase, OWNER, pin)).vault;
      const opened = await decryptVault(v2, pin);
      const up = await time('v2 -> v3 migration (upgrade existing vault)', () => tryUpgradeToPq(v2, opened), (v) => !!v && !!v.pq);
      await time('Migrated vault still opens with PIN', () => up && decryptVault(up, pin), (o) => !!o && o.mnemonic === phrase);
      await time('Tamper (address changed) detected by ML-DSA', () => tryOpenVaultWithDek({ ...vault, address: '0x0000000000000000000000000000000000000001' }, dek), (v) => v === null);
      const keys = loadPqSecrets(vault, dek)!;
      const challenge = new Uint8Array([9, 8, 7, 6]);
      const auth = await time('ML-DSA-65 sign (device authorization)', () => signDeviceChallenge(challenge, keys.dsaSecretKey, keys.dsaPublicKey));
      await time('ML-DSA-65 verify', () => (auth ? verifyDeviceChallenge(challenge, auth) : false), (v) => v === true);
      const sealed = await time('ML-KEM-768+X25519 encapsulate + AES seal', () => sealToRecipient(new Uint8Array([1, 2, 3]), keys.kemPublicKey));
      await time('ML-KEM-768+X25519 decapsulate + open', () => (sealed ? openFromRecipient(sealed, keys.kemSecretKey) : null), (v) => !!v && v.length === 3);
      const holders = [
        { label: 'A', passphrase: 'proof passphrase one' },
        { label: 'B', passphrase: 'proof passphrase two' },
        { label: 'C', passphrase: 'proof passphrase three' },
      ];
      const split = await time('Split backup 2-of-3 (3 x PBKDF2 210k + Shamir + ML-DSA sign)', () => createSplitBackup(vault, dek, holders, 2));
      if (split) {
        const r = await time('Restore from shares 1+3 (decrypt, combine, verify, open)', () => restoreFromShares(split.backup, [0, 2].map((i) => ({ file: split.shares[i], passphrase: holders[i].passphrase }))), (v) => v.ok && v.mnemonic === phrase);
        void r;
        await time('One share alone cannot restore', () => restoreFromShares(split.backup, [{ file: split.shares[0], passphrase: holders[0].passphrase }]), (v) => !v.ok);
      }
      const seed = await mnemonicToSeed('abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
      const acct = btcAccount(seed);
      await time('Bitcoin BIP84 address vector (bc1qcr8te4kr…)', () => btcKeyAt(acct, 0).address, (a) => a === 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu');
      await time('Bitcoin: build + sign segwit tx', () => {
        const k = btcKeyAt(acct, 0);
        const to = btcKeyAt(acct, 3).address;
        const plan = planSend([{ txid: 'aa'.repeat(32), vout: 0, value: 100000n, confirmed: true, key: k }], to, 30000n, 2);
        return buildSignedTx(acct, plan, to, btcKeyAt(acct, 0, true));
      }, (t) => t.hex.length > 200);
      void addPqLayer;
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
