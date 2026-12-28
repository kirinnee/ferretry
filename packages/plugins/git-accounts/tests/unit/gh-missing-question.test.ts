/**
 * The question when a linked project has no `gh`: ONE item for the computer however many ferrets ask, closed by the daemon when `gh` is
 * there, and a No that stands until one more project is linked. Asks is the real stub store, not a mock of it.
 */
import { describe, expect, test } from 'bun:test';
import type { AsksApiV2, RaiseInput } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2, StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { NO_GH_KEY } from '../../contract/index.ts';
import { GhQuestion, NO_GH_HOW, personWords } from '../../daemon/features/gh-missing/question.ts';
import type { GhSight } from '../../daemon/lib/gh-locator.ts';

const ASKED =
  'gh is missing on this computer. The person has been asked to install it. Do not install it yourself; use git meanwhile.';
const DECLINED =
  'gh is missing on this computer. The person was asked and said no. Do not install it yourself; use git meanwhile.';
const UNASKED =
  'gh is missing on this computer. Do not install it yourself; use git meanwhile. Tell the person once that Settings, Computer tools installs it.';

function world(store = new StubAsksV2Store(), computer = 'Studio Mac') {
  const state = {
    sight: { here: false } as GhSight,
    linked: ['p1'] as string[],
    on: true,
    broken: false,
    failures: [] as unknown[],
  };
  const timers: (() => void)[] = [];
  const raised: RaiseInput[] = [];
  const stub: AsksApiV2 = new StubAsksV2(store, 'git-accounts');
  const asks = {
    raise: async (input: RaiseInput, meta: Parameters<AsksApiV2['raise']>[1]) => {
      raised.push(input);
      return await stub.raise(input, meta);
    },
    find: async (query: Parameters<AsksApiV2['find']>[0]) => {
      if (state.broken) throw new Error('no store');
      return await stub.find(query);
    },
    show: async (ref: Parameters<AsksApiV2['show']>[0]) => await stub.show(ref),
    close: async (...args: Parameters<AsksApiV2['close']>) => await stub.close(...args),
  };
  const question = new GhQuestion({
    asks: () => (state.on ? asks : undefined),
    sight: async () => state.sight,
    linked: async () => state.linked,
    computerName: () => computer,
    clock: {
      every: (_interval, fn) => {
        timers.push(fn);
        return () => void timers.splice(timers.indexOf(fn), 1);
      },
    },
    failed: error => state.failures.push(error),
  });
  const open = async () => (await stub.find({ key: NO_GH_KEY, state: ['open'], limit: 50 })).rows;
  const no = async () => {
    const [row] = await open();
    await new StubAsksV2(store, 'agenda').ownerAction(
      { action: 'dismiss', ask: row?.id as never },
      { requestId: `no:${row?.id}`, by: 'host' },
    );
  };
  /** One minute later: the look runs, and what it queued is done. */
  const minute = async () => {
    for (const timer of [...timers]) timer();
    await question.projectsMoved();
  };
  return { state, store, question, raised, timers, open, no, minute };
}

