import { describe, expect, test } from 'bun:test';
import { EMPTY_AUTO_MOVE_MEMORY, type AutoMoveSubject } from '../../daemon/lib/auto-move.ts';
import { readMoveLaunch, retryLater, retryPending } from '../../daemon/lib/move-retry.ts';
import { DEFAULT_WARDEN_CONFIG } from '../../daemon/lib/protocol.ts';
import { moveEffortRefusal } from '../../daemon/lib/move-effort.ts';
import { runtime } from '../support/pack.ts';

const subject: AutoMoveSubject = {
  id: 'f1',
  agent: 'source',
  harness: 'claude',
  mode: 'auto',
  trigger: 'rate_limited',
};

describe('retrying launch reads without losing the lead report', () => {
  test('retries an undurable telling, then persists the receipt and stops telling', async () => {
    let attempts = 0;
    let memory = EMPTY_AUTO_MOVE_MEMORY;
    const ports = {
      launchOf: async () => {
        throw new Error('state unreadable');
      },
      lead: async () => {
        if (++attempts === 1) throw new Error('ledger unreadable');
        return attempts === 2 ? ('unsent' as const) : ('pending' as const);
      },
    };
    for (let look = 0; look < 7; ++look) memory = (await readMoveLaunch(ports, subject, memory, look)).memory;
    expect(attempts).toBe(3);
    expect(memory.sessions.f1?.launchReadHold).toMatchObject({ looks: 3, told: true, since: 0 });
    const recovered = await readMoveLaunch({ launchOf: async () => ({ model: 'm' }) }, subject, memory, 8);
    expect(recovered.launch).toEqual({ model: 'm' });
    expect(recovered.memory.sessions.f1?.launchReadHold).toBeUndefined();
  });

  test('a new source gets a new read episode, and an absent teller remains retryable', async () => {
    const ports = { launchOf: async () => undefined };
    let memory = (await readMoveLaunch(ports, subject, EMPTY_AUTO_MOVE_MEMORY, 1)).memory;
    memory = (await readMoveLaunch(ports, { ...subject, agent: 'other' }, memory, 2)).memory;
    expect(memory.sessions.f1?.launchReadHold).toMatchObject({ looks: 1, since: 2, told: false });
    memory = retryLater(memory, subject, 0, DEFAULT_WARDEN_CONFIG);
    expect(retryPending(memory, subject, 1)).toBe(true);
    expect(retryPending(memory, { ...subject, agent: 'other' }, 1)).toBe(false);
  });
});

test('a login with no catalog effort information follows core’s carry rule', () => {
  expect(moveEffortRefusal(runtime('target'), 'exact-model', 'high')).toBeUndefined();
  expect(moveEffortRefusal(runtime('target'), 'unlisted-model', 'high')).toBeUndefined();
});
