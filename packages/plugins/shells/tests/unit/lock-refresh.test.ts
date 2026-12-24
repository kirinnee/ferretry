import { describe, expect, test } from 'bun:test';
import { err, ok, type Instant } from '@ferretry/std';

import { behindSentence as sentenceOf } from '../../contract/lock-lag-words.ts';
import { SHELLS_LOCKS, type ShellLock } from '../../contract/index.ts';
import { type FakeNix, flakeFacts, HASH_A, HASH_B, REV_A, REV_B, shellsHarness } from './support.ts';

const nixpkgs = { rev: REV_A, narHash: HASH_A };
const packagesItem = (packages: string[], approvedHash: string | null = HASH_A) => ({
  packages,
  nixpkgs,
  floating: false,
  ...(approvedHash === null ? {} : { approvedHash }),
});
const packagesLock = (packages: string[]): ShellLock =>
  ({
    format: 1,
    name: 'web',
    source: { kind: 'packages', packages, nixpkgs },
    resolvedAt: '2026-12-23T17:12:00.000Z' as Instant,
    floating: false,
  }) as ShellLock;

type Harness = ReturnType<typeof shellsHarness>;
const lockNow = async (h: Harness, name = 'web') =>
  ((await h.state.port.read(SHELLS_LOCKS, name)) as { value?: ShellLock }).value;
const lockedWith = async (h: Harness, item: unknown, lock?: ShellLock) => {
  h.tree.documents.set('shells/web', item);
  if (lock !== undefined) await h.state.port.write(SHELLS_LOCKS, lock, 'web');
};