describe('one item for the computer', () => {
  test('the start asks once, and ten ferrets and a restart add none', async () => {
    const w = world();
    await w.question.start();
    expect(w.raised[0]).toMatchObject({
      kind: 'task',
      title: 'Install gh on Studio Mac?',
      why: 'gh is missing on this computer. Without it ferrets cannot open pull requests in your linked projects.',
      howToResolve: NO_GH_HOW,
      about: { kind: 'machine' },
    });
    const told = await Promise.all(Array.from({ length: 10 }, async () => await w.question.told()));
    expect(new Set(told)).toEqual(new Set([ASKED]));
    const again = world(w.store);
    await again.question.start();
    expect(again.raised).toEqual([]);
    expect(await again.open()).toHaveLength(1);
    // The restarted daemon looks after the item that was open.
    expect(again.timers).toHaveLength(1);
  });

  test('nothing is asked with gh here, with no linked project, or when the look cannot tell', async () => {
    for (const change of [
      (w: ReturnType<typeof world>) => (w.state.sight = { here: true }),
      (w: ReturnType<typeof world>) => (w.state.linked = []),
      (w: ReturnType<typeof world>) => (w.state.sight = undefined),
    ]) {
      const w = world();
      change(w);
      await w.question.start();
      expect(w.raised).toEqual([]);
      expect(w.timers).toEqual([]);
    }
    const here = world();
    here.state.sight = { here: true };
    expect(await here.question.told()).toBeUndefined();
    const unsure = world();
    unsure.state.sight = undefined;
    expect(await unsure.question.told()).toBeUndefined();
  });

  test('a very long name of the computer is left out, never cut', async () => {
    const w = world(new StubAsksV2Store(), 'x'.repeat(200));
    await w.question.start();
    expect(w.raised[0]?.title).toBe('Install gh on this computer?');
  });

  test('it closes by itself when gh is there, and when no project is linked any more', async () => {
    const w = world();
    await w.question.start();
    await w.minute();
    expect(await w.open()).toHaveLength(1);
    w.state.sight = { here: true };
    await w.minute();
    expect(await w.open()).toEqual([]);
    expect(w.timers).toEqual([]);
    // gh went away again: that close was ours, so it is no No.
    w.state.sight = { here: false };
    expect(await w.question.told()).toBe(ASKED);
    expect(await w.open()).toHaveLength(1);
    w.state.linked = [];
    await w.minute();
    expect(await w.open()).toEqual([]);
  });

  test('an item the person closed ends the look; stop ends it too', async () => {
    const w = world();
    await w.question.start();
    await w.no();
    await w.minute();
    expect(w.timers).toEqual([]);
    const other = world();
    await other.question.start();
    other.question.stop();
    expect(other.timers).toEqual([]);
  });
});

describe('a No is a No', () => {
  test('a ferret’s gh, another change of the projects and a restart bring nothing back; the ferret reads the No', async () => {
    const w = world();
    await w.question.start();
    await w.no();
    expect(await w.question.told()).toBe(DECLINED);
    await w.question.projectsMoved();
    const later = world(w.store);
    await later.question.start();
    expect(await later.question.told()).toBe(DECLINED);
    expect(await later.open()).toEqual([]);
    expect([...w.raised, ...later.raised]).toHaveLength(1);
  });

  test('one more linked project asks again, once', async () => {
    const w = world();
    await w.question.start();
    await w.no();
    w.state.linked = ['p1', 'p2'];
    await w.question.projectsMoved();
    expect(await w.open()).toHaveLength(1);
    await w.no();
    await w.question.projectsMoved();
    expect(await w.open()).toEqual([]);
  });
});

describe('what a ferret is told is true', () => {
  test('nobody was asked: Asks is off, or no project is linked', async () => {
    const off = world();
    off.state.on = false;
    expect(await off.question.told()).toBe(UNASKED);
    const unlinked = world();
    unlinked.state.linked = [];
    expect(await unlinked.question.told()).toBe(UNASKED);
  });

  test('Asks cannot be read: the sentence promises nothing, and the log hears it once', async () => {
    const w = world();
    w.state.broken = true;
    expect(await w.question.told()).toBe(UNASKED);
    expect(await w.question.told()).toBe(UNASKED);
    expect(w.state.failures).toHaveLength(1);
    w.state.broken = false;
    expect(await w.question.told()).toBe(ASKED);
  });

  test('a gh in a folder Ferretry does not use is named, never called missing', async () => {
    const w = world();
    w.state.sight = { here: false, elsewhere: '/snap/bin' };
    const said = await w.question.told();
    expect(said).toStartWith('gh is there (/snap/bin), but Ferretry uses only one from Homebrew, Nix or the system');
    expect(said).not.toContain('missing');
    expect(w.raised[0]?.why).toContain('/snap/bin');
    expect(personWords('/snap/bin')).toContain('/snap/bin');
    expect(personWords()).toBe('gh is missing on this computer. Settings, Computer tools installs it.');
  });
});
