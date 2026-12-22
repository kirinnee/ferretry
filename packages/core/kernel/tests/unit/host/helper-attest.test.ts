import { describe, expect, test } from 'bun:test';
import {
  type FileIdentity,
  environmentAllowed,
  judgePeer,
  judgeRequest,
  parseRequest,
  type PeerEvidence,
  type ProcessFacts,
  type RequestState,
} from '../../../host/lib/helper-attest.ts';

const HELPER: FileIdentity = { dev: 7n, ino: 4242n };
const ARGUMENTS = ['docker-credential-fy', 'get'];
const ENVIRONMENT = [{ name: 'PATH', value: '/proc/1/fd/9/bin' }, { name: 'HOME' }];
const parentFacts: ProcessFacts = {
  pid: 500,
  parent: 1,
  startedAt: 1000,
  executable: undefined,
  arguments: [],
  environment: [],
};
const peerFacts: ProcessFacts = {
  pid: 501,
  parent: 500,
  startedAt: 1005,
  executable: HELPER,
  arguments: ARGUMENTS,
  environment: ['PATH=/proc/1/fd/9/bin', 'HOME=/x'],
};

/** The one peer that is the helper: this user's, a direct child of the live parent, the bound program, exact arguments and environment, folder held. */
const good = (): PeerEvidence => ({
  me: { uid: 1000 },
  peer: { pid: 501, uid: 1000 },
  parent: { pid: 500, startedAt: 1000 },
  parentNow: parentFacts,
  looks: [peerFacts, peerFacts],
  expect: { helper: HELPER, arguments: ARGUMENTS, environment: ENVIRONMENT },
  folder: 'held',
});
const with_ = (change: Partial<PeerEvidence>): PeerEvidence => ({ ...good(), ...change });
const looking = (change: Partial<ProcessFacts>): Partial<PeerEvidence> => ({
  looks: [peerFacts, { ...peerFacts, ...change }],
});

describe('condition 0: the right peer is accepted', () => {
  test('a direct child of the live parent, the bound helper, exact arguments, allowed environment, folder held', () => {
    expect(judgePeer(good())).toBeUndefined();
    expect(judgePeer(with_({ looks: [peerFacts] }))).toBeUndefined();
    expect(judgePeer(with_({ looks: [peerFacts, peerFacts, peerFacts] }))).toBeUndefined();
  });
});

describe('stages: each refusal is judged on the facts of its own stage', () => {
  const statOnly: ProcessFacts = { ...peerFacts, depth: 'stat', executable: undefined, arguments: [], environment: [] };
  const withFile: ProcessFacts = { ...statOnly, depth: 'executable', executable: HELPER };

  test('at the stat stage the file, the arguments and the environment are not judged yet', () => {
    expect(judgePeer(with_({ looks: [statOnly], folder: undefined }), 'stat')).toBeUndefined();
  });

  test('the stat stage still refuses another uid, a wrong parent and a reused pid', () => {
    expect(judgePeer(with_({ peer: { pid: 501, uid: 0 }, looks: [statOnly] }), 'stat')).toBe('uid');
    expect(judgePeer(with_({ looks: [{ ...statOnly, parent: 9 }] }), 'stat')).toBe('parent');
    expect(judgePeer(with_({ looks: [{ ...statOnly, startedAt: 1 }] }), 'stat')).toBe('reused');
  });

  test('the file stage judges the folder and the file, and not yet the arguments', () => {
    expect(judgePeer(with_({ looks: [withFile] }), 'executable')).toBeUndefined();
    expect(judgePeer(with_({ looks: [withFile], folder: 'changed' }), 'executable')).toBe('folder');
    expect(judgePeer(with_({ looks: [withFile], folder: undefined }), 'executable')).toBe('folder');
    expect(judgePeer(with_({ looks: [{ ...withFile, executable: { dev: 1n, ino: 1n } }] }), 'executable')).toBe(
      'executable',
    );
  });

  test('a look that is shallower than the stage asked for is unreadable, never assumed', () => {
    expect(judgePeer(with_({ looks: [statOnly] }), 'executable')).toBe('unreadable');
    expect(judgePeer(with_({ looks: [withFile] }), 'full')).toBe('unreadable');
  });
});