describe('bringing a lock up to its file (refreshLock)', () => {
  test('an edit the owner allowed: the new package list is locked, and a package list is approved by the same nixpkgs hash', async () => {
    const h = shellsHarness({ zone: 'UTC' });
    // The edit itself was allowed (or loosened nothing), and the nixpkgs is the one the file has always named: approved.
    await lockedWith(h, packagesItem(['hello', 'jq']), packagesLock(['hello']));
    expect(await h.service.refreshLock('web')).toEqual({ kind: 'made' });
    expect((await lockNow(h))?.source).toMatchObject({ kind: 'packages', packages: ['hello', 'jq'] });
    expect(h.published).toEqual([{ event: 'shells.changed', payload: { name: 'web' } }]);
    expect(h.tree.calls).toEqual([]); // no file of the owner is touched
  });

  test('a lock that is missing while the file is in effect (an add that was held, then allowed) is made too', async () => {
    const h = shellsHarness();
    await lockedWith(h, packagesItem(['hello']));
    expect(await h.service.refreshLock('web')).toEqual({ kind: 'made' });
    expect((await lockNow(h))?.source).toMatchObject({ packages: ['hello'] });
  });

  test('a lock that already says what the file says is left alone, with no nix asked', async () => {
    const h = shellsHarness();
    await lockedWith(h, packagesItem(['jq', 'hello']), packagesLock(['hello', 'jq']));
    h.nix.facts = async () => {
      throw new Error('nix must not be asked');
    };
    expect(await h.service.refreshLock('web')).toEqual({ kind: 'current' });
    expect(await h.service.refreshLock('no-such-shell')).toEqual({ kind: 'gone' });
  });

  test('nothing the owner has not approved is ever made: another hash, or none, waits for them and nothing is written', async () => {
    const other = shellsHarness();
    await lockedWith(other, packagesItem(['hello', 'jq'], HASH_B), packagesLock(['hello']));
    expect(await other.service.refreshLock('web')).toEqual({ kind: 'behind', reason: 'waits-for-you', heals: false });
    expect((await lockNow(other))?.source).toMatchObject({ packages: ['hello'] });
    const none = shellsHarness();
    await lockedWith(none, packagesItem(['hello', 'jq'], null), packagesLock(['hello']));
    expect(await none.service.refreshLock('web')).toEqual({ kind: 'behind', reason: 'waits-for-you', heals: false });
    expect(none.nix.asked).toEqual([]);
    expect(other.tree.calls).toEqual([]);
  });

  test('a flake address changed by hand resolves to another hash than the one approved: it waits, the old lock stays', async () => {
    const h = shellsHarness();
    h.nix.metadata.set(`github:me/shells/${REV_B}`, flakeFacts(REV_B, HASH_B));
    const old = {
      format: 1,
      name: 'web',
      source: { kind: 'flake', ref: `github:me/shells/${REV_A}#web`, rev: REV_A, narHash: HASH_A },
      resolvedAt: '2026-12-23T17:12:00.000Z',
      floating: false,
    } as ShellLock;
    await lockedWith(h, { flake: `github:me/shells/${REV_B}#web`, floating: false, approvedHash: HASH_A }, old);
    expect(await h.service.refreshLock('web')).toEqual({ kind: 'behind', reason: 'waits-for-you', heals: false });
    expect(await lockNow(h)).toEqual(old);
  });

  test('a flake with no revision that does not say floating waits for the owner, not for nix', async () => {
    const h = shellsHarness();
    await lockedWith(h, { flake: 'github:me/shells#web', floating: false, approvedHash: HASH_A });
    expect(await h.service.refreshLock('web')).toEqual({ kind: 'behind', reason: 'waits-for-you', heals: false });
  });

  test('without nix nothing is made and it is not tried again by itself; a nix that fails is tried again', async () => {
    const h = shellsHarness();
    await lockedWith(h, packagesItem(['hello', 'jq']), packagesLock(['hello']));
    h.nix.facts_ = { present: false, consequence: 'no nix', remedy: 'install it' } as never;
    expect(await h.service.refreshLock('web')).toEqual({ kind: 'behind', reason: 'no-nix', heals: false });
    const down = shellsHarness();
    await lockedWith(
      down,
      { flake: `github:me/shells/${REV_B}#web`, floating: false, approvedHash: HASH_B },
      {
        ...packagesLock(['x']),
        source: { kind: 'flake', ref: `github:me/shells/${REV_A}#web`, rev: REV_A, narHash: HASH_A },
      },
    );
    // no metadata answer for the address: nix could not read it
    expect(await down.service.refreshLock('web')).toEqual({ kind: 'behind', reason: 'failed', heals: true });
  });

  test('edited twice quickly: the result for the first edit is thrown away and the next look makes the latest', async () => {
    const h = shellsHarness();
    await lockedWith(h, packagesItem(['hello', 'jq']), packagesLock(['hello']));
    const facts = h.nix.facts.bind(h.nix);
    h.nix.facts = async () => {
      h.tree.documents.set('shells/web', packagesItem(['hello', 'jq', 'figlet'])); // the second edit lands while nix runs
      return await facts();
    };
    expect(await h.service.refreshLock('web')).toEqual({ kind: 'changed' });
    expect((await lockNow(h))?.source).toMatchObject({ packages: ['hello'] });
    h.nix.facts = facts;
    expect(await h.service.refreshLock('web')).toEqual({ kind: 'made' });
    expect((await lockNow(h))?.source).toMatchObject({ packages: ['hello', 'jq', 'figlet'] });
  });

  test('removed while nix runs: the removal wins and no lock of the new content is made', async () => {
    const h = shellsHarness();
    await lockedWith(h, packagesItem(['hello', 'jq']), packagesLock(['hello']));
    const facts = h.nix.facts.bind(h.nix);
    h.nix.facts = async () => {
      h.tree.documents.delete('shells/web');
      return await facts();
    };
    expect(await h.service.refreshLock('web')).toEqual({ kind: 'gone' });
    expect((await lockNow(h))?.source).toMatchObject({ packages: ['hello'] });
  });

  test('removed between the last look and the write: the lock it just wrote is taken away again', async () => {
    const h = shellsHarness();
    await lockedWith(h, packagesItem(['hello', 'jq']), packagesLock(['hello']));
    const write = h.state.port.write.bind(h.state.port);
    h.state.port.write = (async (def: { path: string }, value: never, name?: string) => {
      await write(def as never, value, name as never);
      if (def.path.includes('locks')) h.tree.documents.delete('shells/web'); // the removal lands as the lock goes in
    }) as never;
    expect(await h.service.refreshLock('web')).toEqual({ kind: 'gone' });
    expect(await lockNow(h)).toBeUndefined();
  });

  test('a person adds or relocks at the same moment: their lock stays and is never overwritten', async () => {
    const h = shellsHarness();
    await lockedWith(h, packagesItem(['hello', 'jq']), packagesLock(['hello']));
    const theirs = { ...packagesLock(['hello', 'jq']), resolvedAt: '2026-12-23T18:00:00.000Z' as Instant };
    const facts = h.nix.facts.bind(h.nix);
    h.nix.facts = async () => {
      await h.state.port.write(SHELLS_LOCKS, theirs, 'web');
      return await facts();
    };
    expect(await h.service.refreshLock('web')).toEqual({ kind: 'changed' });
    expect(await lockNow(h)).toEqual(theirs);
    h.nix.facts = facts;
    expect(await h.service.refreshLock('web')).toEqual({ kind: 'current' });
  });
});

