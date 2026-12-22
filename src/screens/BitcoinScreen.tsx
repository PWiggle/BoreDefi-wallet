import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import QRCode from 'react-native-qrcode-svg';

import { Button } from '../components/Button';
import { ErrorBanner } from '../components/ErrorBanner';
import { Screen } from '../components/Screen';
import { useTheme, useThemedStyles, type Theme } from '../context/ThemeContext';
import { useWallet } from '../context/WalletContext';
import { collectUtxos, history, netForWallet, pickReceiveIndex, scanAccount, summarizeBtc, type BtcScan } from '../wallet/bitcoin/account';
import { btcAccount, btcKeyAt, isBtcAddress, type BtcKey } from '../wallet/bitcoin/derive';
import { createEsplora, type BtcTx, type FeeRates } from '../wallet/bitcoin/esplora';
import { buildSignedTx, leftoverOnSpentAddresses, planSend, planSweep, type FeeChoice, type Plan } from '../wallet/bitcoin/send';
import { btcText, SATS_PER_BTC } from '../wallet/bitcoin/format';
import { mnemonicToSeed } from '../wallet/mnemonic';
import { loadBtcLastShown, saveBtcLastShown } from '../wallet/storage';

const api = createEsplora();
export { btcText } from '../wallet/bitcoin/format';

function parseBtc(input: string): bigint | null {
  const m = input.trim().match(/^(\d+)(?:\.(\d{1,8}))?$/);
  if (!m) return null;
  return BigInt(m[1]) * SATS_PER_BTC + BigInt((m[2] ?? '').padEnd(8, '0') || '0');
}

function styles({ colors, type, spacing, field }: Theme) {
  return {
    big: { fontSize: 30, fontWeight: '800' as const, color: colors.text },
    head: { color: colors.text, fontWeight: '700' as const, marginTop: spacing.md, marginBottom: spacing.xs },
    note: { ...type.subtitle, marginBottom: spacing.sm },
    addr: { color: colors.text, fontSize: 12, marginVertical: spacing.xs },
    input: { ...field, marginBottom: spacing.sm },
    box: { alignItems: 'center' as const, marginVertical: spacing.sm },
    row: { color: colors.muted, fontSize: 12, marginBottom: 4 },
  };
}

