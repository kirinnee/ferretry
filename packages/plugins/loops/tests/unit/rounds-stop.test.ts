/** `fy round stop`: the lead or the owner ends a loop; nobody else does, and an end that stands is not written over. */
import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { rig } from '../support/rounds-rig.ts';

const LEAD = { kind: 'ferret' as const, ferret: 'fy-lead' };
const refusal = async (work: Promise<unknown>): Promise<ApiError> => {
  const said = await work.then(
    () => undefined,
    (error: unknown) => error,
  );
  if (!(said instanceof ApiError)) throw new Error('it was not refused');
  return said;
};

describe('fy round stop', () => {
  test('the lead stops it with a reason, and a second stop changes nothing', async () => {
    const r = await rig();

    expect(await r.service().stop(LEAD, '&F12', { reason: 'I build it myself' })).toMatchObject({
      state: 'stopped',
      reason: 'I build it myself',
    });

    expect((await r.service().stop(LEAD, 'F12', { reason: 'again' })).reason).toBe('I build it myself');
  });

  test('the owner stops it without a word, and the run says who did', async () => {
    const r = await rig();

    const row = await r.service().stop({ kind: 'owner' }, 'F12', {});

    expect(row.state).toBe('stopped');
    expect(row.reason).toStartWith('stopped by ');
  });

  test('another ferret is refused and the loop goes on; a task without a loop is said to have none', async () => {
    const r = await rig();

    expect((await refusal(r.service().stop({ kind: 'ferret', ferret: 'fy-other' }, 'F12', {}))).status).toBe(403);
    expect((await refusal(r.service().stop(LEAD, 'F99', {}))).status).toBe(404);

    expect((await r.run())?.state).toBe('active');
  });
});