describe('a start while the lock is behind', () => {
  const behindSentence = (parts: readonly { kind: string; id?: string; text?: string }[]) =>
    parts.find(part => part.id === 'shell-web-is-behind')?.text;

  test('starts the LAST GOOD version and says so, with no nix asked for the newer one', async () => {
    const h = shellsHarness({ zone: 'UTC', client: { name: 'fy', find: async () => undefined } });
    await lockedWith(h, packagesItem(['hello', 'jq']), packagesLock(['hello']));
    const parts = await h.service.launchParts('web');
    expect(parts[0]).toMatchObject({ kind: 'shell', name: 'web' });
    expect(behindSentence(parts)).toBe(
      'The shell "web" starts with its version of Dec 23, 2026, 5:12 PM UTC; the newer one is not ready: it has not been made yet.',
    );
    expect(h.nix.asked).toEqual([]);
    expect((await lockNow(h))?.source).toMatchObject({ packages: ['hello'] }); // a start never makes the lock
  });

  test("the reason is the maker's own last one, from the closed list", async () => {
    const h = shellsHarness({ zone: 'UTC' });
    await lockedWith(h, packagesItem(['hello', 'jq'], HASH_B), packagesLock(['hello']));
    await h.service.refreshLock('web');
    expect(behindSentence(await h.service.launchParts('web'))).toContain(
      'the new content waits for you: run `fy shell relock web`',
    );
  });

  test('a lock that is current adds no sentence', async () => {
    const h = shellsHarness({ zone: 'UTC' });
    await lockedWith(h, packagesItem(['hello']), packagesLock(['hello']));
    expect(behindSentence(await h.service.launchParts('web'))).toBeUndefined();
  });

  test('a shell with its own client keeps both sentences', async () => {
    const h = shellsHarness({
      zone: 'UTC',
      client: {
        name: 'fy',
        find: async (_name, folders) => (folders.length === 0 ? '/usr/bin/fy' : '/nix/store/x/bin/fy'),
      },
    });
    await lockedWith(h, packagesItem(['hello', 'jq']), packagesLock(['hello']));
    const parts = await h.service.launchParts('web');
    expect(parts.map(part => ('id' in part ? part.id : part.kind))).toEqual([
      'shell',
      'shell-web-is-behind',
      'shell-web-has-its-own-fy',
    ]);
  });
});

/** A nix whose build fails for any package list that holds a typo, and counts every build. */
const typoNix = (nix: FakeNix) => {
  const counted = { builds: 0 };
  nix.devEnv = async args => {
    counted.builds += 1;
    return args.join(' ').includes('no-such-package') ? err('attribute missing') : ok({ PATH: '/nix/store/x/bin' });
  };
  return counted;
};

describe('the new lock is BUILT first, and only a build that worked replaces the old one', () => {
  test('a typo in a package name: the old lock stays, the ferret starts in its shell and is told why, a right edit heals it', async () => {
    const h = shellsHarness({ zone: 'UTC' });
    typoNix(h.nix);
    await lockedWith(h, packagesItem(['hello']), packagesLock(['hello']));
    await h.service.launchParts('web'); // builds the old one once: it is cached
    h.tree.documents.set('shells/web', packagesItem(['hello', 'no-such-package']));
    expect(await h.service.refreshLock('web')).toEqual({ kind: 'behind', reason: 'cannot-build', heals: true });
    expect((await lockNow(h))?.source).toMatchObject({ packages: ['hello'] });
    const parts = await h.service.launchParts('web');
    expect(parts[0]).toMatchObject({ kind: 'shell', name: 'web' });
    expect(parts.find(part => 'id' in part && part.id === 'shell-web-is-behind')).toMatchObject({
      text: expect.stringContaining('the newer one is not ready: it could not be built.'),
    });
    h.tree.documents.set('shells/web', packagesItem(['hello', 'jq'])); // a second edit that is right
    expect(await h.service.refreshLock('web')).toEqual({ kind: 'made' });
    expect((await lockNow(h))?.source).toMatchObject({ packages: ['hello', 'jq'] });
  });

  test('with no lock before, the lock is made as it always was and nothing is built', async () => {
    const h = shellsHarness();
    const counted = typoNix(h.nix);
    await lockedWith(h, packagesItem(['hello', 'no-such-package']));
    expect(await h.service.refreshLock('web')).toEqual({ kind: 'made' });
    expect(counted.builds).toBe(0);
  });

  test('a build that worked is kept for the start: the ferret does not build it again', async () => {
    const h = shellsHarness();
    const counted = typoNix(h.nix);
    await lockedWith(h, packagesItem(['hello', 'jq']), packagesLock(['hello']));
    expect(await h.service.refreshLock('web')).toEqual({ kind: 'made' });
    expect(counted.builds).toBe(1);
    await h.service.launchParts('web');
    expect(counted.builds).toBe(1);
  });
});

