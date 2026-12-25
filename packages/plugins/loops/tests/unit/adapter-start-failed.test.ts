/**
 * The FIRST answer of a launch that failed carries no `over` (only a later ask of the same request id hears it). The adapter asks Ferrets what the
 * request id holds: `failed` is exactly "recorded stopped, start_failed, no terminal held", and then the answer IS over, with the launch's own sentence.
 * Anything else, and a read that fails, is the refusal as it was.
 */
import { describe, expect, test } from 'bun:test';
import { err } from '@ferretry/std';
import { ferretsAdapter } from '../../daemon/lib/rounds/adapters.ts';

const request = {
  requestId: 'round:F12:1:builder',
  lead: 'fy-lead',
  folder: '/w',
  runtime: 'rt',
  title: 't',
  prompt: 'p',
};
const FAILED =
  "the ferret's assigned task was typed into its pane but its agent did not take it, so the ferret was stopped.";
const api = (error: Record<string, unknown>, reservationOf?: (id: string) => Promise<unknown>) =>
  ferretsAdapter({
    start: async () => ({ ok: false, error }),
    ...(reservationOf === undefined ? {} : { reservationOf }),
  } as never);

describe('the first answer of a launch that failed', () => {
  test('a reservation that says failed makes the answer over, with the launch’s own sentence', async () => {
    const asked: string[] = [];
    const answer = await api({ code: 'failed', reason: FAILED }, async id => {
      asked.push(id);
      return { requestId: id, ferret: 'f', state: 'failed' };
    }).start(request);
    expect(answer).toEqual(err({ over: true, sentence: FAILED, launch: FAILED }));
    expect(asked).toEqual(['round:F12:1:builder']);
  });
  test('any other state is the plain sentence: a launched, gone or reserved ferret is not a dead launch', async () => {
    for (const state of ['launched', 'gone', 'reserved'])
      expect(
        await api({ code: 'failed', reason: 'odd' }, async id => ({ requestId: id, ferret: 'f', state })).start(
          request,
        ),
      ).toEqual(err('odd'));
    expect(await api({ code: 'failed', reason: 'odd' }, async () => undefined).start(request)).toEqual(err('odd'));
  });
  test('a read that throws, or an api without the read, is the plain sentence as today', async () => {
    expect(
      await api({ code: 'failed', reason: 'odd' }, async () => {
        throw new Error('the reservations cannot be read');
      }).start(request),
    ).toEqual(err('odd'));
    expect(await api({ code: 'failed', reason: 'odd' }).start(request)).toEqual(err('odd'));
  });
  test('a loop’s start never names a machine: Ferrets refuses a plugin that does (port.ts), so a failed launch is always one of THIS machine', async () => {
    const sent: Record<string, unknown>[] = [];
    const adapter = ferretsAdapter({
      start: async (asked: Record<string, unknown>) => {
        sent.push(asked);
        return { ok: false, error: { code: 'failed', reason: FAILED } };
      },
      reservationOf: async (id: string) => ({ requestId: id, ferret: 'f', state: 'failed' }),
    } as never);
    await adapter.start(request);
    expect(sent).toHaveLength(1);
    expect(Object.keys(sent[0] as object)).not.toContain('machine');
    expect(Object.keys((sent[0] as { options: object }).options)).not.toContain('machine');
  });
  test('a certain refusal and an answer that is already over are told as they were, without a read', async () => {
    const never = async () => {
      throw new Error('must not be read');
    };
    expect(await api({ code: 'folder', reason: 'no folder' }, never).start(request)).toEqual(
      err({ certain: true, sentence: 'no folder' }),
    );
    expect(await api({ code: 'failed', reason: 'used up', over: true }, never).start(request)).toEqual(
      err({ over: true, sentence: 'used up' }),
    );
  });
});
