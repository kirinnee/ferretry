import { describe, expect, test } from 'bun:test';
import type { FerretEndCause } from '@ferretry/core-ferrets/contract';
import { endedAs, type StoppedLead, stopOf } from '../../../daemon/lib/work/lead-stop.ts';

type Causes = Extract<StoppedLead['causes'], { readonly kind: 'read' }>;
const AT = '2026-12-20T10:00:00.000Z';
const fact = (act: 'start' | 'stop' | 'revive', actor: object, at = AT) =>
  ({ at, act, actor, bootId: 'b1' }) as Causes['causes'][number];
const read = (...causes: Causes['causes'][number][]): Causes => ({ kind: 'read', causes });
const STARTED = fact('start', { kind: 'owner' });
const OWN_END = fact('stop', { kind: 'ferret', id: 'lanie-1' });
const OWNER_STOP = fact('stop', { kind: 'owner' });

describe('who stopped a ferret, as far as an answer of the owner’s needs to know', () => {
  test('one that ended by itself, crashed, or was tidied away may be started by an answer', () => {
    expect(stopOf({ ended: 'completed', causes: read(STARTED, OWN_END) })).toBeUndefined();
    for (const ended of ['completed', 'crashed', 'signed-out'] as const)
      for (const causes of [read(STARTED), { kind: 'absent' } as const])
        expect(stopOf({ ended, causes })).toBeUndefined();
    for (const actor of [
      { kind: 'ferret', id: 'other-1' },
      { kind: 'reboot' },
      ...['board', 'loops', 'usage'].map(id => ({ kind: 'plugin', id })),
    ])
      expect(stopOf({ ended: 'stopped', causes: read(STARTED, fact('stop', actor)) })).toBeUndefined();
  });

  test('stopped by the owner, the Warden or a stranger: a stop, with its time', () => {
    for (const [actor, code] of [
      [{ kind: 'owner' }, 'your-stop'],
      [{ kind: 'warden' }, 'warden'],
      [{ kind: 'plugin', id: 'relocate' }, 'plugin'],
    ] as const)
      expect(stopOf({ ended: 'stopped', causes: read(STARTED, fact('stop', actor)) })).toMatchObject({ code, at: AT });
  });

  test('the owner’s stop holds whatever came after it, until they start it themselves', () => {
    expect(stopOf({ ended: 'stopped', causes: read(OWNER_STOP, OWN_END) })).toMatchObject({ code: 'your-stop' });
    const revived = read(OWNER_STOP, fact('revive', { kind: 'owner' }), OWN_END);
    expect(stopOf({ ended: 'completed', causes: revived })).toBeUndefined();
  });

  test('in doubt who stopped it, it is read as the owner', () => {
    const doubts: readonly StoppedLead[] = [
      { ended: 'completed', causes: { kind: 'unavailable' } },
      { ended: 'completed', causes: { kind: 'damaged', causes: [STARTED, OWN_END], unreadable: 1 } },
      { ended: 'stopped', causes: { kind: 'absent' } },
      { ended: 'stopped', causes: read(STARTED) },
      { ended: 'unknown', causes: read(STARTED) },
      { ended: 'stopped', causes: read() },
    ];
    for (const each of doubts) expect(stopOf(each)).toMatchObject({ code: 'unknown-stop' });
    expect(stopOf({ ended: 'closed', causes: read(STARTED) })).toMatchObject({ code: 'closed' });
  });

  test('a terminal closed by hand is named by the start before it and says when it was closed', () => {
    const endedAt = '2026-12-20T12:00:00.000Z';
    expect(stopOf({ ended: 'closed', causes: read(STARTED), endedAt })).toMatchObject({ at: AT, closedAt: endedAt });
    expect(stopOf({ ended: 'stopped', causes: read(OWNER_STOP), endedAt })).toMatchObject({
      code: 'your-stop',
      at: AT,
    });
  });

  test('every way a ferret can end has a word', () => {
    const ways: Record<FerretEndCause['kind'], StoppedLead['ended']> = {
      completed: 'completed',
      stopped: 'stopped',
      clean_exit: 'closed',
      login_ended: 'signed-out',
      tmux_crashed: 'crashed',
      terminal_gone: 'crashed',
      signal: 'crashed',
      agent_crashed: 'crashed',
      start_failed: 'crashed',
    };
    for (const [kind, ended] of Object.entries(ways)) expect(endedAs(kind as FerretEndCause['kind'])).toBe(ended);
    expect(endedAs(undefined)).toBe('unknown');
  });
});
