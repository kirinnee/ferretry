import { describe, expect, test } from 'bun:test';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import { buildLoopVerbs } from '../../cli/lib/commands.ts';

interface Sent {
  readonly route: string;
  readonly init: {
    params?: Record<string, string>;
    query?: Record<string, string>;
    body?: unknown;
    headers?: Record<string, string>;
  };
}

const WRITE = { id: 'L1', slug: 'rounds', outcome: 'applied', sentences: [] };
const HELD = { id: 'L1', slug: 'rounds', outcome: 'held', sentences: ['brief changed'] };

function rig(answer: unknown = WRITE) {
  const sent: Sent[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const client = {
    call: async (route: string, init: Sent['init'] = {}) => {
      sent.push({ route, init });
      return answer;
    },
  } as unknown as PluginClient;
  const io: TerminalIo = { out: text => out.push(text), err: text => err.push(text), isTty: false };
  const verbs = buildLoopVerbs(client, io);
  const run = (verb: keyof typeof verbs, args: readonly string[], options: VerbInvocation['options'] = {}) =>
    verbs[verb]({ args, options } as VerbInvocation);
  return { sent, out, err, run };
}

describe('fy loop: what each verb sends', () => {
  test('tighten sends only the numbers named, as budget and stop', async () => {
    const r = rig();
    expect(
      await r.run('loop tighten', ['~L1'], { minutes: '10', 'max-runs': '3', until: '2027-01-01T00:00:00Z' }),
    ).toBe(0);
    expect(r.sent[0]?.route).toBe('POST /v1/loops/:loopId/tighten');
    expect(r.sent[0]?.init.params).toEqual({ loopId: '~L1' });
    expect(r.sent[0]?.init.body).toEqual({
      budget: { minutes: 10 },
      stop: { maxRuns: 3, until: '2027-01-01T00:00:00Z' },
    });
  });

  test('tighten with nothing to lower, or a word where a number goes, is a usage error and sends nothing', async () => {
    const r = rig();
    expect(await r.run('loop tighten', ['L1'])).toBe(2);
    expect(await r.run('loop tighten', ['L1'], { minutes: 'soon' })).toBe(2);
    expect(r.sent).toEqual([]);
  });

  test('edit maps flags to fields, one trigger at most, and --enable/--disable are the switch', async () => {
    const r = rig();
    await r.run('loop edit', ['L1'], { brief: 'New brief', every: '0 9 * * *', enable: true });
    expect(r.sent[0]?.init.body).toEqual({ brief: 'New brief', on: { every: '0 9 * * *' }, enabled: true });
    expect(await r.run('loop edit', ['L1'], { every: '0 9 * * *', event: 'pr.opened' })).toBe(2);
    expect(await r.run('loop edit', ['L1'], { enable: true, disable: true })).toBe(2);
    expect(await r.run('loop edit', ['L1'], {})).toBe(2);
    expect(r.sent).toHaveLength(1);
  });

  test('new sends the template, the project and the runtime; each call mints its own request id', async () => {
    const r = rig();
    await r.run('loop new', [], { from: 'review-rounds', project: 'unfiled', runtime: 'claude-sonnet' });
    await r.run('loop new', [], { from: 'review-rounds', project: 'unfiled', runtime: 'claude-sonnet' });
    expect(r.sent[0]?.init.body).toEqual({ template: 'review-rounds', project: 'unfiled', runtime: 'claude-sonnet' });
    const ids = r.sent.map(call => call.init.headers?.['x-fy-request-id']);
    expect(ids.every(id => typeof id === 'string' && id.length > 10)).toBe(true);
    expect(ids[0]).not.toBe(ids[1]);
    expect(await r.run('loop new', [], { project: 'unfiled' })).toBe(2);
  });

  test('pause, resume and stop name the loop and carry a request id', async () => {
    const r = rig();
    await r.run('loop pause', ['L1']);
    await r.run('loop resume', ['L1']);
    await r.run('loop stop', ['L1']);
    expect(r.sent.map(call => call.route)).toEqual([
      'POST /v1/loops/:loopId/pause',
      'POST /v1/loops/:loopId/resume',
      'POST /v1/loops/:loopId/stop',
    ]);
    expect(await r.run('loop pause', [])).toBe(2);
  });

  test('settings with no change reads; with --set/--unset it patches numbers, and a bad pair sends nothing', async () => {
    const answer = { scope: 'machine', file: 'absent', settings: { usdPerDay: 40 }, defaults: {}, sentences: [] };
    const r = rig(answer);
    await r.run('loop settings', ['machine']);
    expect(r.sent[0]?.route).toBe('GET /v1/loop-settings/:scope');
    await r.run('loop settings', ['machine'], { set: ['usdPerDay=10', 'queueMax=5'], unset: 'runsPerDay' });
    expect(r.sent[1]?.route).toBe('PATCH /v1/loop-settings/:scope');
    expect(r.sent[1]?.init.body).toEqual({ set: { usdPerDay: 10, queueMax: 5 }, unset: ['runsPerDay'] });
    expect(await r.run('loop settings', ['machine'], { set: 'usdPerDay=lots' })).toBe(2);
    expect(r.sent).toHaveLength(2);
  });

  test('halt needs exactly one of --all and --clear', async () => {
    const r = rig({ halted: { at: 1_800_000_000_000, by: 'owner' } });
    expect(await r.run('loop halt', [])).toBe(2);
    expect(await r.run('loop halt', [], { all: true, clear: true })).toBe(2);
    await r.run('loop halt', [], { all: true });
    expect(r.sent[0]?.init.body).toEqual({ action: 'halt' });
    expect(r.out.join('')).toContain('ALL LOOPS HALTED by owner');
    await r.run('loop halt', [], { clear: true });
    expect(r.sent[1]?.init.body).toEqual({ action: 'clear' });
  });
});

describe('fy loop: what it says', () => {
  test('a write that is held says it waits for the owner and why; an applied one says what was done', async () => {
    const held = rig(HELD);
    await held.run('loop edit', ['L1'], { brief: 'x' });
    expect(held.out.join('')).toContain('waiting for the owner: ~L1 (rounds)');
    expect(held.out.join('')).toContain('- brief changed');
    const applied = rig();
    await applied.run('loop stop', ['L1']);
    expect(applied.out.join('')).toBe('stopped: ~L1 (rounds)\n');
  });

  test("--json prints the daemon's answer as it is", async () => {
    const r = rig(HELD);
    await r.run('loop pause', ['L1'], { json: true });
    expect(JSON.parse(r.out.join(''))).toEqual(HELD);
  });
});

describe('fy loop run', () => {
  test('asks for one run of the loop and prints the run it queued, as text or as the payload', async () => {
    const r = rig({ id: 'L1', runId: 'L1:r4' });
    expect(await r.run('loop run', ['~L1'])).toBe(0);
    expect(r.sent[0]?.route).toBe('POST /v1/loops/:loopId/run');
    expect(r.sent[0]?.init.params).toEqual({ loopId: '~L1' });
    expect(r.sent[0]?.init.headers?.['x-fy-request-id']).toMatch(/^[0-9a-f-]{36}$/u);
    expect(r.out).toEqual(['L1: queued L1:r4\n']);
    expect(await r.run('loop run', ['L1'], { json: true })).toBe(0);
    expect(r.out[1]).toBe('{"id":"L1","runId":"L1:r4"}');
  });

  test('without a loop it is a usage error and sends nothing', async () => {
    const r = rig();
    expect(await r.run('loop run', [])).toBe(2);
    expect(await r.run('loop run', [''])).toBe(2);
    expect(r.sent).toEqual([]);
  });
});
