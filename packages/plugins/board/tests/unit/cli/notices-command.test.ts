import { describe, expect, test } from 'bun:test';
import { listNotices, noticeLines, takeNotices } from '../../../cli/lib/notices-command.ts';
import type { NoticeTakeResponse, PullNotice } from '../../../contract/index.ts';

const AT = '2026-12-30T06:00:00.000Z';
const LATER = '2026-12-30T07:00:00.000Z';
const notice = (over: Partial<PullNotice> = {}): PullNotice => ({
  n: 41,
  pull: 'github.com/acme/app#12',
  url: 'https://github.com/acme/app/pull/12',
  task: 'F1' as never,
  state: 'red',
  of: 'head',
  line: 'two checks fail.',
  waitsFor: 'lead',
  openedAt: AT,
  told: [],
  ...over,
});

const rig = (answer: unknown) => {
  const calls: unknown[] = [];
  const out: string[] = [];
  return {
    calls,
    out,
    client: {
      call: async (route: string, request: unknown) => {
        calls.push([route, request]);
        return answer;
      },
    } as never,
    output: { success: (line: string) => out.push(line), diagnostic: (line: string) => out.push(`! ${line}`) },
  };
};
const answered = (over: Partial<NoticeTakeResponse> = {}): NoticeTakeResponse => ({
  taken: [],
  over: [],
  unknown: [],
  ...over,
});

describe('fy notice ls', () => {
  test('says when nothing waits', () => {
    expect(noticeLines({ at: AT, notices: [] })).toEqual(['no pull request waits']);
  });

  test('names each notice and how it stands', () => {
    const told = [{ step: 'first' as const, to: 'x', at: AT, sendId: 's' }];
    expect(
      noticeLines({
        at: AT,
        notices: [
          notice(),
          notice({ told }),
          notice({ quiet: true }),
          notice({ waitsFor: 'owner' }),
          notice({ taken: { by: 'x', at: AT } }),
          notice({ task: undefined, follower: 'x', taken: { by: 'x', at: AT, until: LATER, why: 'a release' } }),
        ],
      }).map(line => line.replace('41  acme/app#12', '')),
    ).toEqual([
      ' (&F1): two checks fail. [open]',
      ' (&F1): two checks fail. [open, told, not taken yet]',
      ' (&F1): two checks fail. [from before this machine began to look; nobody is told]',
      ' (&F1): two checks fail. [on the owner’s agenda]',
      ' (&F1): two checks fail. [taken]',
      `: two checks fail. [waits on purpose until ${LATER}: a release]`,
    ]);
  });

  test.each([
    [['first'], 'open, told, not taken yet'],
    [['first', 'again'], 'open, told twice, not taken yet'],
    [['first', 'again', 'lead'], 'open, not taken in time, its lead lead-1 was told'],
    [['first', 'lead'], 'open, not taken in time, its lead lead-1 was told'],
    [['first', 'again', 'owner'], 'open, taken by nobody, the owner has it now'],
  ] as const)('says who has it now, after %p', (steps, stands) => {
    const to = { first: 'ferret-1', again: 'ferret-1', lead: 'lead-1', owner: 'owner' };
    const told = steps.map(step => ({ step, to: to[step], at: AT, sendId: step }));
    expect(noticeLines({ at: AT, notices: [notice({ told })] })).toEqual([
      `41  acme/app#12 (&F1): two checks fail. [${stands}]`,
    ]);
  });

  test('prints the lines or the JSON', async () => {
    const { client, out, output } = rig({ at: AT, notices: [notice()] });
    const nobodyAsks = { ferrets: async () => await Promise.reject(new Error('asked for names')) };
    await listNotices(client, output, nobodyAsks, { json: false });
    await listNotices(client, output, nobodyAsks, { json: true });
    expect(out[0]).toContain('two checks fail.');
    expect(JSON.parse(out[1] ?? '').notices).toHaveLength(1);
  });

  test('names the lead that was told, by its id where the names cannot be read', async () => {
    const told = [{ step: 'lead' as const, to: 'lead-1', at: AT, sendId: 's' }];
    const { client, out, output } = rig({ at: AT, notices: [notice({ told })] });
    await listNotices(client, output, { ferrets: async () => [{ id: 'lead-1', name: 'wren' }] }, { json: false });
    await listNotices(client, output, { ferrets: () => Promise.reject(new Error('down')) }, { json: false });
    expect(out.map(line => /its lead (\S+) was told/u.exec(line)?.[1])).toEqual(['wren', 'lead-1']);
  });
});