describe('condition 1: the peer is this user', () => {
  test('another uid is refused', () => {
    expect(judgePeer(with_({ peer: { pid: 501, uid: 0 } }))).toBe('uid');
  });
});

describe('condition 2: the pid is the socket’s own, and the facts are about that pid', () => {
  test('facts that belong to another pid are refused', () => {
    expect(judgePeer(with_(looking({ pid: 999 })))).toBe('reused');
  });
  test('facts that could not be read are refused, never assumed, at any look', () => {
    expect(judgePeer(with_({ looks: [undefined] }))).toBe('unreadable');
    expect(judgePeer(with_({ looks: [peerFacts, undefined] }))).toBe('unreadable');
    expect(judgePeer(with_({ looks: [peerFacts, peerFacts, undefined] }))).toBe('unreadable');
    expect(judgePeer(with_({ looks: [] }))).toBe('unreadable');
    expect(judgePeer(with_({ parentNow: undefined }))).toBe('unreadable');
  });
  test('a parent that was never named is refused as early', () => {
    expect(judgePeer(with_({ parent: undefined }))).toBe('early');
  });
});

describe('condition 3: a direct child of the very process we spawned, and that process has not been replaced', () => {
  test('a sibling that is not a child of the named parent is refused', () => {
    expect(
      judgePeer(
        with_({
          looks: [
            { ...peerFacts, parent: 1 },
            { ...peerFacts, parent: 1 },
          ],
        }),
      ),
    ).toBe('parent');
  });
  test('a grandchild is not a direct child, and neither is a peer that changed parent between looks', () => {
    expect(
      judgePeer(
        with_({
          looks: [
            { ...peerFacts, parent: 600 },
            { ...peerFacts, parent: 600 },
          ],
        }),
      ),
    ).toBe('parent');
    expect(judgePeer(with_(looking({ parent: 1 })))).toBe('parent');
  });
  test('a named parent whose start time is not the recorded one (a reused pid) is refused', () => {
    expect(judgePeer(with_({ parentNow: { ...parentFacts, startedAt: 1001 } }))).toBe('reused');
    expect(judgePeer(with_({ parentNow: { ...parentFacts, pid: 501 } }))).toBe('reused');
  });
  test('a peer that started before its parent, or changed start time between looks, is refused', () => {
    expect(
      judgePeer(
        with_({
          looks: [
            { ...peerFacts, startedAt: 999 },
            { ...peerFacts, startedAt: 999 },
          ],
        }),
      ),
    ).toBe('reused');
    expect(judgePeer(with_(looking({ startedAt: 1006 })))).toBe('reused');
  });
});

describe('condition 4: the file the peer runs is the one the helper had when it was bound', () => {
  test('another inode at any look is refused', () => {
    const other = { dev: 7n, ino: 9n };
    expect(judgePeer(with_({ looks: [{ ...peerFacts, executable: other }, peerFacts] }))).toBe('executable');
    expect(judgePeer(with_(looking({ executable: { dev: 8n, ino: 4242n } })))).toBe('executable');
  });
  test('a file that cannot be read is refused as unreadable', () => {
    expect(judgePeer(with_(looking({ executable: undefined })))).toBe('unreadable');
  });
});

describe('condition 5: exactly the expected arguments', () => {
  test('an extra, a missing, a different or a reordered argument is refused', () => {
    for (const bad of [
      [...ARGUMENTS, '--x'],
      ['docker-credential-fy'],
      ['docker-credential-fy', 'list'],
      ['get', 'docker-credential-fy'],
      [],
    ])
      expect(judgePeer(with_(looking({ arguments: bad })))).toBe('arguments');
  });
});

