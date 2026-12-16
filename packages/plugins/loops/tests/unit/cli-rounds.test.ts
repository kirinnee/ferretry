import { describe, expect, test } from 'bun:test';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import { buildRoundVerbs } from '../../cli/lib/round-commands.ts';
import type { Finding, FindingsAnswer, RoundsAnswer, VerdictAnswer } from '../../contract/index.ts';

const HEAD = 'a'.repeat(40);
const FINDING: Finding = {
  id: 'fnd-1',
  issue: 'iss-1',
  reviewer: 'fy-helper',
  lens: 'rules',
  severity: 'high',
  text: 'it writes a row',
  evidence: [{ kind: 'test', detail: 'a.test.ts' }],
  outsideDiff: false,
  file: 'src/a.ts',
  line: 40,
};

interface Sent {
  readonly route: string;
  readonly init: {
    params?: Record<string, string>;
    query?: Record<string, string>;
    body?: unknown;
    headers?: Record<string, string>;
  };
}

function rig(answer: unknown) {
  const sent: Sent[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const client = {
    call: async (route: string, init: Sent['init'] = {}) => (sent.push({ route, init }), answer),
  } as unknown as PluginClient;
  const io: TerminalIo = { out: text => out.push(text), err: text => err.push(text), isTty: false };
  const verbs = buildRoundVerbs(client, io);
  const run = (verb: keyof typeof verbs, args: readonly string[], options: VerbInvocation['options'] = {}) =>
    verbs[verb]({ args, options } as VerbInvocation);
  return { sent, out, err, run };
}

describe('fy round finding', () => {
  const answer: FindingsAnswer = { task: 'F12', round: 1, findings: [FINDING] };

  test('flags become one finding: place split from its line, evidence from its kind, the id never sent', async () => {
    const r = rig(answer);
    const code = await r.run('round finding', ['F12'], {
      lens: 'rules',
      severity: 'high',
      text: 'it writes a row',
      at: 'src/a.ts:40',
      evidence: ['test:a.test.ts: no row', 'input:{"a":1}'],
      issue: 'iss-1',
      'outside-diff': true,
      reach: 'called from cli',
    });
    expect(code).toBe(0);
    expect(r.sent[0]?.route).toBe('POST /v1/rounds/:task/findings');
    expect(r.sent[0]?.init.body).toEqual({
      findings: [
        {
          lens: 'rules',
          severity: 'high',
          text: 'it writes a row',
          evidence: [
            { kind: 'test', detail: 'a.test.ts: no row' },
            { kind: 'input', detail: '{"a":1}' },
          ],
          outsideDiff: true,
          file: 'src/a.ts',
          line: 40,
          issue: 'iss-1',
          reachPath: 'called from cli',
        },
      ],
    });
    expect(r.sent[0]?.init.headers?.['x-fy-request-id']).toBeTruthy();
    expect(r.out.join('')).toContain('fnd-1  issue iss-1  high rules');
  });

  test('a file with no line is a file alone, and a path that merely holds a colon keeps it', async () => {
    const r = rig(answer);
    await r.run('round finding', ['F12'], { lens: 'rules', severity: 'low', text: 'x', at: 'src/a.ts' });
    await r.run('round finding', ['F12'], { lens: 'rules', severity: 'low', text: 'x', at: 'C:dir/a.ts:7' });
    const [a, b] = r.sent.map(s => (s.init.body as { findings: { file: string; line?: number }[] }).findings[0]);
    expect(a).toMatchObject({ file: 'src/a.ts' });
    expect(a?.line).toBeUndefined();
    expect(b).toMatchObject({ file: 'C:dir/a.ts', line: 7 });
  });

  test('--json sends an array or a request as it is, once it parses', async () => {
    const r = rig(answer);
    const one = { lens: 'data', severity: 'medium', text: 't', evidence: [], outsideDiff: false };
    await r.run('round finding', ['F12'], { json: JSON.stringify([one]) });
    await r.run('round finding', ['F12'], { json: JSON.stringify({ findings: [one] }) });
    expect(r.sent.map(s => s.init.body)).toEqual([{ findings: [one] }, { findings: [one] }]);
  });

  test.each([
    ['no task', [], { lens: 'rules', severity: 'low', text: 'x' }],
    ['a missing text', ['F12'], { lens: 'rules', severity: 'low' }],
    ['evidence with no kind', ['F12'], { lens: 'rules', severity: 'low', text: 'x', evidence: ['no kind here'] }],
    ['evidence of an unknown kind', ['F12'], { lens: 'rules', severity: 'low', text: 'x', evidence: ['vibes:good'] }],
    ['a lens that is not one', ['F12'], { lens: 'speed', severity: 'low', text: 'x' }],
    ['json that is not json', ['F12'], { json: '{' }],
    [
      'json with a client-made id',
      ['F12'],
      {
        json: JSON.stringify([
          { id: 'mine', lens: 'rules', severity: 'low', text: 'x', evidence: [], outsideDiff: false },
        ]),
      },
    ],
  ])('%s is a usage error and sends nothing', async (_name, args, options) => {
    const r = rig(answer);
    expect(await r.run('round finding', args, options as VerbInvocation['options'])).toBe(2);
    expect(r.sent).toEqual([]);
    expect(r.err.join('')).not.toBe('');
  });
});

describe('fy round verdict', () => {
  const answer: VerdictAnswer = {
    task: 'F12',
    round: 2,
    verdict: { reviewer: 'fy-helper', sha: HEAD, verdict: 'ready' },
  };

  test('--ready or --blocked, with the commit', async () => {
    const r = rig(answer);
    expect(await r.run('round verdict', ['F12'], { ready: true, sha: HEAD })).toBe(0);
    await r.run('round verdict', ['F12'], { blocked: true, sha: HEAD });
    expect(r.sent.map(s => s.init.body)).toEqual([
      { verdict: 'ready', sha: HEAD },
      { verdict: 'blocked', sha: HEAD },
    ]);
    expect(r.out[0]).toContain(`ready on ${HEAD} recorded for F12 round 2`);
  });

  test.each([
    ['neither', { sha: HEAD }],
    ['both', { ready: true, blocked: true, sha: HEAD }],
    ['no commit', { ready: true }],
  ])('%s is a usage error', async (_name, options) => {
    const r = rig(answer);
    expect(await r.run('round verdict', ['F12'], options as VerbInvocation['options'])).toBe(2);
    expect(await r.run('round verdict', [], { ready: true, sha: HEAD })).toBe(2);
    expect(r.sent).toEqual([]);
  });
});

describe('fy round show', () => {
  const empty: RoundsAnswer = { task: 'F12', rounds: [], round: null, issues: [], rulings: [] };
  const round: RoundsAnswer = {
    task: 'F12',
    rounds: [1, 2],
    issues: [{ id: 'iss-1', firstRound: 1 }],
    rulings: [],
    round: {
      n: 2,
      headSha: HEAD,
      state: 'reviewing',
      startedAt: 1,
      endedAt: null,
      missed: false,
      checkpoint: null,
      roles: [{ role: 'reviewer', ferret: 'fy-helper', lead: 'fy-lead', startedAt: 1 }],
      findings: [FINDING],
      verdicts: [{ reviewer: 'fy-helper', sha: HEAD, verdict: 'blocked' }],
    },
  };

  test('says there is no round, and names the round, head, issues and findings when there is', async () => {
    const none = rig(empty);
    expect(await none.run('round show', ['F12'])).toBe(0);
    expect(none.out.join('')).toBe('F12 has no round yet\n');
    const some = rig(round);
    await some.run('round show', ['F12'], { round: '2' });
    expect(some.sent[0]).toMatchObject({
      route: 'GET /v1/rounds/:task',
      init: { params: { task: 'F12' }, query: { round: '2' } },
    });
    const text = some.out.join('');
    expect(text).toContain('F12 round 2 of 2  reviewing');
    expect(text).toContain(`head     ${HEAD}`);
    expect(text).toContain('reviewer fy-helper');
    expect(text).toContain('iss-1 (round 1)');
    expect(text).toContain('fnd-1  iss-1  high rules src/a.ts:40  by fy-helper');
    const json = rig(round);
    await json.run('round show', ['F12'], { json: true });
    expect(JSON.parse(json.out.join(''))).toEqual(round);
  });

  test('a task is needed, and a round is a whole number', async () => {
    const r = rig(empty);
    expect(await r.run('round show', [])).toBe(2);
    expect(await r.run('round show', ['F12'], { round: 'last' })).toBe(2);
    expect(r.sent).toEqual([]);
  });
});