describe('a relock the owner allowed (a floating shell) is made by itself', () => {
  const floating = (approvedHash: string) => ({ flake: 'github:me/shells#web', floating: true, approvedHash });
  const oldLock = {
    format: 1,
    name: 'web',
    source: { kind: 'flake', ref: `github:me/shells/${REV_A}#web`, rev: REV_A, narHash: HASH_A },
    resolvedAt: '2026-12-23T17:12:00.000Z',
    floating: true,
  } as ShellLock;

  test('approvedHash newer than the lock and what is fetched has exactly it: made', async () => {
    const h = shellsHarness();
    h.nix.metadata.set('github:me/shells', flakeFacts(REV_B, HASH_B));
    await lockedWith(h, floating(HASH_B), oldLock);
    expect(await h.service.refreshLock('web')).toEqual({ kind: 'made' });
    expect((await lockNow(h))?.source).toMatchObject({ kind: 'flake', rev: REV_B, narHash: HASH_B });
  });

  test('what is fetched is not what was approved: it waits for the owner and the old lock stays', async () => {
    const h = shellsHarness();
    h.nix.metadata.set('github:me/shells', flakeFacts(REV_A, HASH_A));
    await lockedWith(h, floating(HASH_B), oldLock);
    expect(await h.service.refreshLock('web')).toEqual({ kind: 'behind', reason: 'waits-for-you', heals: false });
    expect(await lockNow(h)).toEqual(oldLock);
  });
});

describe('the command a waiting shell names (relock) takes the owner on', () => {
  const pinned = (rev: string) => ({ flake: `github:me/shells/${rev}#web`, floating: false, approvedHash: HASH_A });
  const lockOfA = {
    format: 1,
    name: 'web',
    source: { kind: 'flake', ref: `github:me/shells/${REV_A}#web`, rev: REV_A, narHash: HASH_A },
    resolvedAt: '2026-12-23T17:12:00.000Z',
    floating: false,
  } as ShellLock;
  const WAITS = { kind: 'behind', reason: 'waits-for-you', heals: false } as const;

  test('a pinned flake edited to another revision: relock asks the owner for the new hash and makes the lock', async () => {
    const h = shellsHarness();
    h.nix.metadata.set(`github:me/shells/${REV_B}`, flakeFacts(REV_B, HASH_B));
    await lockedWith(h, pinned(REV_B), lockOfA);
    expect(await h.service.refreshLock('web')).toEqual(WAITS);
    expect(await h.service.relock('web', { expectedHash: HASH_B } as never)).toMatchObject({
      ok: true,
      value: { name: 'web', changedFrom: HASH_A },
    });
    expect(h.tree.calls.map(call => call.op)).toEqual(['write']);
    expect(h.tree.documents.get('shells/web')).toMatchObject({ approvedHash: HASH_B });
    expect((await lockNow(h))?.source).toMatchObject({ rev: REV_B, narHash: HASH_B });
    expect(await h.service.refreshLock('web')).toEqual({ kind: 'current' });
  });

  test('a package list moved to another nixpkgs: the same', async () => {
    const h = shellsHarness();
    const newer = { rev: REV_B, narHash: HASH_B };
    await lockedWith(h, { ...packagesItem(['hello']), nixpkgs: newer }, packagesLock(['hello']));
    expect(await h.service.refreshLock('web')).toEqual(WAITS);
    expect(await h.service.relock('web', { expectedHash: HASH_B } as never)).toMatchObject({ ok: true });
    expect((await lockNow(h))?.source).toMatchObject({ kind: 'packages', nixpkgs: newer });
  });

  test('held for the owner: nothing is locked until the Allow, and then the lock is made by itself', async () => {
    const h = shellsHarness({ hold: ['the shell will execute other content'] });
    h.nix.metadata.set(`github:me/shells/${REV_B}`, flakeFacts(REV_B, HASH_B));
    await lockedWith(h, pinned(REV_B), lockOfA);
    expect(await h.service.relock('web', { expectedHash: HASH_B } as never)).toMatchObject({
      ok: true,
      value: { held: ['the shell will execute other content'] },
    });
    expect(await lockNow(h)).toEqual(lockOfA);
    expect(await h.service.refreshLock('web')).toEqual(WAITS);
    const [asked] = h.tree.calls;
    h.tree.documents.set('shells/web', Bun.YAML.parse(asked?.text ?? '')); // the owner's Allow puts exactly the held text in effect
    expect(await h.service.refreshLock('web')).toEqual({ kind: 'made' });
    expect((await lockNow(h))?.source).toMatchObject({ rev: REV_B, narHash: HASH_B });
  });

  test('the SAME revision that now names other bytes is still refused, whatever the approved hash says', async () => {
    for (const approvedHash of [HASH_A, HASH_B]) {
      const h = shellsHarness();
      h.nix.metadata.set(`github:me/shells/${REV_A}`, flakeFacts(REV_A, HASH_B));
      await lockedWith(h, { ...pinned(REV_A), approvedHash }, lockOfA);
      expect(await h.service.relock('web', { expectedHash: HASH_B } as never)).toMatchObject({
        ok: false,
        refusal: { status: 409, sentence: expect.stringContaining('is pinned to') },
      });
      expect(await lockNow(h)).toEqual(lockOfA);
      expect(h.tree.calls).toEqual([]);
    }
  });
});

