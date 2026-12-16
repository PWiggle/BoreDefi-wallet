import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { buyCryptoVisible, onrampEndpointUrl } from './config';
import { isStripeHostedOnrampUrl } from './url';

type Eas = { build: Record<string, { env?: Record<string, string> }> };
const eas = JSON.parse(readFileSync(new URL('../../../eas.json', import.meta.url), 'utf8')) as Eas;

// The iPhone TestFlight profile must match the Android production flags (hosted Stripe Buy, same host, 0% fee, no Transak,
// no proof mode, no embedded-native Stripe, no secret keys).
test('testflight-pq has the same Buy flags as Android production', () => {
  const ios = eas.build['testflight-pq']?.env ?? {};
  const android = eas.build.production.env ?? {};
  for (const key of ['EXPO_PUBLIC_BUY_CRYPTO', 'EXPO_PUBLIC_ONRAMP_URL', 'EXPO_PUBLIC_NATIVE_SWAP', 'EXPO_PUBLIC_SOLANA', 'EXPO_PUBLIC_BITCOIN']) {
    assert.equal(ios[key], android[key], key);
  }
  assert.equal(ios.EXPO_PUBLIC_ONRAMP_URL, 'https://pay.boredefi.com/api/onramp-session');
  assert.equal(ios.EXPO_PUBLIC_TRANSAK_WIDGET_ENDPOINT, undefined);
  assert.equal(ios.EXPO_PUBLIC_PROOF_MODE, undefined);
  assert.equal(ios.EXPO_PUBLIC_ONRAMP_TOKEN, undefined);
  assert.equal(ios.EXPO_PUBLIC_VERCEL_BYPASS, undefined);
  for (const [key, value] of Object.entries(ios)) {
    assert.ok(!/SECRET|sk_live|sk_test/i.test(key + value), key);
  }
});

test('Buy shows on Home with the Android flags and opens only Stripe-hosted crypto.link.com', () => {
  const ios = eas.build['testflight-pq']?.env ?? {};
  assert.equal(buyCryptoVisible(ios.EXPO_PUBLIC_BUY_CRYPTO, false, ios.EXPO_PUBLIC_ONRAMP_URL, false), true);
  assert.equal(onrampEndpointUrl(ios.EXPO_PUBLIC_ONRAMP_URL), 'https://pay.boredefi.com/api/onramp-session');
  assert.equal(isStripeHostedOnrampUrl('https://crypto.link.com/?session=abc'), true);
  assert.equal(isStripeHostedOnrampUrl('https://crypto.link.com.evil.com/'), false);
});
