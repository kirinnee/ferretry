import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { HOT_MS, ROTATION_TICKS, type RosterSource, createTailRoster } from '../../../tail/lib/roster.ts';

function rig() {
  const state = {
    live: [] as { ferretId: string; harness: string | undefined }[],
    files: new Map<string, string | undefined>(),
    failing: new Set<string>(),
  };
  const source: RosterSource = {
    nowMs: () => 0,
    after: fixedClock().after,
    live: () => state.live,
    transcript: async ferret => {
      if (state.failing.has(ferret)) throw new Error('stat failed');
      return state.files.get(ferret);
    },
  };
  const roster = createTailRoster(source);
  let changes = 0;
  roster.onChange(() => (changes += 1));
  return { state, roster, changes: () => changes };
}

describe('the roster of tails', () => {
  test('lists a live ferret once its harness proves a file, and says so once; a ferret with no harness or no file yet has none', async () => {
    const { state, roster, changes } = rig();
    state.live = [
      { ferretId: 'oak', harness: 'claude-code' },
      { ferretId: 'elm', harness: undefined },
      { ferretId: 'ash', harness: 'codex' },
    ];
    state.files.set('oak', '/h/oak.jsonl');
    await roster.refresh();
    expect(roster.list()).toEqual([{ ferretId: 'oak', harness: 'claude-code', file: '/h/oak.jsonl' }]);
    await roster.refresh();
    expect(changes()).toBe(1);
    state.files.set('ash', '/h/ash.jsonl');
    await roster.refresh();
    expect(roster.list().map(item => item.ferretId)).toEqual(['oak', 'ash']);
    expect(changes()).toBe(2);
  });

  test('a file that moves, a ferret that stops and a stat that fails are each a change or a quiet skip', async () => {
    const { state, roster, changes } = rig();
    state.live = [{ ferretId: 'oak', harness: 'codex' }];
    state.files.set('oak', '/h/a.jsonl');
    await roster.refresh();
    state.files.set('oak', '/h/b.jsonl');
    await roster.refresh();
    expect(roster.list()[0]?.file).toBe('/h/b.jsonl');
    state.failing.add('oak');
    await roster.refresh();
    expect(roster.list()).toEqual([]);
    expect(changes()).toBe(3);
    state.failing.clear();
    await roster.refresh();
    expect(roster.list()[0]?.file).toBe('/h/b.jsonl');
    state.live = [];
    await roster.refresh();
    expect(roster.list()).toEqual([]);
    expect(changes()).toBe(5);
  });

  test('a listener that throws does not stop the others, and one that cancelled is not told', async () => {
    const { state, roster } = rig();
    const heard: string[] = [];
    roster.onChange(() => {
      throw new Error('listener bug');
    });
    const cancel = roster.onChange(() => heard.push('cancelled'));
    roster.onChange(() => heard.push('kept'));
    cancel();
    state.live = [{ ferretId: 'oak', harness: 'codex' }];
    state.files.set('oak', '/h/a.jsonl');
    await roster.refresh();
    expect(heard).toEqual(['kept']);
  });

  test('a refresh asked for during a pass runs once more after it, so no change is missed', async () => {
    const { state, roster } = rig();
    state.live = [{ ferretId: 'oak', harness: 'codex' }];
    const first = roster.refresh();
    state.files.set('oak', '/h/a.jsonl');
    const second = roster.refresh();
    await Promise.all([first, second]);
    expect(roster.list()).toEqual([{ ferretId: 'oak', harness: 'codex', file: '/h/a.jsonl' }]);
  });
});

