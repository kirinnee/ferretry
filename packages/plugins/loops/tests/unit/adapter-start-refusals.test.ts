/** How the ferrets adapter says a refused start to the runner: over the limit, certain (waiting never clears it), or a plain sentence. */
import { describe, expect, test } from 'bun:test';
import { err } from '@ferretry/std';
import { ferretsAdapter } from '../../daemon/lib/rounds/adapters.ts';

const request = { requestId: 'r', lead: 'fy-lead', folder: '/w', runtime: 'rt', title: 't', prompt: 'p' };
const refusing = (error: Record<string, unknown>) =>
  ferretsAdapter({ start: async () => ({ ok: false, error }) } as never);

describe('a refused start', () => {
  test('one refused as over a limit is told as over, with the sentence', async () => {
    const answer = await refusing({ code: 'failed', reason: 'the day is over', over: true }).start(request);
    expect(answer).toEqual(err({ over: true, sentence: 'the day is over' }));
  });
  test('one refused with a code that waiting never clears is told as certain', async () => {
    for (const code of [
      'harness_not_installed',
      'harness_no_member',
      'unservable_model',
      'folder',
      'state_home',
      'state_home_unresolved',
    ]) {
      const answer = await refusing({ code, reason: `no way: ${code}` }).start(request);
      expect(answer).toEqual(err({ certain: true, sentence: `no way: ${code}` }));
    }
  });
  test('control: any other code (or an unknown one) is the plain sentence, and over: false is not over', async () => {
    expect(await refusing({ code: 'busy', reason: 'try later' }).start(request)).toEqual(err('try later'));
    expect(await refusing({ code: 'a_code_from_a_newer_build', reason: 'odd' }).start(request)).toEqual(err('odd'));
    expect(await refusing({ code: 'busy', reason: 'not over', over: false }).start(request)).toEqual(err('not over'));
  });
});