describe('fy notice take and wait', () => {
  test('sends the numbers, with or without their sign, and says what became of each', async () => {
    const over = [{ n: 40, pull: 'acme/app#11', state: 'red' as const, at: AT }];
    const { client, calls, out, output } = rig(
      answered({ taken: [notice({ taken: { by: 'x', at: AT, until: LATER } })], over }),
    );
    expect(await takeNotices(client, output, ['41', 'N40'], { json: false })).toBe(0);
    expect(calls).toEqual([['POST /v1/board/notices/take', { body: { notices: [41, 40] } }]]);
    expect(out).toEqual([`41  acme/app#12: taken until ${LATER}`, '40  acme/app#11: over already, nothing to do']);
  });

  test('exits 1 for a number that is not the caller’s', async () => {
    const { client, out, output } = rig(answered({ unknown: [9] }));
    expect(await takeNotices(client, output, ['9'], { json: true })).toBe(1);
    expect(out.at(-1)).toStartWith('! no notice of yours: 9');
  });

  test('takes tasks beside the numbers, and says what became of each', async () => {
    const tasks = [
      { id: 'F12' as never, is: 'taken' as const },
      { id: 'F13' as never, is: 'over' as const },
    ];
    const { client, calls, out, output } = rig(answered({ tasks }));
    expect(await takeNotices(client, output, ['F12', '&F13', '41'], { json: false })).toBe(0);
    expect(calls).toEqual([['POST /v1/board/notices/take', { body: { notices: [41], tasks: ['F12', 'F13'] } }]]);
    expect(out).toEqual([
      '&F12: you have it, for as long as you work and two hours more',
      '&F13: over already, nothing to do',
    ]);
  });

  test('exits 1 for a task that is not the caller’s', async () => {
    const { client, out, output } = rig(answered({ tasks: [{ id: 'F9' as never, is: 'unknown' }] }));
    expect(await takeNotices(client, output, ['F9'], { json: false })).toBe(1);
    expect(out).toEqual(['! no task of yours, nor of a ferret below you: &F9']);
  });

  test('a wait says for how long and why', async () => {
    const { client, calls, output } = rig(answered());
    await takeNotices(client, output, ['41'], { json: false, wait: { until: '2h', why: 'the release goes first' } });
    expect(calls).toEqual([
      ['POST /v1/board/notices/take', { body: { notices: [41], waitMinutes: 120, why: 'the release goes first' } }],
    ]);
  });

  test.each([
    [[], undefined, 'name the number'],
    [['x1'], undefined, 'not the number of a notice'],
    [['F12'], { until: '2h', why: 'a' }, 'fy signal waiting'],
    [['41'], { until: '2h', why: ' ' }, '--why'],
    [['41'], { until: '2h', why: undefined }, '--why'],
    [['41'], { until: '25h', why: 'a' }, '--until'],
    [['41'], { until: undefined, why: 'a' }, '--until'],
    [['41'], { until: '0m', why: 'a' }, '--until'],
  ])('refuses %p with %p', async (words, wait, said) => {
    const { client, calls, output } = rig(answered());
    await expect(
      takeNotices(client, output, words, { json: false, ...(wait === undefined ? {} : { wait }) }),
    ).rejects.toThrow(said);
    expect(calls).toEqual([]);
  });
});
