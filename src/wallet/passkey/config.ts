/**
 * Passkey / ERC-4337 smart-wallet configuration.
 *
 * All network endpoints come from EXPO_PUBLIC_* (bundled, never a spending secret).
 * Unset or REPLACE_ME means the wallet still creates a counterfactual address and
 * signs locally; broadcasting waits until a bundler URL is configured.
 *
 * Expo only inlines literal `process.env.EXPO_PUBLIC_*` reads.
 */

export const PASSKEY_RP_ID = 'boredefi.com';
export const PASSKEY_RP_NAME = 'BoreDefi Wallet';
export const PASSKEY_ORIGIN = 'https://boredefi.com';

/** Canonical ERC-4337 EntryPoint v0.7. */
export const ENTRY_POINT_V07 = '0x0000000071727De22E5E9d8BAf0edAc6f37da032';

/**
 * CREATE2 factory used for counterfactual address derivation.
 * Not claimed to be deployed. Override with EXPO_PUBLIC_AA_FACTORY once BoreDefi's
 * factory is live. The address is a documented placeholder, not a user key.
 */
export const DEFAULT_AA_FACTORY = '0xb0def10000000000000000000000000000004337';

const BUILD_BUNDLER: string | undefined = process.env.EXPO_PUBLIC_AA_BUNDLER_URL;
const BUILD_PAYMASTER: string | undefined = process.env.EXPO_PUBLIC_AA_PAYMASTER_URL;
const BUILD_ENTRYPOINT: string | undefined = process.env.EXPO_PUBLIC_AA_ENTRYPOINT;
const BUILD_FACTORY: string | undefined = process.env.EXPO_PUBLIC_AA_FACTORY;
const BUILD_RP_ID: string | undefined = process.env.EXPO_PUBLIC_PASSKEY_RP_ID;

function usableUrl(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  if (!trimmed || /replace_me/i.test(trimmed)) {
    return null;
  }
  if (!/^https:\/\//i.test(trimmed) && !/^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(trimmed)) {
    return null;
  }
  return trimmed.replace(/\/$/, '');
}

function usableAddress(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim() ?? '';
  if (/^0x[0-9a-fA-F]{40}$/.test(trimmed)) {
    return trimmed;
  }
  return fallback;
}

export type AaRuntimeConfig = {
  rpId: string;
  bundlerUrl: string | null;
  paymasterUrl: string | null;
  entryPoint: string;
  factory: string;
  bundlerConfigured: boolean;
  paymasterConfigured: boolean;
};

export function readAaConfig(overrides?: Partial<{
  bundlerUrl: string | undefined;
  paymasterUrl: string | undefined;
  entryPoint: string | undefined;
  factory: string | undefined;
  rpId: string | undefined;
}>): AaRuntimeConfig {
  const bundlerUrl = usableUrl(overrides?.bundlerUrl ?? BUILD_BUNDLER);
  const paymasterUrl = usableUrl(overrides?.paymasterUrl ?? BUILD_PAYMASTER);
  const rp = (overrides?.rpId ?? BUILD_RP_ID)?.trim() || PASSKEY_RP_ID;
  return {
    rpId: rp,
    bundlerUrl,
    paymasterUrl,
    entryPoint: usableAddress(overrides?.entryPoint ?? BUILD_ENTRYPOINT, ENTRY_POINT_V07),
    factory: usableAddress(overrides?.factory ?? BUILD_FACTORY, DEFAULT_AA_FACTORY),
    bundlerConfigured: Boolean(bundlerUrl),
    paymasterConfigured: Boolean(paymasterUrl),
  };
}

export const AA_UNCONFIGURED_MESSAGE =
  'This Passkey Smart Wallet can receive and show a counterfactual address now. Broadcasting a UserOperation needs EXPO_PUBLIC_AA_BUNDLER_URL (and optionally a paymaster). Nothing was sent.';
