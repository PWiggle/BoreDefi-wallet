import assert from 'node:assert/strict';
import test from 'node:test';

import {
  checkPassphrase,
  createSplitBackup,
  createSplitBackupV2,
  generatePassphrase,
  parseAnyBackupFile,
  parseAnyShareFile,
  parseBackupFileV2,
  parseShareFileV2,
  restoreAnyBackup,
  restoreFromSharesV2,
  verifyBackupV2,
} from './split-backup';
import { encryptVaultPq } from './vault-crypto';

// Throwaway BIP39 test vector, not a real wallet. Never printed.
const PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const ADDRESS = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94';
const PIN = '135790';
const FAST = { N: 2 ** 14, r: 8, p: 1 };
const holders = [
  { label: 'Phone', passphrase: 'correct horse battery' },
  { label: 'Spouse', passphrase: 'purple elephant dance' },
  { label: 'Safe', passphrase: 'granite lantern whisper' },
];

async function v2() {
  return createSplitBackupV2({ mnemonic: PHRASE, address: ADDRESS }, holders, 2, FAST, 1_700_000_000_000);
}

test('v2 backup: any 2 of 3 shares restore the wallet', async () => {
  const s = await v2();
  for (const pair of [[0, 1], [0, 2], [1, 2]]) {
    const r = await restoreFromSharesV2(s.backup, pair.map((i) => ({ file: s.shares[i], passphrase: holders[i].passphrase })));
    assert.ok(r.ok && r.mnemonic === PHRASE && r.address === ADDRESS);
  }
});

test('v2 backup: the file plus ONE share (even with the right PIN and passphrase) cannot open it', async () => {
  const s = await v2();
  for (const i of [0, 1, 2]) {
    const r = await restoreFromSharesV2(s.backup, [{ file: s.shares[i], passphrase: holders[i].passphrase }]);
    assert.equal(r.ok, false);
  }
  assert.equal((await restoreFromSharesV2(s.backup, [])).ok, false);
});

test('v2 backup file holds no PIN-wrapped vault, no vault key, no KDF salt for the PIN, no phrase', async () => {
  const s = await v2();
  const text = JSON.stringify(s.backup);
  for (const banned of ['wrappedDek', 'vault', 'salt', 'iterations', 'pinSalt', 'abandon']) {
    assert.ok(!text.includes(banned), `backup file must not contain ${banned}`);
  }
  for (const sh of s.shares) assert.doesNotMatch(JSON.stringify(sh), /abandon|wrappedDek/);
});

test('v2: wrong passphrase, swapped share, duplicated share, edited file are all refused', async () => {
  const s = await v2();
  const other = await v2();
  assert.equal((await restoreFromSharesV2(s.backup, [{ file: s.shares[0], passphrase: 'not the passphrase' }, { file: s.shares[1], passphrase: holders[1].passphrase }])).ok, false);
  assert.equal((await restoreFromSharesV2(s.backup, [{ file: s.shares[0], passphrase: holders[0].passphrase }, { file: other.shares[1], passphrase: holders[1].passphrase }])).ok, false);
  assert.equal((await restoreFromSharesV2(s.backup, [{ file: s.shares[0], passphrase: holders[0].passphrase }, { file: s.shares[0], passphrase: holders[0].passphrase }])).ok, false);
  const edited = { ...s.backup, address: '0x0000000000000000000000000000000000000001' };
  assert.equal(verifyBackupV2(edited), false);
  assert.equal((await restoreFromSharesV2(edited, [0, 1].map((i) => ({ file: s.shares[i], passphrase: holders[i].passphrase })))).ok, false);
  // A whole new backup file with its own valid signature but the real shares: share AAD pins the signer.
  const swapped = { ...other.backup, setId: s.backup.setId };
  assert.equal((await restoreFromSharesV2(swapped, [0, 1].map((i) => ({ file: s.shares[i], passphrase: holders[i].passphrase })))).ok, false);
  // Lowering the share KDF cost breaks the share's authentication.
  const cheap = { ...s.shares[0], N: 2 ** 14 + 0, r: 1 };
  assert.equal((await restoreFromSharesV2(s.backup, [{ file: cheap, passphrase: holders[0].passphrase }, { file: s.shares[1], passphrase: holders[1].passphrase }])).ok, false);
  assert.equal(parseShareFileV2(JSON.stringify({ ...s.shares[0], N: 1024 })), null, 'too-cheap KDF rejected on parse');
});

