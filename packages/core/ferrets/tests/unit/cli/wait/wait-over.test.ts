import { describe, expect, test } from 'bun:test';
import type { FerretResultRead, FerretSummary, WaitedAnswer } from '../../../../contract/index.ts';
import { WaitController, type WaitPorts } from '../../../../cli/lib/wait/controller.ts';
import { renderWaitOutcome, waitExitCode } from '../../../../cli/lib/wait/decide.ts';
import { sessionView } from '../session/session-fixtures.ts';

/** `fy wait` and "a helper's turn ended without done": the lease every poll renews, and the one new ending (exit 4). */

const FINISHED = '2026-11-06T09:00:00.000Z' as FerretSummary['finishedAt'];
const at = (overrides: Partial<FerretSummary>) => sessionView({ id: 'lead', name: 'sam', ...overrides });
const NOT_OVER: WaitedAnswer = { asked: false, over: null };
const OVER: WaitedAnswer = {
  asked: true,
  over: { since: '2026-11-06T09:00:00.000Z' as never, lastWords: 'Tests are green.\nPR is open.' },
};
const WORDS: FerretResultRead = { id: 'lead' as never, state: 'stopped', finished: true, summary: 'Fixed it.' };

/** `answers`: what each `waited` call gives, in order (the last repeats); an Error is thrown. `withWaited: false` is a fy without the read. */
function world(script: readonly FerretSummary[], answers: readonly (WaitedAnswer | Error)[] = []) {
  let time = 0;
  let index = 0;
  let asked = 0;
  const leases: { reference: string; seconds: number }[] = [];
  const out: string[] = [];
  const err: string[] = [];
  let code = -1;
  const ports: WaitPorts = {
    events: async () => [],
    get: async () => script[Math.min(index++, script.length - 1)] as FerretSummary,
    result: async () => WORDS,
    markerExists: async () => false,
    startDeadline: () => ({ signal: new AbortController().signal, cancel: () => undefined }),
    nowMs: () => time,
    sleep: async ms => {
      time += ms;
    },
    transport: () => undefined,
    waited: async (reference: string, seconds: number) => {
      leases.push({ reference, seconds });
      const next = answers[Math.min(asked++, answers.length - 1)] ?? NOT_OVER;
      if (next instanceof Error) throw next;
      return next;
    },
  };
  const controller = new WaitController(
    ports,
    { success: t => out.push(t), error: t => err.push(t), setExitCode: c => (code = c) },
    'fy',
  );
  return { controller, leases, out, err, code: () => code };
}

describe('a helper whose turn ended without done', () => {
  test('V-over the wait renews its lease on every poll and ends with exit 4, the last words and two next commands', async () => {
    const w = world([at({ state: 'idle' }), at({ state: 'idle' }), at({ state: 'idle' })], [NOT_OVER, NOT_OVER, OVER]);
    await w.controller.wait('lead', {});
    expect(w.code()).toBe(4);
    expect(w.leases).toEqual([
      { reference: 'lead', seconds: 20 },
      { reference: 'lead', seconds: 20 },
      { reference: 'lead', seconds: 20 },
    ]);
    expect(w.out).toEqual(['lead is idle']);
    expect(w.err.at(-3)).toBe('fy wait: sam’s turn ended without done. Its last words: Tests are green.\nPR is open.');
    expect(w.err.at(-2)).toBe('fy wait: tell it something: fy send lead "<message>"');
    expect(w.err.at(-1)).toBe('fy wait: stop it: fy stop lead');
  });

  test('V-over without last words (none in its transcript) the wait names the command that shows its chat', async () => {
    const w = world([at({ state: 'idle' })], [{ asked: true, over: { since: '2026-11-06T09:00:00.000Z' as never } }]);
    await w.controller.wait('lead', {});
    expect(w.code()).toBe(4);
    expect(w.err.at(-4)).toBe('fy wait: sam’s turn ended without done.');
    expect(w.err.at(-3)).toBe('fy wait: read its chat: fy transcript lead --tail');
  });

  test('V-over without last words the sentence stops at "without done"', () => {
    expect(renderWaitOutcome({ kind: 'over', name: 'sam' })).toBe('sam’s turn ended without done.');
    expect(waitExitCode({ kind: 'over', name: 'sam' })).toBe(4);
  });

  test('V-over a word of "not over" lets the wait go on until the ferret says done (exit 0)', async () => {
    const w = world([at({ state: 'idle' }), at({ state: 'stopped', finishedAt: FINISHED })], [NOT_OVER]);
    await w.controller.wait('lead', {});
    expect(w.code()).toBe(0);
    expect(w.out).toEqual(['lead is stopped\n\nFixed it.']);
  });

  test('V-over a ferret that already ended or said done is never asked about', async () => {
    const w = world([at({ state: 'stopped', finishedAt: FINISHED })], [OVER]);
    await w.controller.wait('lead', {});
    expect(w.code()).toBe(0);
    expect(w.leases).toEqual([]);
  });

  test('V-over any other failure of the read is passed over once and asked again at the next poll', async () => {
    const w = world(
      [at({ state: 'idle' }), at({ state: 'idle' }), at({ state: 'idle' })],
      [Object.assign(new Error('busy'), { status: 503 }), OVER],
    );
    await w.controller.wait('lead', {});
    expect(w.code()).toBe(4);
    expect(w.leases).toHaveLength(2);
  });
});