export function BitcoinScreen() {
  const st = useThemedStyles(styles);
  const { colors } = useTheme();
  const { session, reauthenticate } = useWallet();
  const accountRef = useRef<ReturnType<typeof btcAccount> | null>(null);
  const [scan, setScan] = useState<BtcScan | null>(null);
  const [txs, setTxs] = useState<BtcTx[]>([]);
  const [fees, setFees] = useState<FeeRates | null>(null);
  const [receive, setReceive] = useState<BtcKey | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [fee, setFee] = useState<FeeChoice>('normal');
  const [pin, setPin] = useState('');
  const [plan, setPlan] = useState<{ plan: Plan; to: string; sweep: boolean; leftover?: { addresses: string[]; sats: bigint } } | null>(null);
  /** After a send: coins still on the address(es) it spent from, whose public key is now visible. */
  const [afterSend, setAfterSend] = useState<{ addresses: string[]; sats: bigint } | null>(null);

  const load = useCallback(async () => {
    if (!session) return;
    setBusy(true);
    setError(null);
    try {
      if (!session.mnemonic) {
        setError('Bitcoin needs a classic self-custody wallet with a recovery phrase.');
        setBusy(false);
        return;
      }
      if (!accountRef.current) accountRef.current = btcAccount(await mnemonicToSeed(session.mnemonic));
      const acct = accountRef.current;
      const s = await scanAccount(acct, api);
      setScan(s);
      const shown = await loadBtcLastShown();
      const idx = pickReceiveIndex(s.nextReceiveIndex, shown);
      setReceive(btcKeyAt(acct, idx, false));
      await saveBtcLastShown(idx);
      setFees(await api.feeRates().catch(() => null));
      setTxs(await history(s, api).catch(() => []));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not reach the Bitcoin network.');
    }
    setBusy(false);
  }, [session]);

  useEffect(() => {
    void load();
  }, [load]);

  const mine = useMemo(() => new Set(scan ? [...scan.receive, ...scan.change].map((a) => a.address) : []), [scan]);
  const exposure = scan ? summarizeBtc(scan) : null;
  const rate = fees ? fees[fee] : null;

  const review = async (sweep: boolean, only?: string[]) => {
    setError(null);
    setInfo(null);
    if (!scan || !accountRef.current || !rate) return setError('Fee rates are not loaded yet. Try again.');
    try {
      const utxos = await collectUtxos(scan, api);
      if (sweep) {
        const risky = new Set([...(exposure?.addressesToMove ?? []), ...(only ?? [])]);
        const dest = btcKeyAt(accountRef.current, pickReceiveIndex(scan.nextReceiveIndex, await loadBtcLastShown()), false);
        setPlan({ plan: planSweep(utxos.filter((u) => risky.has(u.key.address)), dest.address, rate), to: dest.address, sweep: true });
      } else {
        const sats = parseBtc(amount);
        if (sats === null) return setError('Enter an amount like 0.0005.');
        if (!isBtcAddress(to.trim())) return setError('That is not a valid Bitcoin address.');
        const p = planSend(utxos, to.trim(), sats, rate);
        setPlan({ plan: p, to: to.trim(), sweep: false, leftover: leftoverOnSpentAddresses(utxos, p) });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not build that payment.');
    }
  };

  const send = async () => {
    if (!plan || !scan || !accountRef.current) return;
    setBusy(true);
    setError(null);
    const ok = await reauthenticate({ pin, reason: 'Send Bitcoin' });
    setPin('');
    if (!ok) {
      setBusy(false);
      return setError('Incorrect PIN.');
    }
    try {
      const change = btcKeyAt(accountRef.current, scan.nextChangeIndex, true);
      const { hex, txid } = buildSignedTx(accountRef.current, plan.plan, plan.to, change);
      await api.broadcast(hex);
      setInfo(`Sent. Transaction ${txid.slice(0, 12)}…`);
      setAfterSend(!plan.sweep && plan.leftover && plan.leftover.sats > 0n ? plan.leftover : null);
      if (plan.sweep) setAfterSend(null);
      setPlan(null);
      setAmount('');
      setTo('');
      void load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send.');
    }
    setBusy(false);
  };

  return (
    <Screen
      title="Bitcoin"
      subtitle="Native SegWit (bc1q…) from your same recovery phrase. A new address for every receive."
      footer={<Button label="Refresh" variant="secondary" loading={busy} onPress={load} />}
    >
      <ErrorBanner message={error} />
      {info ? <Text style={st.note}>{info}</Text> : null}
      <Text style={st.big}>{scan ? btcText(scan.balance) : '…'}</Text>

      <Text style={st.head}>Receive (new address each time)</Text>
      {receive ? (
        <>
          <View style={st.box}>
            <QRCode value={`bitcoin:${receive.address}`} size={180} backgroundColor={colors.qrBg} color={colors.qrFg} />
          </View>
          <Text style={st.addr} selectable>{receive.address}</Text>
          <Button label="Copy address" variant="secondary" onPress={() => Clipboard.setStringAsync(receive.address)} />
          <Button label="Show a new address" variant="ghost" onPress={load} />
        </>
      ) : null}

      {afterSend ? (
        <>
          <Text style={st.head}>Move the rest to a fresh address?</Text>
          <Text style={st.note}>
            This payment revealed the public key of the address it came from. {btcText(afterSend.sats)} is still on that address. A future quantum
            computer could target visible keys, so moving it to a brand-new address keeps its key hidden.
          </Text>
          <Button label="Move the rest to a fresh address" onPress={() => review(true, afterSend.addresses)} disabled={!rate} />
          <Button label="Not now" variant="ghost" onPress={() => setAfterSend(null)} />
        </>
      ) : null}

      {!afterSend && exposure && exposure.fundsOnExposed > 0n ? (
        <>
          <Text style={st.head}>Quantum readiness</Text>
          <Text style={st.note}>{btcText(exposure.fundsOnExposed)} sits on addresses that were reused or have a visible public key. Move it to a fresh address.</Text>
          <Button label="Move to a fresh address" onPress={() => review(true)} disabled={!rate} />
        </>
      ) : null}

      <Text style={st.head}>Send</Text>
      <TextInput style={st.input} autoCapitalize="none" autoCorrect={false} value={to} onChangeText={setTo} placeholder="bc1q… address" placeholderTextColor={colors.muted} />
      <TextInput style={st.input} keyboardType="decimal-pad" value={amount} onChangeText={setAmount} placeholder="Amount in BTC" placeholderTextColor={colors.muted} />
      <View>
        {(['fast', 'normal', 'slow'] as FeeChoice[]).map((f) => (
          <Button key={f} label={`${f[0].toUpperCase()}${f.slice(1)}${fees ? ` · ${fees[f]} sat/vB` : ''}${fee === f ? '  ✓' : ''}`} variant={fee === f ? 'primary' : 'secondary'} onPress={() => setFee(f)} />
        ))}
      </View>
      <Button label="Review" onPress={() => review(false)} disabled={!rate} />
      {plan ? (
        <View>
          <Text style={st.head}>{plan.sweep ? 'Move to your fresh address' : 'Review'}</Text>
          <Text style={st.row}>To: {plan.to}</Text>
          <Text style={st.row}>Amount: {btcText(plan.plan.amount)}</Text>
          <Text style={st.row}>Network fee: {btcText(plan.plan.fee)} ({plan.plan.rate} sat/vB)</Text>
          <TextInput style={st.input} secureTextEntry keyboardType="number-pad" maxLength={6} value={pin} onChangeText={setPin} placeholder="PIN to send" placeholderTextColor={colors.muted} />
          <Button label="Send Bitcoin" onPress={send} loading={busy} />
        </View>
      ) : null}

      <Text style={st.head}>History</Text>
      {txs.length === 0 ? <Text style={st.note}>No transactions yet.</Text> : null}
      {txs.map((t) => {
        const net = netForWallet(t, mine);
        return (
          <Text key={t.txid} style={st.row}>
            {net >= 0n ? 'Received' : 'Sent'} {btcText(net >= 0n ? net : -net)} · {t.confirmed ? 'confirmed' : 'pending'} · {t.txid.slice(0, 10)}…
          </Text>
        );
      })}
    </Screen>
  );
}
