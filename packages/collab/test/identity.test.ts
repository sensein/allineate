import { describe, expect, it } from 'vitest';
import { KeyCache, PUB_RE, USER_ID_RE, b64url, createIdentity, pubToJwk, randomId, userIdOf, utf8 } from '../src/index.js';

describe('identity keys', () => {
  it('derives the userId exactly as Trystero 0.27 does (value computed with @trystero-p2p/core 0.27.0)', async () => {
    const pub = 'i_mjKWYF3LPMQb67PlDyXJcntFHwqr0H17QQ_YiSi3Y.CKDzkwwmg8ZFdIxjbvrDKaNTjAEpOAmMk257BO3F28s';
    expect(await userIdOf(pub)).toBe('0wK1AQv05Lg1pCDsaxUGV2');
  });

  it('makes a non-extractable P-256 key whose pub and userId have the compact forms', async () => {
    const id = await createIdentity();
    expect(id.privateKey.extractable).toBe(false);
    expect(id.pub).toMatch(PUB_RE);
    expect(id.userId).toMatch(USER_ID_RE);
    expect(id.userId).toBe(await userIdOf(id.pub));
  });

  it('signs 64-byte P1363 signatures that verify with the pub, and not with another key or other data', async () => {
    const a = await createIdentity();
    const b = await createIdentity();
    const data = utf8('hello');
    const sig = b64url(await a.sign(data));
    const keys = new KeyCache();
    expect(sig).toHaveLength(86);
    expect(await keys.verify(a.pub, sig, data)).toBe(true);
    expect(await keys.verify(b.pub, sig, data)).toBe(false);
    expect(await keys.verify(a.pub, sig, utf8('hellO'))).toBe(false);
    expect(await keys.verify(a.pub, 'A'.repeat(86), data)).toBe(false);
    expect(await keys.verify(a.pub, sig.slice(1), data)).toBe(false);
  });

  it('refuses malformed public keys: wrong form, non-canonical base64url, and points off the curve', async () => {
    const id = await createIdentity();
    const keys = new KeyCache();
    expect(pubToJwk('x.y')).toBeNull();
    expect(pubToJwk(id.pub.replace('.', ':'))).toBeNull();
    const [x, y] = id.pub.split('.') as [string, string];
    const offCurve = `${x}.${y.slice(0, 42)}${y.endsWith('A') ? 'Q' : 'A'}`;
    expect(await keys.key(offCurve)).toBeNull();
    expect(await keys.verify(offCurve, 'A'.repeat(86), utf8('x'))).toBe(false);
    expect(await keys.key(id.pub)).not.toBeNull();
  });

  it('bounds its caches', async () => {
    const keys = new KeyCache(4);
    const ids = await Promise.all(Array.from({ length: 6 }, () => createIdentity()));
    for (const id of ids) expect(await keys.userId(id.pub)).toBe(id.userId);
    expect(await keys.userId(ids[0]!.pub)).toBe(ids[0]!.userId); // evicted, recomputed
  });

  it('makes random base64url ids', () => {
    expect(randomId()).toMatch(/^[A-Za-z0-9_-]{8}$/);
    expect(randomId()).not.toBe(randomId());
  });
});
