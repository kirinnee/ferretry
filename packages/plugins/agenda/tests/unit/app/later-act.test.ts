/** One Later for the page and the deck: only for the round that was seen, through the same outbox as every answer. */
import { describe, expect, it } from 'bun:test';
import { mayHaveArrived } from '../../../app/lib/agenda-call.ts';
import type { AgendaRound } from '../../../app/lib/agenda-round.ts';
import type { AgendaRuntime } from '../../../app/lib/agenda-runtime.ts';
import { laterAct } from '../../../app/lib/later-act.ts';

const UNTIL = '2099-01-01T09:00:00.000Z';
const item = { id: 'A9', from: 'ferret-1', about: { kind: 'machine' } } as never;
const roundOf = (etag: string, premise = 'The spec is ready.'): AgendaRound =>
  ({
    id: 'A9',
    etag,
    state: 'open',
    action: { type: 'got-it' },
    agenda: { premise, context: '', whereWeAre: '', links: {}, rounds: [{ action: { type: 'got-it' } }] },
  }) as never;

const world = (now: AgendaRound) => {
  const sent: unknown[] = [];
  const gave: unknown[][] = [];
  const kept: unknown[] = [];
  const runtime = {
    client: {
      call: async () => now,
    },
    answers: {
      post: async (_daemon: unknown, _item: unknown, request: { body: unknown }) => {
        kept.push(request.body);
        return { kept: true, outcome: Promise.resolve('sent') };
      },
      reply: async (_daemon: unknown, _item: unknown, round: { etag: string }, reply: unknown) => {
        sent.push({ etag: round.etag, reply });
        return { kept: true, outcome: Promise.resolve('sent') };
      },
      give: async (...all: unknown[]) => {
        gave.push(all);
        return 'sent';
      },
    },
  } as unknown as AgendaRuntime;
  return { runtime, sent, gave, kept };
};

describe('Later on an agenda round', () => {
  it('goes under the etag that was on screen the first time, so a round rewritten since is refused, not parked', async () => {
    const { runtime, sent } = world(roundOf('new', 'Something else.'));
    expect(await laterAct(runtime, 'd' as never, item, { round: roundOf('seen'), again: false }, UNTIL)).toMatchObject({
      kept: true,
    });
    expect(sent).toEqual([{ etag: 'seen', reply: { type: 'later', until: UNTIL } }]);
  });

  it('is changed under the etag read again, only while the words and rounds are the ones that were seen', async () => {
    const same = world(roundOf('moved'));
    await laterAct(same.runtime, 'd' as never, item, { round: roundOf('seen'), again: true }, UNTIL);
    expect(same.sent).toEqual([{ etag: 'moved', reply: { type: 'later', until: UNTIL } }]);

    const other = world(roundOf('moved', 'Something else.'));
    const change = laterAct(other.runtime, 'd' as never, item, { round: roundOf('seen'), again: true }, UNTIL);
    expect(await change.catch(failure => String(failure))).toContain('rewritten');
    expect(other.sent).toEqual([]);

    const titled = world({ ...roundOf('moved'), agenda: { ...roundOf('moved').agenda, title: 'New title' } } as never);
    const renamed = laterAct(titled.runtime, 'd' as never, item, { round: roundOf('seen'), again: true }, UNTIL);
    expect(await renamed.catch(failure => String(failure))).toContain('rewritten');
  });

  it('is undone by the owner’s own route, and a plain item is snoozed as before', async () => {
    const { runtime, gave, kept } = world(roundOf('seen'));
    await laterAct(runtime, 'd' as never, item, { round: roundOf('seen'), again: true }, null);
    await laterAct(runtime, 'd' as never, item, undefined, UNTIL);
    expect(gave.map(each => [(each[2] as { action: string }).action, each[3]])).toEqual([['unsnooze', true]]);
    expect(kept).toEqual([{ action: 'snooze', id: 'A9', until: UNTIL }]);
  });
});

describe('a write that failed', () => {
  it('may have happened when no answer came, the machine failed, or it says it cannot tell', () => {
    for (const failure of [new Error('x'), { status: 0 }, { status: 502 }, { status: 409, code: 'outcome_unknown' }])
      expect(mayHaveArrived(failure)).toBe(true);
    for (const failure of [{ status: 409, code: 'ask_changed' }, { status: 403 }, { status: 429 }])
      expect(mayHaveArrived(failure)).toBe(false);
  });
});
