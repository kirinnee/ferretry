import { describe, expect, test } from 'bun:test';
import {
  type FileIdentity,
  judgePeer,
  judgeRequest,
  parseRequest,
  type PeerEvidence,
  type ProcessFacts,
  type RequestState,
} from '../../../host/lib/helper-attest.ts';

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

describe('condition 3: a direct child of the very process we spawned, and that process has not been replaced', () => {
  test('a sibling that is not a child of the named parent is refused', () => {
    expect(judgePeer(with_({ peerFirst: { ...peerFacts, parent: 1 }, peerAgain: { ...peerFacts, parent: 1 } }))).toBe(
      'parent',
    );
  });
  test('a grandchild is not a direct child', () => {
    const grand = { ...peerFacts, parent: 501 };
    expect(judgePeer(with_({ peerFirst: grand, peerAgain: grand }))).toBe('parent');
  });
  test('PID REUSE: the named parent pid now belongs to a process that started later', () => {
    expect(judgePeer(with_({ parentNow: { ...parentFacts, startedAt: 2000 } }))).toBe('reused');
  });
  test('PID REUSE: the peer pid was recycled between the two reads', () => {
    expect(judgePeer(with_({ peerAgain: { ...peerFacts, startedAt: 1006 } }))).toBe('reused');
  });
  test('a peer that started before its own parent cannot be its child', () => {
    const old = { ...peerFacts, startedAt: 999 };
    expect(judgePeer(with_({ peerFirst: old, peerAgain: old }))).toBe('reused');
  });
});

describe('condition 4: the peer runs the bound helper program', () => {
  test('SWAPPED HELPER: a peer running another file is refused', () => {
    const swapped = { ...peerFacts, executable: { dev: 7n, ino: 9999n } };
    expect(judgePeer(with_({ peerFirst: swapped, peerAgain: swapped }))).toBe('executable');
  });
  test('the same inode on another device is another file', () => {
    const other = { ...peerFacts, executable: { dev: 8n, ino: 4242n } };
    expect(judgePeer(with_({ peerFirst: other, peerAgain: other }))).toBe('executable');
  });
  test('an executable that changed between the two reads is refused', () => {
    expect(judgePeer(with_({ peerAgain: { ...peerFacts, executable: { dev: 7n, ino: 1n } } }))).toBe('executable');
  });
  test('an unreadable executable, or a helper whose identity is unknown, refuses', () => {
    expect(judgePeer(with_({ peerFirst: { ...peerFacts, executable: undefined } }))).toBe('unreadable');
    expect(judgePeer(with_({ helper: undefined }))).toBe('unreadable');
  });
});

describe('condition 5: no loader injection in the peer’s environment', () => {
  test('a peer whose environment carries a loader variable is refused', () => {
    expect(judgePeer(with_({ peerFirst: { ...peerFacts, loader: true } }))).toBe('loader');
    expect(judgePeer(with_({ peerAgain: { ...peerFacts, loader: true } }))).toBe('loader');
  });
});

const APPROVED = 'https://index.docker.io/v1/';
const open_: RequestState = { server: APPROVED, delivered: 0, max: 1, closed: false };

describe('condition 6: exactly `get`, for the approved server', () => {
  test('a get for the approved server is served', () => {
    expect(judgeRequest(parseRequest(`get ${APPROVED}`), open_)).toEqual({ kind: 'serve', server: APPROVED });
  });
  test('a get for any other server is refused, whatever its spelling', () => {
    for (const other of [
      'https://index.docker.io/v1',
      'https://INDEX.docker.io/v1/',
      'https://evil.example/v1/',
      'index.docker.io',
    ])
      expect(judgeRequest(parseRequest(`get ${other}`), open_)).toEqual({ kind: 'refuse', reason: 'server' });
  });
  test('list, store and erase are answered with nothing, never bytes', () => {
    for (const verb of ['list', 'store', 'erase'])
      expect(judgeRequest(parseRequest(verb), open_)).toEqual({ kind: 'empty' });
  });
  test('anything that is not one well-formed request is refused', () => {
    for (const line of [
      '',
      'get',
      'get ',
      'GET https://index.docker.io/v1/',
      'delete x',
      'list extra',
      'get a b',
      'get https://index.docker.io/v1/ ',
    ])
      expect(judgeRequest(parseRequest(line), open_)).toEqual({ kind: 'refuse', reason: 'request' });
    expect(judgeRequest(undefined, open_)).toEqual({ kind: 'refuse', reason: 'request' });
  });
});

describe('condition 7: the approval still holds at delivery — the channel is open and under its cap', () => {
  test('the delivery after the cap is refused', () => {
    expect(judgeRequest(parseRequest(`get ${APPROVED}`), { ...open_, delivered: 1, max: 1 })).toEqual({
      kind: 'refuse',
      reason: 'deliveries',
    });
    expect(judgeRequest(parseRequest(`get ${APPROVED}`), { ...open_, delivered: 3, max: 4 }).kind).toBe('serve');
  });
  test('a closed channel refuses everything, before it even reads the request', () => {
    const closed = { ...open_, closed: true };
    expect(judgeRequest(parseRequest(`get ${APPROVED}`), closed)).toEqual({ kind: 'refuse', reason: 'closed' });
    expect(judgeRequest(parseRequest('list'), closed)).toEqual({ kind: 'refuse', reason: 'closed' });
    expect(judgeRequest(undefined, closed)).toEqual({ kind: 'refuse', reason: 'closed' });
  });
});