describe('the roster looks at what changed, not at everything (review of part 2)', () => {
  function counted(count = 300) {
    const time = fixedClock();
    const state = {
      live: Array.from({ length: count }, (_, i) => ({
        ferretId: `f${i}`,
        harness: 'claude-code' as string | undefined,
      })),
      files: new Map<string, string | undefined>(),
      looked: [] as string[],
    };
    for (const ferret of state.live) state.files.set(ferret.ferretId, `/h/${ferret.ferretId}.jsonl`);
    const source: RosterSource = {
      nowMs: () => time.nowMs(),
      after: time.after,
      live: () => state.live,
      transcript: async ferret => {
        state.looked.push(ferret);
        return state.files.get(ferret);
      },
    };
    const roster = createTailRoster(source);
    return { state, roster, time };
  }

  test('a tick looks at a twelfth of 300 ferrets, and every ferret is seen once within a minute', async () => {
    const { state, roster } = counted();
    await roster.refresh();
    expect(state.looked).toHaveLength(300);
    state.looked.length = 0;
    const seen = new Set<string>();
    for (let tick = 0; tick < ROTATION_TICKS; tick += 1) {
      await roster.tick();
      expect(state.looked.length).toBeLessThanOrEqual(25);
      for (const id of state.looked) seen.add(id);
      state.looked.length = 0;
    }
    expect(seen.size).toBe(300);
  });

  test('a ferret with no proven file is looked at on every tick, until it has one', async () => {
    const { state, roster } = counted(24);
    state.files.set('f3', undefined);
    await roster.refresh();
    for (let tick = 0; tick < 3; tick += 1) {
      state.looked.length = 0;
      await roster.tick();
      expect(state.looked).toContain('f3');
    }
    state.files.set('f3', '/h/f3.jsonl');
    await roster.tick();
    expect(roster.list().some(item => item.ferretId === 'f3')).toBe(true);
  });

  test('refreshFerret looks at that one ferret now and says so when its file moved', async () => {
    const { state, roster } = counted(50);
    await roster.refresh();
    let heard = 0;
    roster.onChange(() => (heard += 1));
    state.looked.length = 0;
    state.files.set('f7', '/h/f7-after-clear.jsonl');
    await roster.refreshFerret('f7');
    expect(state.looked).toEqual(['f7']);
    expect(roster.list().find(item => item.ferretId === 'f7')?.file).toBe('/h/f7-after-clear.jsonl');
    expect(heard).toBe(1);
  });

  test('a new transcript after /clear is followed within one tick of the message that made it, then the ferret is left alone again', async () => {
    const { state, roster, time } = counted(60);
    await roster.refresh();
    // The message arrives; the harness has not yet written the new file, so the first look sees the old one.
    await roster.refreshFerret('f9');
    expect(roster.list().find(item => item.ferretId === 'f9')?.file).toBe('/h/f9.jsonl');
    // A moment later the new file exists; the next 5 s tick looks at this ferret because a change touched it.
    state.files.set('f9', '/h/f9-new.jsonl');
    await time.advance(5_000);
    state.looked.length = 0;
    await roster.tick();
    expect(state.looked).toContain('f9');
    expect(roster.list().find(item => item.ferretId === 'f9')?.file).toBe('/h/f9-new.jsonl');
    // Long after, it is only part of the rotation.
    await time.advance(HOT_MS + 1_000);
    const inRotation = new Set<string>();
    for (let tick = 0; tick < ROTATION_TICKS; tick += 1) {
      state.looked.length = 0;
      await roster.tick();
      if (state.looked.includes('f9')) inRotation.add(String(tick));
    }
    expect(inRotation.size).toBe(1);
  });

  test('a ferret that stopped is dropped without a look, and requests made together are looked at once, in order', async () => {
    const { state, roster } = counted(10);
    await roster.refresh();
    state.looked.length = 0;
    state.live = state.live.filter(ferret => ferret.ferretId !== 'f2');
    await roster.refreshFerret('f2');
    expect(state.looked).toEqual([]);
    expect(roster.list().some(item => item.ferretId === 'f2')).toBe(false);
    await Promise.all([roster.refreshFerret('f4'), roster.refreshFerret('f4'), roster.refreshFerret('f5')]);
    expect(state.looked).toEqual(['f4', 'f5']);
    state.live = [{ ferretId: 'f4', harness: undefined }];
    await roster.refreshFerret('f4');
    expect(roster.list()).toEqual([]);
  });
});

test('periodic ticks coalesce to one pending pass while a stamp is slow', async () => {
  const gate = Promise.withResolvers<string | undefined>();
  let calls = 0;
  const roster = createTailRoster({
    nowMs: () => 0,
    after: fixedClock().after,
    live: () => [{ ferretId: 'oak', harness: 'fake' }],
    transcript: async () => {
      calls += 1;
      return await gate.promise;
    },
  });
  const first = roster.tick();
  await Promise.resolve();
  const ticks = Array.from({ length: 100 }, () => roster.tick());
  gate.resolve('/h/oak');
  await Promise.all([first, ...ticks]);
  expect(calls).toBe(2);
});

test('a lost stamp times out without spawning more lookups and stops publish while it waits', async () => {
  const time = fixedClock();
  const gate = Promise.withResolvers<string | undefined>();
  let live = [{ ferretId: 'oak', harness: 'fake' }];
  let calls = 0;
  const roster = createTailRoster({
    nowMs: time.nowMs,
    after: time.after,
    live: () => live,
    transcript: async () => {
      calls += 1;
      return await gate.promise;
    },
  });
  for (let n = 0; n < 10; n += 1) {
    const looking = roster.tick();
    await Promise.resolve();
    await time.advance(1_000);
    await looking;
    expect(time.pending()).toBe(0);
  }
  expect(calls).toBe(1);
  gate.resolve('/h/oak');
  await Promise.resolve();
  await roster.refresh();
  expect(roster.list()).toHaveLength(1);
  live = [];
  await roster.refreshFerret('oak');
  expect(roster.list()).toEqual([]);
  expect(time.pending()).toBe(0);
});
