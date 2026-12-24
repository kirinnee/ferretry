import { describe, expect, test } from 'bun:test';
import { type LineFacts, lineRule } from '../../../daemon/lib/work/line-rule.ts';

const AT = '2026-12-20T10:00:00.000Z';
const by = (actor: object) => ({ kind: 'read', causes: [{ at: AT, act: 'stop', actor, bootId: 'b1' }] }) as never;
const ENDED = { ended: 'completed', causes: by({ kind: 'ferret', id: 'lanie-1' }) } as const;
const WARDEN = { ended: 'stopped', causes: by({ kind: 'warden' }) } as const;
const facts = (over: Partial<LineFacts>): LineFacts => ({
  verb: 'approve',
  goesOn: 'lead',
  wakes: true,
  lead: ENDED,
  ...over,
});

describe('may the board tell a ferret what the owner decided', () => {
  test('one that runs is told everything, from any device', () => {
    for (const verb of ['approve', 'change', 'park'] as const)
      for (const goesOn of ['lead', 'board', 'held'] as const)
        for (const wakes of [true, false])
          expect(lineRule(facts({ verb, goesOn, wakes, lead: 'running' }))).toEqual({ do: 'tell' });
  });

  test('one that ended by itself is started only by an answer that means work, from a device that may', () => {
    for (const verb of ['approve', 'change'] as const) {
      expect(lineRule(facts({ verb }))).toEqual({ do: 'tell' });
      expect(lineRule(facts({ verb, wakes: false }))).toMatchObject({ do: 'hold', trouble: { code: 'device' } });
    }
    expect(lineRule(facts({ verb: 'park' }))).toEqual({ do: 'note' });
    expect(lineRule(facts({ goesOn: 'board' }))).toEqual({ do: 'nothing' });
    // changes are the ferret's to make, whoever starts the rounds
    expect(lineRule(facts({ verb: 'change', goesOn: 'board' }))).toEqual({ do: 'tell' });
  });

  test('one that was stopped is started by no answer, and the owner is asked under the time of that stop', () => {
    for (const verb of ['approve', 'change'] as const)
      for (const wakes of [true, false])
        expect(lineRule(facts({ verb, wakes, lead: WARDEN }))).toMatchObject({
          do: 'hold',
          trouble: { code: 'warden', at: AT },
        });
    expect(lineRule(facts({ verb: 'park', lead: WARDEN }))).toEqual({ do: 'note' });
    expect(lineRule(facts({ goesOn: 'board', lead: WARDEN }))).toEqual({ do: 'nothing' });
  });

  test('whether it runs cannot be read: the line waits, and nobody is asked for that', () => {
    expect(lineRule(facts({ lead: 'unread' }))).toEqual({ do: 'hold' });
    expect(lineRule(facts({ lead: 'unread', verb: 'park' }))).toEqual({ do: 'note' });
  });
});
