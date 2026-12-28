import { describe, expect, test } from 'bun:test';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import { buildRoundVerbs } from '../../../rounds/cli/lib/round-commands.ts';
import type { DesignAnswer, Finding, FindingsAnswer, RoundsAnswer, VerdictAnswer } from '../../contract/index.ts';

const HEAD = 'a'.repeat(40);
const NONE = { findings: null, rulings: null };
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
  /** A finding names the commit it read (`--sha`): a test that is not about it gets the head. */
  const run = (verb: keyof typeof verbs, args: readonly string[], options: VerbInvocation['options'] = {}) =>
    verbs[verb]({
      args,
      options: verb === 'round finding' && !('sha' in options) ? { sha: HEAD, ...options } : options,
    } as VerbInvocation);
  return { sent, out, err, run, client };
}

describe('fy round finding', () => {
  const answer: FindingsAnswer = { task: 'F12', round: 1, findings: [{ id: 'fnd-1', issue: 'iss-1' }] };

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
      sha: HEAD,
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
    expect(r.out.join('')).toContain('fnd-1  issue iss-1');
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
    expect(r.sent.map(s => s.init.body)).toEqual([
      { sha: HEAD, findings: [one] },
      { sha: HEAD, findings: [one] },
    ]);
    // a request that names its own commit keeps it
    await r.run('round finding', ['F12'], { json: JSON.stringify({ sha: 'b'.repeat(40), findings: [one] }) });
    expect(r.sent[2]?.init.body).toMatchObject({ sha: 'b'.repeat(40) });
  });

  test('a finding with no --sha is a usage error: it must name the commit it read', async () => {
    const verbs = buildRoundVerbs(rig(answer).client, { out: () => undefined, err: () => undefined, isTty: false });
    const written: string[] = [];
    const quiet = buildRoundVerbs(rig(answer).client, {
      out: () => undefined,
      err: text => written.push(text),
      isTty: false,
    });
    expect(
      await quiet['round finding']({
        args: ['F12'],
        options: { lens: 'rules', severity: 'low', text: 'x' },
      } as VerbInvocation),
    ).toBe(2);
    expect(written.join('')).toContain('--sha');
    expect(await verbs['round finding']({ args: ['F12'], options: { json: '[]' } } as VerbInvocation)).toBe(2);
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

describe('--json holds the whole finding: a finding flag beside it is refused before anything is sent', () => {
  const one = JSON.stringify([{ lens: 'rules', severity: 'high', text: 't', evidence: [], outsideDiff: false }]);
  test.each([
    ['--issue', { issue: 'iss-2' }],
    ['--outside-diff', { 'outside-diff': true }],
    ['--no-outside-diff', { 'outside-diff': false }],
    ['--lens', { lens: 'rules' }],
    ['--severity', { severity: 'low' }],
    ['--text', { text: 'x' }],
    ['--evidence', { evidence: ['test:a'] }],
    ['--at', { at: 'src/a.ts:1' }],
    ['--reach', { reach: 'cli' }],
    ['--issue and --outside-diff', { issue: 'iss-2', 'outside-diff': true }],
  ])('%s beside --json is a usage error and sends nothing', async (_name, flags) => {
    const r = rig({ task: 'F12', round: 1, findings: [] });
    expect(await r.run('round finding', ['F12'], { json: one, ...flags })).toBe(2);
    expect(r.sent).toEqual([]);
    expect(r.err.join('')).toContain('--json');
  });
});

describe('how an option is written decides nothing about whether a finding blocks', () => {
  const answer: FindingsAnswer = { task: 'F12', round: 1, findings: [{ id: 'fnd-1', issue: 'iss-1' }] };
  const base = { lens: 'rules', severity: 'high', text: 'outside the diff', evidence: ['test:no reach'] };
  const sentOf = async (options: Record<string, unknown>) => {
    const r = rig(answer);
    const code = await r.run('round finding', ['F12'], options as VerbInvocation['options']);
    return { code, sent: r.sent, err: r.err.join('') };
  };

  test('--outside-diff=true is on, =false and --no-outside-diff are off', async () => {
    expect((await sentOf({ ...base, 'outside-diff': 'true' })).sent[0]?.init.body).toMatchObject({
      findings: [{ outsideDiff: true }],
    });
    expect((await sentOf({ ...base, 'outside-diff': 'false' })).sent[0]?.init.body).toMatchObject({
      findings: [{ outsideDiff: false }],
    });
    expect((await sentOf({ ...base, 'outside-diff': false })).sent[0]?.init.body).toMatchObject({
      findings: [{ outsideDiff: false }],
    });
  });

  test.each([
    ['a switch given a word', { ...base, 'outside-diff': 'yes' }],
    ['--evidence with no value (it read as a switch)', { ...base, evidence: true }],
    ['--evidence negated', { ...base, evidence: false }],
    ['--issue with no value', { ...base, issue: true }],
    ['--text with no value', { ...base, text: true }],
    ['--at with no value', { ...base, at: true }],
    ['--reach with no value', { ...base, reach: true }],
    ['--lens given twice', { ...base, lens: ['rules', 'data'] }],
    ['--json with no value', { json: true }],
  ])('%s is a usage error and sends nothing', async (_name, options) => {
    const got = await sentOf(options);
    expect(got.code).toBe(2);
    expect(got.sent).toEqual([]);
    expect(got.err).toMatch(/--/u);
  });

  test('a verdict switch written as =true / =false is read, and a bare --sha is refused before any write', async () => {
    const r = rig({ task: 'F12', round: 1, verdict: { reviewer: 'a', sha: HEAD, verdict: 'blocked' } });
    expect(await r.run('round verdict', ['F12'], { ready: 'false', blocked: 'true', sha: HEAD })).toBe(0);
    expect(r.sent[0]?.init.body).toEqual({ verdict: 'blocked', sha: HEAD });
    expect(await r.run('round verdict', ['F12'], { ready: true, sha: true })).toBe(2);
    expect(await r.run('round verdict', ['F12'], { ready: 'maybe', sha: HEAD })).toBe(2);
    expect(r.sent).toHaveLength(1);
  });

  test('--round with no value is refused, not read as "the latest"', async () => {
    const r = rig({ task: 'F12', rounds: [], round: null, issues: [], rulings: [] });
    expect(await r.run('round show', ['F12'], { round: true })).toBe(2);
    expect(await r.run('round show', ['F12'], { json: 'maybe' })).toBe(2);
    expect(r.sent).toEqual([]);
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

  test('--resolved and --not-reproduced name the needs the verdict addresses, by finding id', async () => {
    const r = rig(answer);
    expect(
      await r.run('round verdict', ['F12'], {
        ready: true,
        sha: HEAD,
        resolved: ['fnd-1,fnd-2', ' fnd-3 ,'],
        'not-reproduced': 'fnd-4',
      }),
    ).toBe(0);
    expect(r.sent[0]?.init.body).toEqual({
      verdict: 'ready',
      sha: HEAD,
      addresses: [
        { finding: 'fnd-1', outcome: 'resolved' },
        { finding: 'fnd-2', outcome: 'resolved' },
        { finding: 'fnd-3', outcome: 'resolved' },
        { finding: 'fnd-4', outcome: 'not-reproduced' },
      ],
    });
    expect(await r.run('round verdict', ['F12'], { ready: true, sha: HEAD, resolved: true })).toBe(2);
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
  const empty: RoundsAnswer = { task: 'F12', rounds: [], round: null, issues: [], rulings: [], more: NONE };
  const round: RoundsAnswer = {
    task: 'F12',
    rounds: [1, 2],
    issues: [{ id: 'iss-1', firstRound: 1 }],
    rulings: [],
    more: NONE,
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
      verdicts: [{ reviewer: 'fy-helper', sha: HEAD, verdict: 'blocked', visit: 1 }],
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

  test('a finding with a file and no line shows the file alone', async () => {
    const { line: _line, ...noLine } = FINDING;
    const r = rig({ ...round, round: { ...round.round, findings: [noLine] } });
    expect(await r.run('round show', ['F12'])).toBe(0);
    expect(r.out.join('')).toContain('fnd-1  iss-1  high rules src/a.ts  by fy-helper');
  });

  test('a finding with no file shows no place at all', async () => {
    const { file: _file, line: _line, ...noPlace } = FINDING;
    const r = rig({ ...round, round: { ...round.round, findings: [noPlace] } });
    expect(await r.run('round show', ['F12'])).toBe(0);
    expect(r.out.join('')).toContain('fnd-1  iss-1  high rules  by fy-helper');
  });

  test('a task is needed, and a round is a whole number', async () => {
    const r = rig(empty);
    expect(await r.run('round show', [])).toBe(2);
    expect(await r.run('round show', ['F12'], { round: 'last' })).toBe(2);
    expect(r.sent).toEqual([]);
  });
});

/** What the shell's `parseArgs` hands a verb for the words typed (read from the real parser: the names written, in order). */
const shell = (words: readonly string[], options: Record<string, unknown>, written: readonly string[]) =>
  ({ args: ['F12'], options, raw: words, written }) as unknown as VerbInvocation;

describe('every occurrence of an option is checked before the shell collapses them (review round 2)', () => {
  const answer: FindingsAnswer = { task: 'F12', round: 1, findings: [{ id: 'fnd-1', issue: 'iss-1' }] };
  const run = async (invocation: VerbInvocation) => {
    const sent: unknown[] = [];
    const err: string[] = [];
    const client = {
      call: async (_route: string, init: unknown) => (sent.push(init), answer),
    } as unknown as PluginClient;
    const io: TerminalIo = { out: () => {}, err: text => err.push(text), isTty: false };
    const code = await buildRoundVerbs(client, io)['round finding'](invocation);
    return { code, sent, err: err.join('') };
  };
  const base = { sha: HEAD, lens: 'rules', severity: 'high', text: 'outside these changes' };

  test('a bare --evidence between two valid ones is a usage error, not a finding with only the last proof', async () => {
    // `--evidence test:first --evidence --evidence test:last`: the shell keeps `test:last` and drops the rest
    const got = await run(
      shell([], { ...base, evidence: 'test:last' }, [
        'sha',
        'lens',
        'severity',
        'text',
        'evidence',
        'evidence',
        'evidence',
      ]),
    );
    expect(got.code).toBe(2);
    expect(got.sent).toEqual([]);
    expect(got.err).toContain('--evidence');
  });

  test('--evidence a --no-evidence --evidence b is a usage error too', async () => {
    const got = await run(
      shell([], { ...base, evidence: 'test:b' }, [
        'sha',
        'lens',
        'severity',
        'text',
        'evidence',
        'evidence',
        'evidence',
      ]),
    );
    expect(got.code).toBe(2);
    expect(got.sent).toEqual([]);
  });

  test('a switch written twice (--outside-diff=true --no-outside-diff) is a usage error, whatever the last one says', async () => {
    const got = await run(
      shell([], { ...base, evidence: 'test:x', 'outside-diff': false }, [
        'sha',
        'lens',
        'severity',
        'text',
        'evidence',
        'outside-diff',
        'outside-diff',
      ]),
    );
    expect(got.code).toBe(2);
    expect(got.sent).toEqual([]);
    expect(got.err).toContain('--outside-diff');
  });

  test('a single option written twice is a usage error even when both carry words', async () => {
    const got = await run(
      shell([], { ...base, text: ['one', 'two'], evidence: 'test:x' }, [
        'sha',
        'lens',
        'severity',
        'text',
        'text',
        'evidence',
      ]),
    );
    expect(got.code).toBe(2);
    expect(got.sent).toEqual([]);
  });

  test('every valid --evidence is kept, in the order written', async () => {
    const got = await run(
      shell([], { ...base, evidence: ['test:first', 'input:{"a":1}', 'goal:G1'] }, [
        'sha',
        'lens',
        'severity',
        'text',
        'evidence',
        'evidence',
        'evidence',
      ]),
    );
    expect(got.code).toBe(0);
    expect(got.sent[0]).toMatchObject({
      body: {
        findings: [
          {
            evidence: [
              { kind: 'test', detail: 'first' },
              { kind: 'input', detail: '{"a":1}' },
              { kind: 'goal', detail: 'G1' },
            ],
          },
        ],
      },
    });
  });
});

describe('fy round show follows the cursors to the end (review round 2)', () => {
  const finding = (n: number): Finding => ({ ...FINDING, id: `fnd-${String(n)}`, text: `finding ${String(n)}` });
  const ruling = (n: number) => ({
    finding: finding(n),
    round: 1,
    ruledBy: 'lead',
    reason: 'fine',
    evidenceSeen: finding(n).evidence,
  });
  const page = (
    findings: readonly number[],
    rulings: readonly number[],
    more: { findings: string | null; rulings: string | null },
  ): RoundsAnswer => ({
    task: 'F12',
    rounds: [1],
    issues: [{ id: 'iss-1', firstRound: 1 }],
    rulings: rulings.map(ruling),
    more,
    round: {
      n: 1,
      headSha: HEAD,
      state: 'reviewing',
      startedAt: 1,
      endedAt: null,
      missed: false,
      checkpoint: null,
      roles: [],
      findings: findings.map(finding),
      verdicts: [],
    },
  });
  const rigPages = (pages: readonly RoundsAnswer[]) => {
    const sent: { query?: Record<string, string> }[] = [];
    const out: string[] = [];
    let at = 0;
    const client = {
      call: async (_route: string, init: { query?: Record<string, string> }) => (sent.push(init), pages[at++]),
    } as unknown as PluginClient;
    const verbs = buildRoundVerbs(client, { out: text => out.push(text), err: () => {}, isTty: false });
    return {
      sent,
      out,
      show: (options: VerbInvocation['options'] = {}) =>
        verbs['round show']({ args: ['F12'], options } as VerbInvocation),
    };
  };

  test('both lists are followed until each ends, the round is pinned after the first page, and a finished list is not asked again', async () => {
    const r = rigPages([
      page([1, 2], [1], { findings: '2', rulings: '1' }),
      page([3], [2], { findings: null, rulings: '2' }),
      page([], [3], { findings: null, rulings: null }),
    ]);
    expect(await r.show({ json: true })).toBe(0);
    expect(r.sent.map(each => each.query)).toEqual([
      undefined,
      { round: '1', findingsAfter: '2', rulingsAfter: '1' },
      { round: '1', findingsAfter: 'end', rulingsAfter: '2' },
    ]);
    const whole = JSON.parse(r.out.join('')) as RoundsAnswer;
    expect(whole.round?.findings.map(each => each.id)).toEqual(['fnd-1', 'fnd-2', 'fnd-3']);
    expect(whole.rulings.map(each => each.finding.id)).toEqual(['fnd-1', 'fnd-2', 'fnd-3']);
    expect(whole.more).toEqual({ findings: null, rulings: null });
  });

  test('the text view lists every finding of every page', async () => {
    const r = rigPages([
      page([1], [], { findings: '1', rulings: null }),
      page([2], [], { findings: null, rulings: null }),
    ]);
    expect(await r.show()).toBe(0);
    expect(r.out.join('')).toContain('finding 1');
    expect(r.out.join('')).toContain('finding 2');
  });

  test('a later page that names no round adds no findings and keeps the first page’s', async () => {
    const later: RoundsAnswer = { ...page([], [2], { findings: null, rulings: null }), round: null };
    const r = rigPages([page([1], [1], { findings: '1', rulings: '1' }), later]);
    expect(await r.show({ json: true })).toBe(0);
    const whole = JSON.parse(r.out.join('')) as RoundsAnswer;
    expect(whole.round?.findings.map(each => each.id)).toEqual(['fnd-1']);
    expect(whole.rulings.map(each => each.finding.id)).toEqual(['fnd-1', 'fnd-2']);
  });

  test('rulings alone can run past the first page when the task has no round yet', async () => {
    const first: RoundsAnswer = { ...page([], [1], { findings: null, rulings: '1' }), round: null };
    const last: RoundsAnswer = { ...page([], [2], { findings: null, rulings: null }), round: null };
    const r = rigPages([first, last]);
    expect(await r.show({ json: true })).toBe(0);
    const whole = JSON.parse(r.out.join('')) as RoundsAnswer;
    expect(whole.round).toBeNull();
    expect(whole.rulings.map(each => each.finding.id)).toEqual(['fnd-1', 'fnd-2']);
    expect(r.sent.map(each => each.query)).toEqual([undefined, { findingsAfter: 'end', rulingsAfter: '1' }]);
  });

  test('a daemon that answers the same cursor again is an error, not an endless loop', async () => {
    const same = page([1], [], { findings: '1', rulings: null });
    const r = rigPages([same, same, same]);
    await expect(r.show()).rejects.toThrow('same page');
  });
});

describe('fy round design', () => {
  const answer: DesignAnswer = { task: 'F12', round: 3, decision: 'redesign', invariant: 'one owner per row' };
  const words = { decision: 'redesign', invariant: 'one owner per row', why: 'three rounds, three doors' };

  test('sends the one answer and prints what was recorded', async () => {
    const r = rig(answer);
    expect(await r.run('round design', ['F12'], words)).toBe(0);
    expect(r.sent[0]?.route).toBe('POST /v1/rounds/:task/design');
    expect(r.sent[0]?.init.params).toEqual({ task: 'F12' });
    expect(r.sent[0]?.init.body).toEqual(words);
    expect(r.out[0]).toBe('redesign recorded for F12 round 3: invariant: one owner per row\n');
  });

  test('a missing task, a missing word or a decision that is neither is usage and sends nothing', async () => {
    const r = rig(answer);
    expect(await r.run('round design', [], words)).toBe(2);
    expect(await r.run('round design', ['F12'], { decision: 'patch' })).toBe(2);
    expect(await r.run('round design', ['F12'], { ...words, decision: 'maybe' })).toBe(2);
    expect(r.sent).toEqual([]);
    expect(r.err.join('')).toContain('--decision patch|redesign, --invariant and --why are all required');
  });
});
