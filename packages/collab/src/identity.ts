// Identity keys (design section 5): one ECDSA P-256 key pair per person and device, made with WebCrypto, private key
// non-extractable. The same key will authenticate the WebRTC connection (an app-supplied Trystero identity, phase P2) and
// sign annotation ops, so the public key and the user id are written exactly as Trystero 0.27 writes them:
//   pub    = "<x>.<y>": the two 32-byte affine coordinates, base64url without padding (87 characters, "compact pub")
//   userId = base62(SHA-256("trystero:uid:v1:" + pub)) reduced to 22 digits (big-endian, alphabet 0-9 A-Z a-z)
// so that the userId Trystero verifies in its handshake is the userId that owns a log. A test pins this against a value
// computed with @trystero-p2p/core 0.27.0.

import { b64url, fromB64url, utf8 } from './encoding.js';

const ECDSA_KEY = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const ECDSA_SIGN = { name: 'ECDSA', hash: 'SHA-256' } as const;
const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

export const PUB_RE = /^[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/;
export const USER_ID_RE = /^[0-9A-Za-z]{22}$/;
/** ECDSA P-256 signatures in IEEE P1363 form (r || s, 64 bytes), base64url. */
export const SIG_RE = /^[A-Za-z0-9_-]{86}$/;

/** Someone who can sign: `pub` and `userId` as above; `sign` returns a 64-byte P1363 ECDSA P-256 / SHA-256 signature. */
export interface Identity {
  readonly pub: string;
  readonly userId: string;
  sign(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>>;
}

/** An identity whose key pair lives in this page (non-extractable private key). */
export interface LocalIdentity extends Identity {
  readonly privateKey: CryptoKey;
  readonly publicKey: CryptoKey;
}

export async function sha256(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data));
}

function base62(bytes: Uint8Array, length: number): string {
  let v = 0n;
  for (const b of bytes) v = (v << 8n) | BigInt(b);
  v %= 62n ** BigInt(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out = B62[Number(v % 62n)] + out;
    v /= 62n;
  }
  return out;
}

/** The user id that owns a public key (Trystero 0.27's derivation, see the header). */
export async function userIdOf(pub: string): Promise<string> {
  return base62(await sha256(utf8('trystero:uid:v1:' + pub)), 22);
}

/** "<x>.<y>" -> a public JWK, or null when the text is not two canonical 32-byte coordinates. */
export function pubToJwk(pub: string): JsonWebKey | null {
  if (!PUB_RE.test(pub)) return null;
  const [x = '', y = ''] = pub.split('.');
  const xb = fromB64url(x);
  const yb = fromB64url(y);
  if (!xb || !yb || xb.length !== 32 || yb.length !== 32) return null;
  return { kty: 'EC', crv: 'P-256', x, y, ext: true };
}

/** Wrap an existing key pair (e.g. one loaded from IndexedDB) as an identity. */
export async function identityFromKeyPair(pair: CryptoKeyPair): Promise<LocalIdentity> {
  const jwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  if (jwk.crv !== 'P-256' || typeof jwk.x !== 'string' || typeof jwk.y !== 'string') throw new Error('not a P-256 public key');
  const pub = `${jwk.x}.${jwk.y}`;
  const userId = await userIdOf(pub);
  const { privateKey, publicKey } = pair;
  return {
    pub,
    userId,
    privateKey,
    publicKey,
    sign: async (data) => new Uint8Array(await crypto.subtle.sign(ECDSA_SIGN, privateKey, data)),
  };
}

/** A new identity with a non-extractable private key (the public key is always exportable). */
export async function createIdentity(): Promise<LocalIdentity> {
  return identityFromKeyPair(await crypto.subtle.generateKey(ECDSA_KEY, false, ['sign', 'verify']));
}

/**
 * Imported verification keys and user ids, by `pub`, so a log of thousands of ops costs one key import. Bounded (oldest
 * entries go first): a peer that sends many different keys only churns the cache. One cache per store, no module state.
 */
export class KeyCache {
  private readonly keys = new Map<string, Promise<CryptoKey | null>>();
  private readonly ids = new Map<string, Promise<string>>();

  constructor(private readonly max = 1024) {}

  private remember<T>(map: Map<string, Promise<T>>, k: string, make: () => Promise<T>): Promise<T> {
    let p = map.get(k);
    if (!p) {
      p = make();
      map.set(k, p);
      if (map.size > this.max) map.delete(map.keys().next().value as string);
    }
    return p;
  }

  userId(pub: string): Promise<string> {
    return this.remember(this.ids, pub, () => userIdOf(pub));
  }

  /** The verification key for `pub`, or null when it is not a valid P-256 point. */
  key(pub: string): Promise<CryptoKey | null> {
    return this.remember(this.keys, pub, async () => {
      const jwk = pubToJwk(pub);
      if (!jwk) return null;
      try {
        return await crypto.subtle.importKey('jwk', jwk, ECDSA_KEY, false, ['verify']);
      } catch {
        return null;
      }
    });
  }

  /** Whether `sig` (base64url P1363) is a valid signature of `data` by `pub`. False for any malformed input. */
  async verify(pub: string, sig: string, data: Uint8Array<ArrayBuffer>): Promise<boolean> {
    const raw = SIG_RE.test(sig) ? fromB64url(sig) : null;
    if (!raw || raw.length !== 64) return false;
    const key = await this.key(pub);
    if (!key) return false;
    try {
      return await crypto.subtle.verify(ECDSA_SIGN, key, raw, data);
    } catch {
      return false;
    }
  }
}

/** Random base64url id of `bytes` random bytes (6 bytes -> 8 characters). */
export const randomId = (bytes = 6): string => b64url(crypto.getRandomValues(new Uint8Array(bytes)));
