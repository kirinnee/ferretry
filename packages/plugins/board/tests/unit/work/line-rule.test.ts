import { describe, expect, test } from 'bun:test';
import { type LineFacts, lineRule, yesWakes } from '../../../daemon/lib/work/line-rule.ts';

const AT = '2026-12-20T10:00:00.000Z';
const by = (actor: object) => ({ kind: 'read', causes: [{ at: AT, act: 'stop', actor, bootId: 'b1' }] }) as never;
const ENDED = { ended: 'completed', causes: by({ kind: 'ferret', id: 'lanie-1' }) } as const;
const WARDEN = { ended: 'stopped', causes: by({ kind: 'warden' }) } as const;
const facts = (over: Partial<LineFacts>): LineFacts => ({
  verb: 'approve',
  nothingToDo: false,
  waits: false,
  lead: ENDED,
  newest: true,
  ...over,
});
const OWN = { ended: 'stopped', causes: by({ kind: 'owner' }) } as const;
const CLOSED = { ended: 'closed', causes: { kind: 'absent' } } as const;
const UNKNOWN = { ended: 'stopped', causes: { kind: 'unavailable' } } as const;
const GONE = { ended: 'gone', causes: { kind: 'absent' } } as const;

describe('may the board tell a ferret what the owner decided', () => {
  test('one that runs is told everything', () => {
    for (const verb of ['approve', 'change', 'park'] as const)
      for (const nothingToDo of [true, false])
        expect(lineRule(facts({ verb, nothingToDo, lead: 'running' }))).toEqual({ do: 'tell' });
  });

  test('a yes and a change start one that ended by itself, that the owner stopped, or that was closed in its terminal', () => {
    for (const lead of [ENDED, OWN, CLOSED])
      for (const verb of ['approve', 'change'] as const)
        expect(lineRule(facts({ verb, lead }))).toEqual({ do: 'tell' });
  });

  test('"not now" starts nobody: it waits in silence until its ferret runs, and is a note where that one is gone', () => {
    for (const lead of [ENDED, OWN, WARDEN, UNKNOWN, 'unread'] as const)
      expect(lineRule(facts({ verb: 'park', lead }))).toEqual({ do: 'hold' });
    expect(lineRule(facts({ verb: 'park', lead: GONE }))).toEqual({ do: 'note' });
    expect(lineRule(facts({ verb: 'park', nothingToDo: true }))).toEqual({ do: 'note' });
  });

  test('a yes that leaves its ferret nothing to do starts nobody; changes are its own to make, whoever starts the work', () => {
    for (const lead of [ENDED, OWN, WARDEN, GONE, 'unread'] as const)
      expect(lineRule(facts({ nothingToDo: true, lead }))).toEqual({ do: 'note' });
    expect(lineRule(facts({ verb: 'change', nothingToDo: true }))).toEqual({ do: 'tell' });
  });

  test('one that the Warden stopped, or nobody can tell who, is started by no answer: the owner is asked under the time of that stop', () => {
    for (const verb of ['approve', 'change'] as const) {
      expect(lineRule(facts({ verb, lead: WARDEN }))).toMatchObject({ do: 'hold', stop: { code: 'warden', at: AT } });
      expect(lineRule(facts({ verb, lead: UNKNOWN }))).toMatchObject({ do: 'hold', stop: { code: 'unknown-stop' } });
    }
    expect(lineRule(facts({ lead: GONE }))).toMatchObject({ do: 'hold', stop: { code: 'gone' } });
  });

  test('a yes to a task that waits on another one starts nobody yet and asks nothing; a change does not wait for that', () => {
    for (const lead of [ENDED, OWN, WARDEN, UNKNOWN] as const)
      expect(lineRule(facts({ waits: true, lead }))).toEqual({ do: 'hold' });
    expect(lineRule(facts({ waits: true, lead: 'running' }))).toEqual({ do: 'tell' });
    expect(lineRule(facts({ waits: true, lead: GONE }))).toMatchObject({ do: 'hold', stop: { code: 'gone' } });
    expect(lineRule(facts({ waits: true, verb: 'change', lead: OWN }))).toEqual({ do: 'tell' });
    expect(lineRule(facts({ waits: true, nothingToDo: true }))).toEqual({ do: 'note' });
  });

  test('a stop that came after the answer is the newer word, also a terminal closed by hand; one before it is taken back', () => {
    const BEFORE = '2026-12-20T09:00:00.000Z';
    const AFTER = '2026-12-20T11:00:00.000Z';
    const SHUT = { ...CLOSED, endedAt: AT };
    for (const verb of ['approve', 'change'] as const)
      for (const [lead, code] of [
        [OWN, 'your-stop'],
        [SHUT, 'closed'],
      ] as const) {
        for (const answeredAt of [AFTER, AT])
          expect(lineRule(facts({ verb, lead, answeredAt }))).toEqual({ do: 'tell' });
        expect(lineRule(facts({ verb, lead, answeredAt: BEFORE }))).toMatchObject({ do: 'hold', stop: { code } });
      }
    // A closed terminal without a time cannot be compared, and one that ended by itself was stopped by nobody.
    expect(lineRule(facts({ lead: CLOSED, answeredAt: AFTER }))).toMatchObject({
      do: 'hold',
      stop: { code: 'closed' },
    });
    expect(lineRule(facts({ answeredAt: BEFORE }))).toEqual({ do: 'tell' });
  });

  test('an answer that is no more the newest word starts none that the owner stopped, only one that ended by itself', () => {
    expect(lineRule(facts({ lead: OWN, newest: false }))).toMatchObject({
      do: 'hold',
      stop: { code: 'your-stop', at: AT },
    });
    expect(lineRule(facts({ lead: CLOSED, newest: false }))).toMatchObject({ do: 'hold', stop: { code: 'closed' } });
    expect(lineRule(facts({ newest: false }))).toEqual({ do: 'tell' });
  });

  test('a page promises a start by the yes only where the yes makes one', () => {
    expect([ENDED, OWN, CLOSED].map(yesWakes)).toEqual([true, true, true]);
    expect(([WARDEN, UNKNOWN, GONE, 'unread', 'running'] as const).map(lead => yesWakes(lead))).toEqual([
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  test('whether it runs cannot be read: the line waits, and nobody is asked for that', () => {
    expect(lineRule(facts({ lead: 'unread' }))).toEqual({ do: 'hold' });
  });
});
