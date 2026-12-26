/**
 * A MADE-UP FULL HOME: the (1) before notices counted and after, by who raised them. The keys are the raisers' real ones and the stand-in store keeps
 * the real rules; how many of each stand open at once is a guess at a bad evening with 25 ferrets.
 */

import { describe, expect, it } from 'bun:test';
import { oneOffHash, type RaiseInput, toldKey } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { InstantSchema } from '@ferretry/std';
import type { AskRow, NoticesFile } from '../../../contract/index.ts';
import { needsYouCount } from '../../../app/lib/group-asks.ts';
import { Notices } from '../../../daemon/lib/notices.ts';

const about = (ref: string): Partial<RaiseInput> => ({ about: { kind: 'ferret', ref } });
const range = (count: number): readonly number[] => Array.from({ length: count }, (_, at) => at + 1);

/** Who raises, under which key, and what it is about. */
const HOME: readonly { readonly by: string; readonly at: string; readonly over?: Partial<RaiseInput> }[] = [
  // The Warden about the machine: one of each kind.
  ...[
    'settings-unread',
    'sweep-stuck',
    'sweep-silent',
    'pressure:e1',
    'input-stuck',
    'inbox-stuck',
    'left-down:reboot',
    'auto-move-failed',
    'hooks-trust:work:2026-12-26',
    'hooks-trust:play:2026-12-26',
  ].map(kind => ({ by: 'warden', at: `warden:${kind}` })),
  // The Warden about single ferrets: one per ferret and cause.
  ...range(8).map(n => ({ by: 'warden', at: `f.f${String(n)}.warden:ask:idle`, over: about(`f${String(n)}`) })),
  { by: 'warden', at: 'f.f9.warden-revive-cap', over: about('f9') },
  { by: 'warden', at: `w-${oneOffHash('a long key')}`, over: about('f10') },
  // The Warden's that only tell.
  ...['outage', 'machine-reading', 'daily-line:2026-12-26'].map(kind => ({ by: 'warden', at: `warden:${kind}` })),
  // Money and logins.
  { by: 'usage', at: 'budget:work:daily:2026-12-26:h500' },
  { by: 'usage', at: 'budget:play:weekly:2026-12-26:h500' },
  { by: 'logins', at: 'logins.limit:work' },
  { by: 'logins', at: 'logins.token-ends:play' },
  // Ferrets: five that wait for a Got it, four sent with --no-ack, and three words about rules.
  ...range(5).map(n => ({
    by: `f${String(n)}`,
    at: `own:${String(n)}`,
    over: { ...about(`f${String(n)}`), raisedBy: 'agent', from: `f${String(n)}` } as Partial<RaiseInput>,
  })),
  ...range(4).map(n => ({
    by: `f${String(n)}`,
    at: toldKey(`f${String(n)}`, 'r'),
    over: { ...about(`f${String(n)}`), raisedBy: 'agent', from: `f${String(n)}` } as Partial<RaiseInput>,
  })),
  ...range(3).map(n => ({ by: 'asks', at: `rule-notice:f${String(n)}:ended:r1`, over: about(`f${String(n)}`) })),
  // Four questions.
  ...range(4).map(n => ({
    by: `f${String(n)}`,
    at: `question:${String(n)}`,
    over: { ...about(`f${String(n)}`), kind: 'yesno', raisedBy: 'agent', from: `f${String(n)}` } as Partial<RaiseInput>,
  })),
];

const home = async (since: string): Promise<readonly AskRow[]> => {
  const store = new StubAsksV2Store();
  store.anyWords = true;
  for (const [n, { by, at, over }] of HOME.entries()) {
    const input = { kind: 'notice', title: `Notice ${String(n)}`, why: 'Words.', raisedBy: 'daemon', ...over };
    await store.view(by).raise(input as RaiseInput, { requestId: `h:${String(n)}`, raiseKey: at } as never);
  }
  const file: NoticesFile = { format: 1, since: InstantSchema.parse(since), seen: {} };
  const notices = new Notices({
    store: { read: async () => file, update: async () => undefined },
    asks: store.view('agenda'),
    now: () => file.since,
    warn: () => undefined,
  });
  return await notices.place((await store.view('agenda').find({ state: ['open'], limit: 200 })).rows);
};

const by = (rows: readonly AskRow[]) => {
  const of = (take: (row: AskRow) => boolean): number => needsYouCount(rows.filter(take));
  return {
    'questions of ferrets': of(row => row.type !== 'notice'),
    'notices of ferrets': of(row => row.type === 'notice' && row.raisedBy === 'agent'),
    'the Warden about the machine': of(row => row.raiser === 'warden' && row.about.kind === 'machine'),
    'the Warden about ferrets': of(row => row.raiser === 'warden' && row.about.kind === 'ferret'),
    money: of(row => row.raiser === 'usage'),
    logins: of(row => row.raiser === 'logins'),
    rules: of(row => row.raiser === 'asks'),
    all: needsYouCount(rows),
  };
};

describe('the number on a made-up full home', () => {
  it('was the questions alone, and is 24 with the notices that wait for a Got it: the Warden’s ten about ferrets are one', async () => {
    const rows = await home('2020-01-01T00:00:00.000Z');
    expect(rows).toHaveLength(HOME.length);
    // What an app without the machine's word draws: today's number.
    expect(needsYouCount(rows.map(({ noticeAs: _noticeAs, ...row }) => row))).toBe(4);
    expect(by(rows)).toEqual({
      'questions of ferrets': 4,
      'notices of ferrets': 5,
      'the Warden about the machine': 10,
      'the Warden about ferrets': 1,
      money: 2,
      logins: 2,
      rules: 0,
      all: 24,
    });
  });

  it('is 6 on the first day: of what was there before only the two spend limits that still hold count', async () => {
    const first = by(await home('2030-01-01T00:00:00.000Z'));
    expect(first).toMatchObject({ 'questions of ferrets': 4, money: 2, all: 6 });
  });
});
