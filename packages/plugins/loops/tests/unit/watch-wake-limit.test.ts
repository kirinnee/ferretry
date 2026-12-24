/**
 * THE WAKE LIMIT (a watch may not cost without an end): the same thing is said once, at most a limit of wakes in any 24 hours (then
 * the watch stops, and the owner is told once), no watch without an end, and nothing of it in `loops.sqlite` or its two JSON
 * documents (the build before this one must still open them). The limit lives in `watch-wakes.json`, written BEFORE a wake is sent.
 */
import { describe, expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import {
  costSentence,
  DEFAULT_MAX_WAKES_PER_DAY,
  everyPhrase,
  limitAskKey,
  limitKeyOf,
  loopsAskCardOf,
} from '../../contract/index.ts';
import { approvalHolds, bindingDigest, specDigest } from '../../daemon/lib/watch/approval.ts';
import { WakeFile } from '../../daemon/lib/watch/wake-file.ts';
import { itemsRig } from '../support/items-rig.ts';
import { memoryWakeState, quiet, spec, T0, timerRig } from '../support/watch-rig.ts';

const MIN = 60_000;

/** A rig whose probe says what `reading.text` says now, with one more check each time `step` runs. */
async function hitRig(rules: unknown[] = [{ kind: 'contains', text: 'ERROR' }], wakeState = memoryWakeState()) {
  const r = await timerRig({ wakeState });
  const reading = { text: 'ERROR boom', fingerprint: 'f0' };
  r.script(() => ({
    startedAtMs: r.time.clock.nowMs(),
    observation: quiet(r.time.clock, { text: reading.text, fingerprint: reading.fingerprint }),
  }));
  await r.start('F1', spec({ rules }), true);
  const step = async (text: string, fingerprint = reading.fingerprint) => {
    reading.text = text;
    reading.fingerprint = fingerprint;
    await r.fire();
    r.time.advance(MIN);
  };
  return { ...r, reading, step };
}

describe('the same thing is said once', () => {
  test('a rule that hits 300 checks in a row wakes the ferret once; the Log still shows every check', async () => {
    const r = await hitRig();
    for (let i = 0; i < 300; i += 1) await r.step('ERROR boom');
    expect(r.woke).toHaveLength(1);
    const row = await r.store.get('F1');
    expect(row?.stats.checks).toBe(300);
    const recent = await r.store.recent('F1', 5);
    expect(recent.every(check => check.outcome === 'wake')).toBe(true);
    expect(recent[0]?.reason).toContain('(already reported)');
    expect(row?.state).toBe('active');
  });

  test('hit, quiet, hit is two wakes: a quiet check in between ends the run', async () => {
    const r = await hitRig();
    await r.step('ERROR boom');
    await r.step('all good');
    await r.step('ERROR boom');
    await r.step('ERROR boom');
    expect(r.woke).toHaveLength(2);
  });

  test('another reason is a new thing: a failing probe after a text hit wakes again', async () => {
    const r = await hitRig();
    await r.step('ERROR boom');
    r.script(() => ({
      startedAtMs: r.time.clock.nowMs(),
      observation: { at: r.time.clock.now(), status: 'error' as const },
    }));
    await r.fire();
    expect(r.woke).toHaveLength(2);
  });

  test('a `changed` hit is a new thing every time', async () => {
    const r = await hitRig([{ kind: 'changed' }]);
    await r.step('x', 'f1'); // the baseline: no wake
    await r.step('x', 'f2');
    await r.step('x', 'f3');
    await r.step('x', 'f4');
    expect(r.woke).toHaveLength(3);
  });
});

describe('at most a limit of wakes in any 24 hours, then the watch stops', () => {
  /** `count` hit-then-quiet pairs: each hit is a new wake (a quiet check in between), one minute apart. */
  const wakeTimes = async (r: Awaited<ReturnType<typeof hitRig>>, count: number) => {
    for (let i = 0; i < count; i += 1) {
      await r.step('ERROR boom');
      await r.step('all good');
    }
  };

  test('the 25th wake in a day is not sent: the watch is stopped, stored, and marked in the wake file', async () => {
    const r = await hitRig();
    await wakeTimes(r, 24);
    expect(r.woke).toHaveLength(24);
    expect((await r.store.get('F1'))?.state).toBe('active');
    await r.step('ERROR boom');
    expect(r.woke).toHaveLength(24);
    const row = await r.store.get('F1');
    expect(row?.state).toBe('stopped');
    expect(row?.stats.stoppedAt).toBeDefined();
    expect(r.limited).toEqual(['F1']);
    expect((await r.store.recent('F1', 1))[0]?.reason).toContain('not sent');
    expect(r.wakeState.now()?.watches.F1?.limitStopped?.limit).toBe(DEFAULT_MAX_WAKES_PER_DAY);
    // nothing runs or sends after the stop
    const ran = r.ran.length;
    await r.step('ERROR boom');
    expect(r.ran).toHaveLength(ran);
    expect(r.woke).toHaveLength(24);
  });

  test('over a restart: a new reader of the same file still counts the 24 and still holds the mark', async () => {
    const state = memoryWakeState();
    const r = await hitRig(undefined, state);
    await wakeTimes(r, 24);
    await r.step('ERROR boom');
    const afterRestart = new WakeFile(state.port);
    const read = await afterRestart.read('F1', 1, r.time.clock.nowMs());
    expect(read.ok && read.facts.inDay).toBe(24);
    expect(await afterRestart.limitStopped()).toEqual({
      ok: true,
      marks: [{ task: 'F1', generation: 1, at: expect.any(Number), limit: DEFAULT_MAX_WAKES_PER_DAY }],
    });
  });

  test('a fire that died between the mark and the stop is finished by the next fire', async () => {
    const r = await hitRig();
    await r.wakes.change('F1', 1, r.time.clock.nowMs(), entry => ({
      ...entry,
      limitStopped: { at: r.time.clock.nowMs(), limit: 24 },
    }));
    await r.fire();
    expect((await r.store.get('F1'))?.state).toBe('stopped');
    expect(r.ran).toHaveLength(0);
  });

  test('a watch with a limit of 3 stops at the 4th wake; wakes older than 24 hours no longer count', async () => {
    const r = await hitRig();
    await r.wakes.change('F1', 1, r.time.clock.nowMs(), entry => ({ ...entry, limit: 3 }));
    // the digest of a changed limit is another one: the approval must be of it (see the digest tests), so approve it as the owner would
    const row = (await r.store.get('F1'))!;
    await r.store.approve(
      'owner',
      'again',
      'F1',
      bindingDigest({
        spec: row.spec,
        lead: row.lead,
        folder: r.folder.current,
        startedAt: row.startedAt,
        generation: row.generation,
        wakeLimit: 3,
      }),
      row.generation,
    );
    await wakeTimes(r, 3);
    expect(r.woke).toHaveLength(3);
    await r.step('ERROR boom');
    expect((await r.store.get('F1'))?.state).toBe('stopped');
    expect(r.woke).toHaveLength(3);
  });

  test('the wake is written BEFORE it is sent: a send that throws still counts, and is kept to send again', async () => {
    const r = await hitRig();
    r.throwWake();
    await r.step('ERROR boom');
    const read = await r.wakes.read('F1', 1, r.time.clock.nowMs());
    expect(read.ok && read.facts.inDay).toBe(1);
    expect(r.woke).toHaveLength(0);
  });

  test('a wake file that cannot be read sends nothing, and never reads as "no limit"', async () => {
    const r = await hitRig();
    r.wakeState.unreadable();
    await r.step('ERROR boom');
    expect(r.woke).toHaveLength(0);
    expect((await r.store.recent('F1', 1))[0]?.reason).toContain('wake count cannot be read');
    expect((await r.store.get('F1'))?.state).toBe('active');
    r.wakeState.readable();
    await r.step('all good');
    await r.step('ERROR boom');
    expect(r.woke).toHaveLength(1);
  });
});

describe('a watch stored before this', () => {
  test('with no entry in the wake file it reads as the default limit, is not stopped, and counts from its next check', async () => {
    const r = await hitRig();
    expect(r.wakeState.now()).toBeUndefined();
    await r.step('ERROR boom');
    expect(r.woke).toHaveLength(1);
    const read = await r.wakes.read('F1', 1, r.time.clock.nowMs());
    expect(read.ok && read.facts.limit).toBe(DEFAULT_MAX_WAKES_PER_DAY);
    expect((await r.store.get('F1'))?.state).toBe('active');
  });

  test('its digest is unchanged by the default limit, so its approval still holds; a limit he changed is another digest', () => {
    const watch = spec();
    const base = { spec: watch, lead: 'fy-lead', folder: '/lead-folder', startedAt: T0, generation: 1 };
    expect(bindingDigest({ ...base, wakeLimit: undefined })).toBe(bindingDigest(base));
    expect(bindingDigest({ ...base, wakeLimit: DEFAULT_MAX_WAKES_PER_DAY })).toBe(bindingDigest(base));
    expect(bindingDigest({ ...base, wakeLimit: 48 })).not.toBe(bindingDigest(base));
    const facts = { ...base, task: 'F1', state: 'active', approvedDigest: bindingDigest(base) };
    expect(approvalHolds(facts)).toBe(true);
    // an approval stored before the binding existed (the spec alone) still holds
    expect(approvalHolds({ ...facts, approvedDigest: specDigest(watch) })).toBe(true);
    // a limit raised after the approval needs a new yes
    expect(approvalHolds({ ...facts, wakeLimit: 48 })).toBe(false);
  });

  test('the stored spec has no new key: a parsed spec holds exactly what the build before parses', () => {
    expect(Object.keys(spec()).sort()).toEqual(
      ['decisionApi', 'everySec', 'modelFilter', 'probe', 'rules', 'wake', 'window'].sort(),
    );
  });
});

describe('what the owner reads before the click', () => {
  test('the sentence says how often, until when, how many wakes a day, and "not known" without a real figure', () => {
    const watch = spec({ everySec: 300, window: { until: instantFromEpochMs(Date.UTC(2026, 11, 30, 20)) } });
    expect(costSentence(watch, ':aniya', 24, undefined)).toBe(
      'Checks every 5 minutes until 30 Dec. Wakes :aniya at most 24 times a day; cost per wake: not known.',
    );
    expect(costSentence(watch, ':aniya', 24, 0.4)).toContain('cost per wake: about $0.40.');
    expect(costSentence(watch, ':aniya', 24, Number.NaN)).toContain('not known');
    expect(costSentence(watch, ':aniya', 1, undefined)).toContain('at most 1 time a day');
  });

  test('every interval reads in its largest whole unit', () => {
    expect([30, 60, 300, 3600, 7200, 86400].map(everyPhrase)).toEqual([
      '30 seconds',
      '1 minute',
      '5 minutes',
      '1 hour',
      '2 hours',
      '1 day',
    ]);
  });
});

describe('the owner is told once, on his agenda', () => {
  const stop = { task: 'F12', generation: 2, limit: 24, lead: 'fy-lead' };

  test('one item under its own key, with the words to read and start it again; a repeat is the same item', async () => {
    const r = itemsRig();
    r.world.limitStops = [stop];
    await r.items.reconcile();
    await r.items.reconcile();
    expect(r.raised).toHaveLength(1);
    const { key, input } = r.raised[0] as { key: string; input: Record<string, unknown> };
    expect(key).toBe(limitAskKey('F12', 2));
    expect(loopsAskCardOf(key)).toBeUndefined();
    expect(limitKeyOf(key)).toEqual({ task: 'F12', generation: 2 });
    expect(input).toMatchObject({ kind: 'reply', about: { kind: 'task', ref: 'F12' }, raisedBy: 'daemon' });
    expect(String(input.context)).toContain('fy watch start F12');
    expect(String(input.context)).toContain('--max-wakes');
    expect(String(input.title)).not.toContain('fy ');
  });

  test('when the owner starts it again (another start), the item closes; nothing is raised for the new start', async () => {
    const r = itemsRig();
    r.world.limitStops = [stop];
    await r.items.reconcile();
    r.world.limitStops = [];
    await r.items.reconcile();
    expect(r.itemsList()[0]?.closed).toEqual({ reason: 'superseded' });
    expect(r.raised).toHaveLength(1);
  });
});