describe('a failed build goes with its lock', () => {
  test('a shell that failed to build, removed and added again, shows no build nobody made', async () => {
    const h = shellsHarness();
    h.nix.env = err('boom');
    await lockedWith(h, packagesItem(['hello']), packagesLock(['hello']));
    await h.service.launchParts('web');
    expect((await h.service.list())[0]?.build).toBe('failed');
    await h.state.port.remove(SHELLS_LOCKS, 'web'); // the lock-keeper took it away with its file
    expect((await h.service.list())[0]?.build).toBe('not-built');
    await h.state.port.write(SHELLS_LOCKS, packagesLock(['hello', 'jq']), 'web'); // the same name added again, another content
    expect((await h.service.list())[0]?.build).toBe('not-built');
    h.nix.env = ok({ PATH: '/x' });
  });
});

describe('why the newer lock is not there yet (lagOf): the one answer the start text, fy and the page read', () => {
  test('a shell with no lock, an up to date one and one that is not there say nothing', async () => {
    const h = shellsHarness({ zone: 'UTC' });
    await lockedWith(h, packagesItem(['hello']));
    expect(await h.service.lagOf('web')).toBeUndefined(); // no lock at all: 'not locked' is another fact
    await lockedWith(h, packagesItem(['hello']), packagesLock(['hello']));
    expect(await h.service.lagOf('web')).toBeUndefined();
    expect(await h.service.lagOf('no-such-shell')).toBeUndefined();
  });

  test('behind and not yet looked at: not made yet, and it heals by itself', async () => {
    const h = shellsHarness({ zone: 'UTC' });
    await lockedWith(h, packagesItem(['hello', 'jq']), packagesLock(['hello']));
    expect(await h.service.lagOf('web')).toEqual({ reason: 'not-made', heals: true });
  });

  test('the maker\u2019s own reason, each of the closed list, and whether it heals by itself', async () => {
    const waits = shellsHarness({ zone: 'UTC' });
    await lockedWith(waits, packagesItem(['hello', 'jq'], HASH_B), packagesLock(['hello']));
    await waits.service.refreshLock('web');
    expect(await waits.service.lagOf('web')).toEqual({ reason: 'waits-for-you', heals: false });
    const noNix = shellsHarness({ zone: 'UTC' });
    noNix.nix.facts = async () => ({ present: false, consequence: 'c', remedy: 'r' });
    await lockedWith(noNix, packagesItem(['hello', 'jq']), packagesLock(['hello']));
    await noNix.service.refreshLock('web');
    expect(await noNix.service.lagOf('web')).toEqual({ reason: 'no-nix', heals: false });
  });

  test('once the lock is made the lag is gone', async () => {
    const h = shellsHarness({ zone: 'UTC' });
    await lockedWith(h, packagesItem(['hello', 'jq']), packagesLock(['hello']));
    expect((await h.service.refreshLock('web')).kind).toBe('made');
    expect(await h.service.lagOf('web')).toBeUndefined();
  });

  test('asking asks no nix and writes nothing, and its words are word for word the ferret\u2019s start text', async () => {
    const h = shellsHarness({ zone: 'UTC', client: { name: 'fy', find: async () => undefined } });
    await lockedWith(h, packagesItem(['hello', 'jq'], HASH_B), packagesLock(['hello']));
    await h.service.refreshLock('web');
    const asked = h.nix.asked.length;
    const lag = await h.service.lagOf('web');
    expect(h.nix.asked.length).toBe(asked);
    const start = (await h.service.launchParts('web')).find(part => part.id === 'shell-web-is-behind')?.text;
    expect(start).toBe(sentenceOf('web', packagesLock(['hello']), lag?.reason ?? 'not-made', 'fy', 'UTC'));
  });
});
