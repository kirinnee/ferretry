/** One Later for the page and the deck: only for the round that was seen, and a broken line is never a yes or a no. */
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

const world = (now: AgendaRound, post: () => unknown = () => ({})) => {
  const sent: unknown[] = [];
  const gave: unknown[][] = [];
  const runtime = {
    client: {
      call: async (route: string, init: { body?: unknown }) => {
        if (route.startsWith('GET ')) return now;
        sent.push(init.body);
        return post();
      },
    },
    answers: {
      give: async (...all: unknown[]) => {
        gave.push(all);
        return 'sent';
      },
    },
  } as unknown as AgendaRuntime;
  return { runtime, sent, gave };
};

const failing = (failure: unknown) => () => {
  throw failure;
};

describe('Later on an agenda round', () => {
  it('goes under the etag that was on screen the first time, so a round rewritten since is refused, not parked', async () => {
    const { runtime, sent } = world(roundOf('new', 'Something else.'));
    expect(await laterAct(runtime, 'd' as never, item, { round: roundOf('seen'), again: false }, UNTIL)).toBe('sent');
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

  it('is "maybe" when the line broke after it went out, and a refusal when the machine said no', async () => {
    const seen = { round: roundOf('seen'), again: false };
    const broken = world(roundOf('seen'), failing(new Error('the line broke')));
    expect(await laterAct(broken.runtime, 'd' as never, item, seen, UNTIL)).toBe('maybe');
    const refused = world(roundOf('seen'), failing({ status: 409, code: 'ask_changed', message: 'It changed.' }));
    const answer = laterAct(refused.runtime, 'd' as never, item, seen, UNTIL);
    expect(await answer.catch(failure => (failure as Error).message)).toBe('It changed.');
  });

  it('is undone by the owner’s own route, and a plain item is snoozed as before', async () => {
    const { runtime, gave } = world(roundOf('seen'));
    await laterAct(runtime, 'd' as never, item, { round: roundOf('seen'), again: true }, null);
    await laterAct(runtime, 'd' as never, item, undefined, UNTIL);
    expect(gave.map(each => [(each[2] as { action: string }).action, each[3]])).toEqual([
      ['unsnooze', true],
      ['snooze', false],
    ]);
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
