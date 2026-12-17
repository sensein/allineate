import { describe, expect, it } from 'vitest';
import { CLAIM, isClaimReply, pickOwner, type Candidate } from '../src/index.js';

const c = (clientId: string, rank: Candidate['rank'], o: Partial<Candidate> = {}, order = 0): Candidate => ({
  clientId,
  rank,
  visible: false,
  focused: false,
  order,
  ...o,
});

describe('which page answers a volume request', () => {
  it('never a page that cannot serve it', () => {
    expect(pickOwner([c('a', CLAIM.none, { visible: true, focused: true })], 'a')).toBeNull();
    expect(pickOwner([])).toBeNull();
  });
  it('the page holding the result beats one that would regenerate it, whatever tab was focused last', () => {
    const owner = pickOwner([c('A', CLAIM.inLayers, { visible: true, focused: true }, 0), c('B', CLAIM.holds, {}, 1)], 'A');
    expect(owner!.clientId).toBe('B');
  });
  it('among equal claims: the requesting window, then visible, then focused, then list order', () => {
    const two = [c('A', CLAIM.canCompute, { visible: true, focused: true }, 0), c('B', CLAIM.canCompute, {}, 1)];
    expect(pickOwner(two, 'B')!.clientId).toBe('B');
    expect(pickOwner(two)!.clientId).toBe('A');
    expect(pickOwner([c('A', 2, { focused: true }, 0), c('B', 2, { visible: true }, 1)])!.clientId).toBe('B');
    expect(pickOwner([c('A', 2, {}, 0), c('B', 2, { focused: true }, 1)])!.clientId).toBe('B');
    expect(pickOwner([c('A', 2, {}, 1), c('B', 2, {}, 0)])!.clientId).toBe('B');
  });
  it('a page blocked from computing the volume (waiting for approval) only when no other page can serve it', () => {
    const blocked = c('A', CLAIM.inLayers, { visible: true, focused: true, blocked: true }, 0);
    expect(pickOwner([blocked, c('B', CLAIM.inLayers, {}, 1)], 'A')!.clientId).toBe('B');
    expect(pickOwner([blocked, c('B', CLAIM.canCompute, {}, 1)])!.clientId).toBe('B');
    expect(pickOwner([blocked, c('B', CLAIM.inLayers, { blocked: true }, 1)])!.clientId).toBe('A'); // all blocked: as before
    expect(pickOwner([blocked, c('B', CLAIM.none, {}, 1)])!.clientId).toBe('A');
  });
  it('validates claim replies', () => {
    expect(isClaimReply({ kind: 'hw-claim-reply', v: 1, rank: 2, visible: true, focused: false })).toBe(true);
    expect(isClaimReply({ kind: 'hw-claim-reply', v: 1, rank: 2, visible: true, focused: false, blocked: true })).toBe(true);
    expect(isClaimReply({ kind: 'hw-claim-reply', rank: 7 })).toBe(false);
    expect(isClaimReply({ status: 200 })).toBe(false);
    expect(isClaimReply(null)).toBe(false);
  });
});
