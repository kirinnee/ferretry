import { describe, expect, test } from 'bun:test';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import { buildLoopVerbs } from '../../cli/lib/commands.ts';
import { renderHalt, renderList, renderSettings, renderShow, renderWrite } from '../../cli/lib/render.ts';
import { LoopFileSchema, type LoopRow, type RunRow } from '../../contract/index.ts';

/** `fy loop list`, `show` and the words they print: a read says the answer first, and the brake in a banner. */

const file = (on: unknown, extra: Record<string, unknown> = {}) =>
  LoopFileSchema.parse({
    project: 'unfiled',
    title: 'Review rounds',
    goal: 'Each PR reaches READY',
    runtime: 'claude-sonnet',
    brief: 'Review the PR.',
    on,
    ...extra,
  });

const row = (
  id: string,
  on: unknown,
  extra: Partial<LoopRow> = {},
  fileExtra: Record<string, unknown> = {},
): LoopRow => ({
  id: id as never,
  slug: 'rounds',
  title: 'Review rounds',
  state: 'on',
  nextAt: null,
  failClass: null,
  failStreak: 0,
  creator: 'owner',
  project: 'unfiled',
  configEtag: 'etag',
  goal: 'Each PR reaches READY',
  definition: file(on, fileExtra),
  ...extra,
});

const run = (over: Partial<RunRow> = {}): RunRow => ({
  runId: 'L1:r1' as never,
  loopId: 'L1' as never,
  triggerKey: 'k1',
  round: 1,
  attempt: 1,
  sourceEvent: null,
  state: 'running',
  ferret: null,
  startedAt: null,
  deadlineAt: null,
  endedAt: null,
  outcome: null,
  reasonClass: null,
  usd: null,
  report: null,
  ...over,
});

