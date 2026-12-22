import { PASSKEY_ORIGIN, PASSKEY_RP_ID, PASSKEY_RP_NAME } from './config';
import { parsePublicKey, sha256Bytes, type P256PublicKey } from './p256';

export type WebAuthnCreateResult = {
  credentialId: string;
  publicKey: P256PublicKey;
  attestationObject: string | null;
};

export type WebAuthnGetResult = {
  credentialId: string;
  signature: string;
  authenticatorData: string;
  clientDataJSON: string;
};

type PublicKeyCredentialLike = {
  rawId: ArrayBuffer;
  response: {
    attestationObject?: ArrayBuffer;
    getPublicKey?: () => ArrayBuffer | null;
    authenticatorData?: ArrayBuffer;
    clientDataJSON?: ArrayBuffer;
    signature?: ArrayBuffer;
  };
};

function bytesToHex(bytes: Uint8Array): string {
  return `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith('0x') ? hex.slice(2) : hex;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function asBufferSource(bytes: Uint8Array): BufferSource {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function bufferToHex(buffer: ArrayBuffer): string {
  return bytesToHex(new Uint8Array(buffer));
}

export function webAuthnAvailable(nav: { credentials?: { create?: unknown; get?: unknown } } | null | undefined = globalThis.navigator): boolean {
  return Boolean(nav?.credentials && typeof nav.credentials.create === 'function' && typeof nav.credentials.get === 'function' && typeof globalThis.PublicKeyCredential === 'function');
}

export async function createWebAuthnPasskey(input: {
  rpId?: string;
  userName: string;
  challenge: Uint8Array;
  navigatorLike?: Navigator;
}): Promise<WebAuthnCreateResult> {
  const nav = input.navigatorLike ?? globalThis.navigator;
  if (!webAuthnAvailable(nav)) {
    throw new Error('WebAuthn is not available in this environment.');
  }
  const rpId = input.rpId ?? PASSKEY_RP_ID;
  const credential = (await nav.credentials.create({
    publicKey: {
      rp: { id: rpId, name: PASSKEY_RP_NAME },
      user: {
        id: asBufferSource(sha256Bytes(new TextEncoder().encode(input.userName))),
        name: input.userName,
        displayName: input.userName,
      },
      challenge: asBufferSource(input.challenge),
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        residentKey: 'required',
        userVerification: 'required',
      },
      timeout: 60_000,
      attestation: 'none',
    },
  })) as PublicKeyCredentialLike | null;
  if (!credential) {
    throw new Error('Passkey creation was cancelled.');
  }
  const rawPub = credential.response.getPublicKey?.() ?? null;
  if (!rawPub) {
    throw new Error('This authenticator did not return a P-256 public key.');
  }
  const publicKey = parsePublicKey(bytesToHex(new Uint8Array(rawPub)));
  return {
    credentialId: bufferToHex(credential.rawId),
    publicKey,
    attestationObject: credential.response.attestationObject ? bufferToHex(credential.response.attestationObject) : null,
  };
}

export async function getWebAuthnAssertion(input: {
  rpId?: string;
  credentialId: string;
  challenge: Uint8Array;
  navigatorLike?: Navigator;
}): Promise<WebAuthnGetResult> {
  const nav = input.navigatorLike ?? globalThis.navigator;
  if (!webAuthnAvailable(nav)) {
    throw new Error('WebAuthn is not available in this environment.');
  }
  const credential = (await nav.credentials.get({
    publicKey: {
      rpId: input.rpId ?? PASSKEY_RP_ID,
      challenge: asBufferSource(input.challenge),
      allowCredentials: [{ type: 'public-key', id: asBufferSource(hexToBytes(input.credentialId)) }],
      userVerification: 'required',
      timeout: 60_000,
    },
  })) as PublicKeyCredentialLike | null;
  if (!credential?.response.signature || !credential.response.authenticatorData || !credential.response.clientDataJSON) {
    throw new Error('Passkey authentication was cancelled.');
  }
  return {
    credentialId: bufferToHex(credential.rawId),
    signature: bufferToHex(credential.response.signature),
    authenticatorData: bufferToHex(credential.response.authenticatorData),
    clientDataJSON: new TextDecoder().decode(credential.response.clientDataJSON),
  };
}

export function webAuthnChallengeFromHash(hashHex: string): Uint8Array {
  return hexToBytes(hashHex);
}

export { PASSKEY_ORIGIN };
