/**
 * k and q of the money-limit review: a refused start is told once and tried on; only a refusal that waiting never clears is missed after
 * two observed minutes (every role: a harness being updated is "not installed" for a moment), anything else after 45 minutes; a start text that is missing ends the rounds at once; and the real adapter hands
 * the code of Ferrets' refusal (and its `over`) on to the runner.
 */
import { describe, expect, test } from 'bun:test';
import { ROUND_TIMES } from '../../contract/round-run.ts';
import { ferretsAdapter } from '../../daemon/lib/rounds/adapters.ts';
import { rig, type Rig } from '../support/rounds-rig.ts';

const toLead = (r: Rig): string[] => r.fakes.sent.filter(each => each.ferret === 'fy-lead').map(each => each.message);
const couldNotStart = (r: Rig): string[] => toLead(r).filter(message => message.includes('could not start'));

describe('k: a refusal that waiting never clears is missed after two observed minutes', () => {
  test('the harness is gone: told once, the round is missed', async () => {
    const r = await rig();
    r.fakes.startRefusal = { certain: true, sentence: 'no harness codex is installed on this machine' };
    await r.ticks(2);
    expect((await r.round())?.missed).toBeFalsy();
    for (let looks = 0; looks < 5; looks++) {
      r.fakes.advance(15_000);
      await r.ticks(1);
    }
    // 75 observed seconds: still not (a harness that is being updated is "not installed" for a moment)
    expect((await r.round())?.missed).toBeFalsy();
    for (let looks = 0; looks < 5; looks++) {
      r.fakes.advance(15_000);
      await r.ticks(1);
    }
    expect((await r.round(1))?.missed).toBe(true);
    expect(couldNotStart(r).filter(message => message.includes('Round 1'))).toHaveLength(1);
  });
});

describe('k: the two minutes of a certain refusal begin with its own first look', () => {
  test('three minutes of a login away, then ONE look of "no harness": not missed; two more minutes of it: missed', async () => {
    const r = await rig();
    r.fakes.startRefusal = 'the login is not available';
    await r.ticks(2);
    for (let looks = 0; looks < 12; looks++) {
      r.fakes.advance(15_000);
      await r.ticks(1);
    }
    r.fakes.startRefusal = { certain: true, sentence: 'no harness codex is installed on this machine' };
    r.fakes.advance(15_000);
    await r.ticks(1);
    expect((await r.round(1))?.missed).toBeFalsy();
    for (let looks = 0; looks < 10; looks++) {
      r.fakes.advance(15_000);
      await r.ticks(1);
    }
    expect((await r.round(1))?.missed).toBe(true);
  });
});

describe('k: any other refusal is told once, tried on, and missed only after 45 minutes', () => {
  test('a login away for two minutes: nothing is missed, the start goes on when it is back', async () => {
    const r = await rig();
    r.fakes.startRefusal = 'the login is not available';
    await r.ticks(2);
    await r.ticks(8); // two minutes of looks
    expect((await r.round())?.missed).toBeFalsy();
    r.fakes.startRefusal = undefined;
    await r.ticks(2);
    expect(r.fakes.started.length).toBeGreaterThan(0);
    expect((await r.round())?.missed).toBeFalsy();
    expect(couldNotStart(r)).toHaveLength(1);
  });

  test('refused for 45 observed minutes (looks of at most 30 s): the round is missed', async () => {
    const r = await rig();
    r.fakes.startRefusal = 'the login is not available';
    await r.ticks(2);
    for (let looks = 0; looks < ROUND_TIMES.reviewMs / 30_000 + 2; looks++) {
      r.fakes.advance(30_000);
      await r.ticks(1);
    }
    expect((await r.round(1))?.missed).toBe(true);
  });

  test('a sleeping computer (one look an hour later) does not miss the round at once', async () => {
    const r = await rig();
    r.fakes.startRefusal = 'the login is not available';
    await r.ticks(2);
    r.fakes.advance(2 * 60 * 60_000);
    await r.ticks(2);
    expect((await r.round())?.missed).toBeFalsy();
  });
});

describe('k: a start text that is missing ends the rounds, told to the lead', () => {
  test('nothing is left waiting for ever', async () => {
    const r = await rig();
    r.fakes.startRefusal = 'the login is not available'; // the intent is saved, then launched again from the ledger
    await r.ticks(2);
    (r.ledger as { promptOf: unknown }).promptOf = async () => undefined;
    await r.ticks(4);
    expect(toLead(r).some(message => message.includes('start text is missing'))).toBe(true);
    const row = await r.run();
    expect((await r.runs.get(row?.task ?? ''))?.state).not.toBe('active');
  });
});

describe('q: through the REAL adapter, the code of Ferrets’ refusal and its `over` reach the runner', () => {
  const request = { requestId: 'r', lead: 'fy-lead', folder: '/w', runtime: 'rt', title: 't', prompt: 'p' };
  const failing = (error: Record<string, unknown>) =>
    ferretsAdapter({ start: async () => ({ ok: false, error }) } as never, () => 0);

  test('failed + over = over', async () => {
    expect(await failing({ code: 'failed', reason: 'it never ran', over: true }).start(request)).toEqual({
      ok: false,
      error: { over: true, sentence: 'it never ran' },
    });
  });

  test('a certain code is certain; the others (and an unknown code) keep their code', async () => {
    for (const code of [
      'harness_not_installed',
      'harness_no_member',
      'unservable_model',
      'folder',
      'state_home',
      'state_home_unresolved',
    ])
      expect(await failing({ code, reason: 'no' }).start(request), code).toEqual({
        ok: false,
        error: { certain: true, sentence: 'no' },
      });
    for (const code of ['login_unavailable', 'runner_unavailable', 'harness_unavailable', 'refused', 'a_new_code'])
      expect(await failing({ code, reason: 'later' }).start(request), code).toEqual({
        ok: false,
        error: { code, sentence: 'later' },
      });
  });
});