test('v2 files round-trip through text and are detected by the either-format parsers', async () => {
  const s = await v2();
  const b = parseBackupFileV2(JSON.stringify(s.backup));
  assert.ok(b && verifyBackupV2(b));
  assert.equal(parseAnyBackupFile(JSON.stringify(s.backup))?.version, 2);
  assert.equal(parseAnyShareFile(JSON.stringify(s.shares[2]))?.version, 2);
  const r = await restoreAnyBackup(parseAnyBackupFile(JSON.stringify(s.backup))!, [1, 2].map((i) => ({ share: parseAnyShareFile(JSON.stringify(s.shares[i]))!, passphrase: holders[i].passphrase })));
  assert.ok(r.ok && r.mnemonic === PHRASE && !r.legacy);
});

test('OLD v1 backups still restore (flagged legacy so the app asks for a new one)', async () => {
  const { vault, dek } = await encryptVaultPq(PHRASE, ADDRESS, PIN, 2000);
  const old = await createSplitBackup(vault, dek, holders, 2, 2000);
  const backup = parseAnyBackupFile(JSON.stringify(old.backup));
  assert.equal(backup?.version, 1);
  const r = await restoreAnyBackup(backup!, [0, 2].map((i) => ({ share: parseAnyShareFile(JSON.stringify(old.shares[i]))!, passphrase: holders[i].passphrase })));
  assert.ok(r.ok && r.mnemonic === PHRASE && r.legacy === true);
});

test('mixing an old share with a new backup is refused', async () => {
  const s = await v2();
  const { vault, dek } = await encryptVaultPq(PHRASE, ADDRESS, PIN, 2000);
  const old = await createSplitBackup(vault, dek, holders, 2, 2000);
  const r = await restoreAnyBackup({ version: 2, file: s.backup }, [
    { share: { version: 2, file: s.shares[0] }, passphrase: holders[0].passphrase },
    { share: { version: 1, file: old.shares[1] }, passphrase: holders[1].passphrase },
  ]);
  assert.equal(r.ok, false);
});

test('passphrase rules: 12+ chars, not all digits, not repetitive; generated ones are strong and unique', () => {
  assert.ok(checkPassphrase('short'));
  assert.ok(checkPassphrase('123456789012'));
  assert.ok(checkPassphrase('aaaaaaaaaaaaaa'));
  assert.equal(checkPassphrase('granite lantern whisper'), null);
  const seen = new Set<string>();
  for (let i = 0; i < 200; i += 1) {
    const p = generatePassphrase();
    assert.match(p, /^[A-HJKMNP-Z2-9]{4}(-[A-HJKMNP-Z2-9]{4}){4}$/);
    assert.equal(checkPassphrase(p), null);
    seen.add(p);
  }
  assert.equal(seen.size, 200);
});

test('v2 refuses weak or repeated passphrases and bad thresholds', async () => {
  await assert.rejects(createSplitBackupV2({ mnemonic: PHRASE, address: ADDRESS }, [{ label: 'a', passphrase: 'short' }, holders[1], holders[2]], 2, FAST));
  await assert.rejects(createSplitBackupV2({ mnemonic: PHRASE, address: ADDRESS }, [holders[0], holders[0], holders[2]], 2, FAST));
  await assert.rejects(createSplitBackupV2({ mnemonic: PHRASE, address: ADDRESS }, holders, 4, FAST));
  await assert.rejects(createSplitBackupV2({ mnemonic: PHRASE, address: ADDRESS }, holders, 1, FAST));
});
