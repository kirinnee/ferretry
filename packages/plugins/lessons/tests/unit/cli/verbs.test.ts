/** `fy lesson …`: what each verb refuses before it asks the daemon, and what it sends and prints when it does ask. */
import { describe, expect, it, test } from 'bun:test';
import { applyPreview, proposal, run, scanEstimate } from './fixtures.ts';

type Options = Readonly<Record<string, string | boolean>>;
const MERGED = { summary: 'merged into an existing lesson (now 3×)', outcome: 'merged', count: 3 };

test.each<[string, readonly string[], Options, string]>([
  // An empty board would look like a real answer, so a typo in a state is refused.
  ['lesson', [], { state: 'pendign' }, '--state must be one of pending, accepted, applied, rejected, not "pendign"'],
  ['lesson ls', [], { all: true, state: 'accepted' }, '--all and --state contradict each other; pass one'],
  ['lesson show', ['  '], {}, 'a proposal id is required'],
  ['lesson accept', [], {}, 'a proposal id is required'],
  ['lesson edit', ['p1', '  '], {}, 'edit needs the replacement rule text'],
  ['lesson categorize', ['p1', 'project'], {}, 'category must be one of global, repo, not "project"'],
  ['lesson scan', [], { estimate: true, start: true }, 'scan once: pass --estimate or --start, not both'],
  ['lesson suggest', ['a rule'], { scope: 'project' }, '--scope is "global" or "repo", not "project".'],
  [
    'lesson suggest',
    ['a rule'],
    {},
    '--scope needs a value: global (every ferret should follow it) or repo (a fact about this project).',
  ],
])('fy %s %j %j is refused in words, and nothing is asked of the daemon', async (verb, args, options, sentence) => {
  expect(await run(verb, args, options)).toEqual({ code: 1, calls: [], out: '', err: `${sentence}\n` });
});

test.each([['x'.repeat(501)], ['   ']])('a rule the contract does not accept is refused by its field', async rule => {
  const refused = await run('lesson suggest', [rule], { scope: 'global' });
  expect([refused.code, refused.calls]).toEqual([1, []]);
  expect(refused.err).toStartWith('rule: ');
});

test.each<[string, readonly string[], Options, unknown]>([
  ['lesson', [], { state: '   ' }, { query: { state: 'pending' } }],
  ['lesson', [], { state: 'accepted' }, { query: { state: 'accepted' } }],
  ['lesson', [], { all: true }, {}],
  [
    'lesson reject',
    [' p1 '],
    { note: ' too narrow ' },
    { params: { id: 'p1' }, body: { action: 'reject', note: 'too narrow' } },
  ],
  ['lesson reject', ['p1'], { note: '   ' }, { params: { id: 'p1' }, body: { action: 'reject' } }],
  ['lesson scan', [], {}, { body: { scope: { kind: 'not-passive' } } }],
  [
    'lesson scan',
    [],
    { ferrets: ' s1 , s2,, s3 ', agent: ' miner ', model: ' opus ' },
    { body: { scope: { kind: 'ferrets', ferretIds: ['s1', 's2', 's3'] }, agent: 'miner', model: 'opus' } },
  ],
])('fy %s %j %j asks %j', async (verb, args, options, init) => {
  const { code, calls } = await run(verb, args, options);
  expect([code, calls.map(call => call.init)]).toEqual([0, [init] as never]);
});

describe('what a person reads', () => {
  it('confirms a verdict with the state the lesson now holds', async () => {
    expect((await run('lesson accept', ['p1'])).out).toContain('accepted p1 — now accepted');
    expect((await run('lesson reopen', ['p1'])).out).toContain('reopened p1');
  });

  it('counts every state together under --all', async () => {
    const board = { 'GET /v1/lessons/proposals': [proposal('p1'), proposal('p2', { state: 'accepted' })] };
    expect((await run('lesson', [], { all: true }, board)).out).toContain('2 proposals');
  });

  it('shows one lesson from the whole board, quotes included, or names the id it could not find', async () => {
    const board = { 'GET /v1/lessons/proposals': [proposal('p1'), proposal('p2')] };
    expect((await run('lesson show', ['p2'], {}, board)).out).toStartWith('p2  [pending]');
    expect((await run('lesson show', ['nope'])).err).toBe('no lesson proposal "nope"\n');
  });

  it('says nothing was written until --yes, then applies with the etag of that preview', async () => {
    const answers = { 'GET /v1/lessons/proposals/:id/apply-preview': applyPreview({ etag: 'etag-9' }) };
    const shown = await run('lesson apply', ['p1'], {}, answers);
    expect(shown.calls).toHaveLength(1);
    expect(shown.out).toContain('nothing written yet');
    expect(shown.out).toContain('fy lesson apply p1 --yes');
    const applied = await run('lesson apply', ['p1'], { yes: true }, answers);
    expect(applied.calls[1]?.init).toEqual({ params: { id: 'p1' }, body: { etag: 'etag-9' } });
    expect(applied.out).toContain('applied p1 — now applied');
  });

  it('says how to start the scan it estimated, and how many ferrets are beyond its limit', async () => {
    const beyond = { 'POST /v1/lessons/scan/estimate': scanEstimate({ beyondLimit: 7 }) };
    const { out } = await run('lesson scan', [], {}, beyond);
    expect(out).toContain('re-run with --start');
    expect(out).toContain('7 more beyond this scan’s limit — scan again afterwards');
    expect((await run('lesson scan', [], { start: true })).out).toContain('scan scan-1');
  });

  it.each([
    ['lesson', '1 pending proposal'],
    ['lesson status', 'lessons are enabled'],
    ['lesson config', 'miner: miner'],
    ['lesson run', 'run run-7'],
    ['lesson patch', 'the daemon never writes it'],
  ])('fy %s says "%s", and under --json prints the protocol payload instead', async (verb, words) => {
    expect((await run(verb, ['p1'])).out).toContain(words);
    const { out, code } = await run(verb, ['p1'], { json: true });
    expect([code, typeof JSON.parse(out)]).toEqual([0, 'object']);
  });

  it.each<[string, readonly string[], Options, Readonly<Record<string, unknown>>, unknown]>([
    ['lesson', [], {}, {}, [proposal('p1')]],
    ['lesson show', ['p1'], {}, {}, proposal('p1')],
    ['lesson accept', ['p1'], {}, {}, proposal('p1', { state: 'accepted' })],
    ['lesson suggest', ['a rule'], { scope: 'global' }, { 'POST /v1/lessons/suggest': MERGED }, MERGED],
  ])('fy %s %j --json prints exactly what the daemon answered', async (verb, args, options, answers, payload) => {
    const { code, out } = await run(verb, args, { ...options, json: true }, answers);
    expect([code, JSON.parse(out)]).toEqual([0, payload]);
  });

  it('prints the daemon’s own refusal and exits 1', async () => {
    const refused = await run('lesson status', [], {}, { 'GET /v1/lessons/status': { error: 'nope' } });
    expect([refused.code, refused.out]).toEqual([1, '']);
    expect(refused.err).not.toBe('');
  });
});