function rig(answers: Record<string, unknown>) {
  const sent: { route: string; init: { query?: Record<string, string>; params?: Record<string, string> } }[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const client = {
    call: async (route: string, init: { query?: Record<string, string>; params?: Record<string, string> } = {}) => {
      sent.push({ route, init });
      return answers[route];
    },
  } as unknown as PluginClient;
  const io: TerminalIo = { out: text => out.push(text), err: text => err.push(text), isTty: false };
  const verbs = buildLoopVerbs(client, io);
  const call = (verb: keyof typeof verbs, args: readonly string[], options: VerbInvocation['options'] = {}) =>
    verbs[verb]({ args, options } as VerbInvocation);
  return { sent, out, err, call };
}

describe('fy loop list', () => {
  const answers = { 'GET /v1/loops': { rows: [row('L1', { every: '0 9 * * *' })], nextCursor: null, halted: null } };

  test('prints one line per loop, asks for the project when one is named, and says JSON when asked', async () => {
    const r = rig(answers);
    expect(await r.call('loop list', [])).toBe(0);
    expect(r.out[0]).toContain('Review rounds');
    expect(r.sent[0]?.init.query).toEqual({ limit: '100' });
    expect(await r.call('loop list', [], { project: 'unfiled', json: true })).toBe(0);
    expect(r.sent[1]?.init.query).toEqual({ project: 'unfiled', limit: '100' });
    expect(JSON.parse(r.out[1] ?? '').rows).toHaveLength(1);
  });

  test('says so when nothing is there, and puts the brake in a banner', () => {
    expect(renderList([], null)).toBe('no loops\n');
    const halted = renderList([row('L1', { every: '0 9 * * *' }, { nextAt: '2026-12-10T09:00:00Z' as never })], {
      at: 0,
      by: 'owner',
    });
    expect(halted.startsWith('ALL LOOPS HALTED by owner')).toBe(true);
    expect(halted).toContain('next 2026-12-10T09:00:00Z');
  });
});

describe('fy loop show', () => {
  const loop = row('L1', { every: '0 9 * * *' });

  test('needs a loop, then reads the loop and its last five runs', async () => {
    const r = rig({
      'GET /v1/loops/:loopId': loop,
      'GET /v1/loops/:loopId/runs': {
        rows: [run({ outcome: 'changed', state: 'done' }), run({ runId: 'L1:r2' as never, round: 2 })],
        nextCursor: null,
      },
    });
    expect(await r.call('loop show', [])).toBe(2);
    expect(await r.call('loop show', ['~L1'])).toBe(0);
    expect(r.sent.map(s => s.route)).toEqual(['GET /v1/loops/:loopId', 'GET /v1/loops/:loopId/runs']);
    expect(r.sent[1]?.init.query).toEqual({ limit: '5' });
    expect(r.out[0]).toContain('L1:r1 done/changed, L1:r2 running');
    expect(await r.call('loop show', ['~L1'], { json: true })).toBe(0);
    expect(JSON.parse(r.out[1] ?? '').runs).toHaveLength(2);
  });

  test.each([
    [
      'a cron with a zone',
      { every: '0 9 * * *' },
      { tz: 'America/Los_Angeles' },
      'every "0 9 * * *" (America/Los_Angeles)',
    ],
    ['a cron with no zone', { every: '0 9 * * *' }, {}, 'every "0 9 * * *"'],
    ['an event', { event: 'pr.opened' }, {}, 'on pr.opened'],
    ['a gap after the last run', { after: '2h' }, {}, '2h after the last run'],
    ['a manual trigger', { manual: true }, {}, 'manual'],
  ])('names the trigger: %s', (_name, on, extra, words) => {
    expect(renderShow(row('L1', on, {}, extra), [])).toContain(words);
  });

  test('names the last failure, and says when no run happened yet', () => {
    const failing = renderShow(row('L1', { every: '0 9 * * *' }, { failClass: 'timeout', failStreak: 2 }), []);
    expect(failing).toContain('(last failure: timeout x2)');
    expect(failing).toContain('runs     none yet');
  });
});

describe('the words for a write, the settings and the brake', () => {
  test('a write says what happened, and names the owner when it waits', () => {
    expect(renderWrite({ id: 'L1', slug: 'rounds', outcome: 'applied', sentences: [] }, 'changed')).toBe(
      'changed: ~L1 (rounds)\n',
    );
    expect(
      renderWrite({ id: 'L1', slug: 'rounds', outcome: 'applied', sentences: ['brief changed'] }, 'changed'),
    ).toContain('  - brief changed');
    expect(
      renderWrite({ id: 'L1', slug: 'rounds', outcome: 'held', sentences: ['brief changed'] }, 'changed'),
    ).toContain('waiting for the owner');
  });

  test('settings name their file, the values, and what became of a write', () => {
    const base = {
      scope: 'machine' as const,
      file: 'absent' as const,
      settings: { usdPerDay: 50 },
      defaults: {},
      sentences: [],
    };
    expect(renderSettings(base)).toStartWith('machine ceiling (no file: the defaults)\n  usdPerDay: 50\n');
    expect(renderSettings({ ...base, scope: 'unfiled', file: 'valid', outcome: 'applied' })).toStartWith(
      'project unfiled (file valid)\n  usdPerDay: 50\n',
    );
    expect(renderSettings({ ...base, scope: 'unfiled', file: 'valid', outcome: 'applied' })).toEndWith('saved.\n');
    // The dollar and run limits are shown, so it is said plainly that they do nothing yet, and what does stop a round.
    expect(renderSettings(base)).toContain(
      'Not in effect yet, so a change does nothing: usdPerDay, runsPerDay, startsPerMinute, queueMax.',
    );
    expect(renderSettings(base)).toContain('NOT stopped by these dollar and run limits');
    expect(renderSettings({ ...base, outcome: 'held', sentences: ['usdPerDay goes up from 50 to 80'] })).toContain(
      '  - usdPerDay goes up from 50 to 80',
    );
  });

  test('the brake says when loops may start, and who pulled it', () => {
    expect(renderHalt(null)).toBe('loops may start\n');
    expect(renderHalt({ at: 0, by: 'owner' })).toBe('ALL LOOPS HALTED by owner at 1970-01-01T00:00:00.000Z\n');
  });
});