describe('condition 6: an environment of allowed names only', () => {
  const refuses = (environment: readonly string[]) => judgePeer(with_(looking({ environment })));
  test('every name outside the list is refused, including the ones a deny list would miss', () => {
    for (const name of [
      'BUN_OPTIONS',
      'BUN_BE_BUN',
      'NODE_OPTIONS',
      'LD_PRELOAD',
      'DYLD_INSERT_LIBRARIES',
      'GLIBC_TUNABLES',
      'ANYTHING',
    ])
      expect(refuses(['PATH=/proc/1/fd/9/bin', `${name}=1`])).toBe('environment');
  });
  test('a name with an exact value must have it', () => {
    expect(refuses(['PATH=/tmp/evil', 'HOME=/x'])).toBe('environment');
    expect(refuses(['PATH=/proc/1/fd/9/bin', 'HOME=anything'])).toBeUndefined();
  });
  test('an empty environment, an entry with no name, or a name twice is refused', () => {
    expect(refuses([])).toBe('environment');
    expect(refuses(['=x', 'PATH=/proc/1/fd/9/bin'])).toBe('environment');
    expect(refuses(['noequals'])).toBe('environment');
    expect(refuses(['HOME=/a', 'HOME=/b'])).toBe('environment');
  });
  test('environmentAllowed is the same rule', () => {
    expect(environmentAllowed(['A=1'], [{ name: 'A' }])).toBe(true);
    expect(environmentAllowed(['A=1'], [{ name: 'A', value: '2' }])).toBe(false);
    expect(environmentAllowed([], [{ name: 'A' }])).toBe(false);
  });
});

describe('condition 7: nothing docker could start was changed since the seal', () => {
  test('a folder that was never sealed, or differs from its seal, refuses as folder', () => {
    expect(judgePeer(with_({ folder: 'unsealed' }))).toBe('folder');
    expect(judgePeer(with_({ folder: 'changed' }))).toBe('folder');
  });
});

describe('the request', () => {
  const state = (change: Partial<RequestState> = {}): RequestState => ({
    server: 'https://index.docker.io/v1/',
    delivered: 0,
    max: 1,
    closed: false,
    served: true,
    ...change,
  });
  test('parses one line: get <server>, or a bare list, store, erase', () => {
    expect(parseRequest('get https://x/')).toEqual({ verb: 'get', server: 'https://x/' });
    expect(parseRequest('list')).toEqual({ verb: 'list' });
    for (const bad of ['', 'get', 'get a b', 'GET x', 'get  x', 'put x', 'list x'])
      expect(parseRequest(bad)).toBeUndefined();
  });
  test('a get for the approved server is served; list, store and erase are empty', () => {
    expect(judgeRequest(parseRequest('get https://index.docker.io/v1/'), state())).toEqual({
      kind: 'serve',
      server: 'https://index.docker.io/v1/',
    });
    for (const verb of ['list', 'store', 'erase'])
      expect(judgeRequest(parseRequest(verb), state())).toEqual({ kind: 'empty' });
  });
  test('another server, a malformed request, a spent cap and a closed channel are refused', () => {
    expect(judgeRequest(parseRequest('get https://evil/'), state())).toEqual({ kind: 'refuse', reason: 'server' });
    expect(judgeRequest(undefined, state())).toEqual({ kind: 'refuse', reason: 'request' });
    expect(judgeRequest(parseRequest('get https://index.docker.io/v1/'), state({ delivered: 1 }))).toEqual({
      kind: 'refuse',
      reason: 'deliveries',
    });
    expect(judgeRequest(parseRequest('get https://index.docker.io/v1/'), state({ closed: true }))).toEqual({
      kind: 'refuse',
      reason: 'closed',
    });
  });
  test('an attested get before serve() is recorded as unserved and is not a delivery', () => {
    expect(judgeRequest(parseRequest('get https://index.docker.io/v1/'), state({ served: false }))).toEqual({
      kind: 'refuse',
      reason: 'unserved',
    });
  });
});
