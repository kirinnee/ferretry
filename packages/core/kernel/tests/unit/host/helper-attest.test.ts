import { describe, expect, test } from 'bun:test';
import { type FileIdentity, judgePeer, type PeerEvidence, type ProcessFacts } from '../../../host/lib/helper-attest.ts';

const HELPER: FileIdentity = { dev: 7n, ino: 4242n };
const parentFacts: ProcessFacts = { pid: 500, parent: 1, startedAt: 1000, executable: undefined, loader: false };
const peerFacts: ProcessFacts = { pid: 501, parent: 500, startedAt: 1005, executable: HELPER, loader: false };

/** The one peer that is the helper: this user's, a direct child of the live parent, running the bound program, clean. */
const good = (): PeerEvidence => ({
  me: { uid: 1000 },
  peer: { pid: 501, uid: 1000 },
  parent: { pid: 500, startedAt: 1000 },
  parentNow: parentFacts,
  peerFirst: peerFacts,
  peerAgain: peerFacts,
  helper: HELPER,
});
const with_ = (change: Partial<PeerEvidence>): PeerEvidence => ({ ...good(), ...change });

describe('condition 0: the right peer is accepted', () => {
  test('a direct child of the live parent, running the bound helper, with a clean environment', () => {
    expect(judgePeer(good())).toBeUndefined();
  });
});

describe('condition 1: the peer is this user', () => {
  test('another uid is refused', () => {
    expect(judgePeer(with_({ peer: { pid: 501, uid: 0 } }))).toBe('uid');
  });
});

describe('condition 2: the pid is the socket’s own, and the facts are about that pid', () => {
  test('facts that belong to another pid are refused', () => {
    expect(judgePeer(with_({ peerFirst: { ...peerFacts, pid: 999 } }))).toBe('reused');
  });
  test('facts that could not be read are refused, never assumed', () => {
    expect(judgePeer(with_({ peerFirst: undefined }))).toBe('unreadable');
    expect(judgePeer(with_({ peerAgain: undefined }))).toBe('unreadable');
    expect(judgePeer(with_({ parentNow: undefined }))).toBe('unreadable');
  });
  test('a parent that was never named is refused as early', () => {
    expect(judgePeer(with_({ parent: undefined }))).toBe('early');
  });
});
