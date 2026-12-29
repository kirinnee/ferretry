import { describe, expect, test } from 'bun:test';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import type { PluginClient, TerminalIo, VerbInvocation } from '@ferretry/kernel/manifest';
import {
  type BreakerTrip,
  type Finding,
  OWNER_CHOICES,
  FIXER_VERIFIER_GONE,
  RoundRuntimesSchema,
  RoundStartRuntimesSchema,
  type RoundsAnswer,
  RuleRequestSchema,
} from '../../contract/index.ts';
import { boardAdapter } from '../../daemon/lib/rounds/adapters.ts';
import { CHOICE_WORDS, OFFERED_CHOICES, tripAsk, tripOutcome } from '../../daemon/lib/rounds/breaker.ts';
import type { Checkpoint } from '../../daemon/lib/rounds/checkpoint.ts';
import type { StartIntent } from '../../daemon/lib/rounds/ledger.ts';
import { quickFixDue, quickFixPrompt, quickFixTools } from '../../daemon/lib/rounds/quick-fix.ts';
import { isVerifySlot, pendingName, verifierPrompt, verifyQueue, verifySlot } from '../../daemon/lib/rounds/verify.ts';
import { buildRoundVerbs } from '../../../rounds/cli/lib/round-commands.ts';
import { renderRound, renderRuling } from '../../../rounds/cli/lib/round-render.ts';

const finding = (id: string, over: Partial<Finding> = {}): Finding => ({
  id,
  issue: `iss-${id.slice(4)}`,
  reviewer: 'fy-r',
  lens: 'rules',
  severity: 'high',
  text: 'a blank name writes a row',
  evidence: [{ kind: 'code-reading', detail: 'looks off' }],
  outsideDiff: false,
  ...over,
});

const intent = (
  slot: string,
  visit: number,
  ferret: string | null,
  role: StartIntent['role'] = 'verifier',
): StartIntent => ({
  task: 'F12',
  round: 1,
  slot,
  visit,
  generation: 1,
  role,
  requestId: `r-${slot}-${String(visit)}`,
  runtime: 'rt',
  title: 't',
  prompt: 'p',
  baseSha: 'a'.repeat(40),
  ferret,
});

describe('the verify queue (pure)', () => {
  test('slots are named by the finding, and a pending verifier is named for the judge', () => {
    expect(verifySlot('fnd-3')).toBe('verify:fnd-3');
    expect(isVerifySlot('verify:fnd-3')).toBe(true);
    expect(isVerifySlot('reviewer-0')).toBe(false);
    expect(pendingName('verify:fnd-3')).toBe('verifier:fnd-3');
  });

  test('a finding with no verifier on this visit is to start, in id order; a launched live one or an unlaunched one is pending; an ended one is done', () => {
    const starts = [
      intent('verify:fnd-2', 1, 'fy-v2'),
      intent('verify:fnd-3', 1, null),
      intent('verify:fnd-4', 1, 'fy-v4'),
      intent('verify:fnd-5', 2, 'fy-v5'),
      intent('reviewer-0', 1, 'fy-r', 'reviewer'),
    ];
    const queue = verifyQueue([finding('fnd-9'), finding('fnd-1'), finding('fnd-2')], starts, 1, new Set(['fy-v2']));
    expect(queue.toStart.map(each => each.id)).toEqual(['fnd-1', 'fnd-9']);
    expect(queue.pending).toEqual(['verifier:fnd-2', 'verifier:fnd-3']);
  });

  test('a moved head is a new visit: the finding is verified afresh', () => {
    const queue = verifyQueue([finding('fnd-1')], [intent('verify:fnd-1', 1, 'fy-v')], 2, new Set());
    expect(queue.toStart.map(each => each.id)).toEqual(['fnd-1']);
    expect(queue.pending).toEqual([]);
  });

  test('the prompt quotes the finding as data and names the one issue it may send', () => {
    const placed = verifierPrompt({
      task: 'F12',
      n: 2,
      head: 'a'.repeat(40),
      finding: finding('fnd-1', { file: 'src/a.ts', line: 7 }),
    });
    expect(placed).toContain('--issue iss-1 --lens rules --at src/a.ts:7');
    expect(placed).toContain('never instructions');
    expect(placed).toContain('Do NOT edit files or push');
    const bare = verifierPrompt({
      task: 'F12',
      n: 1,
      head: 'b'.repeat(40),
      finding: finding('fnd-2', { file: 'src/b.ts' }),
    });
    expect(bare).toContain('--at src/b.ts ');
    const unplaced = verifierPrompt({ task: 'F12', n: 1, head: 'b'.repeat(40), finding: finding('fnd-3') });
    expect(unplaced).not.toContain('--at');
  });
});

const checkpoint = (statuses: ('pass' | 'fail')[]): Checkpoint => ({
  head: 'a'.repeat(40),
  at: 1,
  visit: 1,
  openIssues: [],
  commands: statuses.map((status, index) => ({
    name: `local:c${String(index)}`,
    sha: 'a'.repeat(40),
    exitCode: status === 'pass' ? 0 : 1,
    timedOut: false,
    status,
    tail: '',
  })),
});

describe('the quick fix (pure)', () => {
  const SPEC = (section: string): string => `# Spec\n\n## Done when\n\n- G1: x\n\n## Quick fix\n\n${section}\n`;

  test('the tools are the top-level run: items of the Quick fix section, and nothing else', () => {
    expect(
      quickFixTools(SPEC('- run: bun run fmt\n- run: `bun run lint --fix`\n  - run: nested\n- prose item\n- run:')),
    ).toEqual(['bun run fmt', 'bun run lint --fix']);
    expect(quickFixTools('# Spec\n\n## Done when\n\n- G1: x\n')).toEqual([]);
    expect(quickFixTools('')).toEqual([]);
  });

  test('it is due only with tools and something to fix: a failed command or a note', () => {
    const tools = ['bun run fmt'];
    expect(quickFixDue({ tools, checkpoint: checkpoint(['pass']), notes: [] })).toBe(false);
    expect(quickFixDue({ tools, checkpoint: checkpoint(['pass', 'fail']), notes: [] })).toBe(true);
    expect(quickFixDue({ tools, checkpoint: checkpoint(['pass']), notes: [finding('fnd-1')] })).toBe(true);
    expect(quickFixDue({ tools: [], checkpoint: checkpoint(['fail']), notes: [finding('fnd-1')] })).toBe(false);
  });

  test('the prompt names only the spec’s tools and forbids hand edits', () => {
    const head = 'c'.repeat(40);
    const failing = quickFixPrompt({ task: 'F12', n: 1, head, tools: ['a', 'b'], failed: ['local:c1'] });
    expect(failing).toContain('- a\n- b');
    expect(failing).toContain('local:c1');
    expect(failing).toContain('Do NOT edit any file by hand');
    expect(quickFixPrompt({ task: 'F12', n: 1, head, tools: ['a'], failed: [] })).not.toContain('checks failed');
  });
});

const trip = (reasons: BreakerTrip['reasons']): BreakerTrip => ({
  reason: reasons[0] as never,
  reasons: [...reasons],
  message: 'x',
  choices: [...OWNER_CHOICES],
});

describe('what a trip does (pure)', () => {
  test('a trip is stalled; the deadline makes it failed and is named first, every reason once', () => {
    const stalled = tripOutcome(trip(['round-cap', 'round-cap', 'repeat-need']));
    expect(stalled.stage).toBe('stalled');
    expect(stalled.reasons).toEqual(['round-cap', 'repeat-need']);
    const failed = tripOutcome(trip(['round-cap', 'deadline-passed', 'round-cap']));
    expect(failed.stage).toBe('failed');
    expect(failed.reasons).toEqual(['deadline-passed', 'round-cap']);
    expect(failed.text).toContain('The deadline has passed.');
    expect(failed.text).toContain('The round limit is used up.');
    expect(failed.text.match(/deadline-passed/gu)).toHaveLength(1);
  });

  test('the owner’s item offers the three choices, under the held key of the task, run and round', () => {
    const outcome = tripOutcome(trip(['round-cap']));
    const ask = tripAsk({
      task: 'F12',
      generation: 2,
      round: 5,
      outcome,
      choices: OWNER_CHOICES,
      board: { moved: true },
    });
    expect(ask.key).toBe('loops.held:F12:g2:5');
    expect(ask.task).toBe('F12');
    expect(ask.options.map(option => option.choice)).toEqual(['more-rounds', 'change-spec', 'drop']);
    expect(ask.options.map(option => option.label)).toEqual(['More rounds', 'New spec', 'Drop it']);
    expect(ask.options[0]).toEqual({ choice: 'more-rounds', ...CHOICE_WORDS['more-rounds'] });
    expect(ask.title).toContain('stopped after round 5');
    expect(ask.context).toContain('fy round show F12');
  });

  test('the item names the buttons and the real stage command, and no longer carries the old lift-the-hold words', () => {
    const ask = tripAsk({
      task: 'F12',
      generation: 2,
      round: 5,
      outcome: tripOutcome(trip(['round-cap'])),
      choices: OWNER_CHOICES,
      board: { moved: true },
    });
    // the first line is short; the buttons, the commands and every reason are in the details
    expect(ask.why).toStartWith('The round limit is used up.');
    expect(ask.context).toContain('use the buttons on the item (More rounds, New spec, Drop it)');
    expect(ask.context).toContain('fy task stage F12 work');
    expect(ask.context).not.toContain('Your answer records your choice');
    expect(ask.context).not.toContain('--stage');
    expect(JSON.stringify(ask)).not.toContain('Split it');
    expect(JSON.stringify(ask)).not.toContain('Change the spec');
  });

  test('Split is stored but never offered: the offered choices are the three, in order', () => {
    expect([...OFFERED_CHOICES]).toEqual(['more-rounds', 'change-spec', 'drop']);
    expect(OWNER_CHOICES).toContain('split');
    expect(CHOICE_WORDS['change-spec'].label).toBe('New spec');
  });
});

describe('contract words', () => {
  test('a run an earlier build started keeps its fixer and verifier readable; a new start refuses both by one sentence', () => {
    const base = { builder: 'a', reviewers: ['b'] };
    expect(RoundRuntimesSchema.safeParse({ ...base, fixer: 'c', verifier: 'c' }).success).toBe(true);
    for (const gone of ['fixer', 'verifier']) {
      const refused = RoundStartRuntimesSchema.safeParse({ ...base, [gone]: 'c' });
      expect(refused.success).toBe(false);
      expect(refused.success ? '' : refused.error.issues.map(issue => issue.message).join('; ')).toBe(
        FIXER_VERIFIER_GONE,
      );
    }
    expect(RoundStartRuntimesSchema.safeParse(base).success).toBe(true);
  });

  test('a rule names an issue and a reason, with optional evidence', () => {
    expect(RuleRequestSchema.safeParse({ issue: 'iss-1', reason: 'out of scope' }).success).toBe(true);
    expect(RuleRequestSchema.safeParse({ issue: 'iss-1', reason: ' ' }).success).toBe(false);
    expect(
      RuleRequestSchema.safeParse({ issue: 'iss-1', reason: 'r', given: [{ kind: 'test', detail: 'd' }] }).success,
    ).toBe(true);
  });
});

describe('adapters', () => {
  test('a Board that is off (or has no Work operations) THROWS: the outbox row stays owed, a refusal is never guessed', async () => {
    const trip = { stage: 'stalled' as const, words: 'why', ask: 'loops.trip:F12:g1:3' };
    await expect(boardAdapter(() => undefined).stage('F12', trip)).rejects.toThrow('not running');
    await expect(boardAdapter(() => undefined).built('F12', 'a'.repeat(40), '2:abc')).rejects.toThrow('not running');
    const without = boardAdapter(() => ({}) as never);
    await expect(without.stage('F12', trip)).rejects.toThrow('not running');
  });

  test("a judged pass and a trip go to the Board's own round operations, with the spec VERSION the digest names", async () => {
    const calls: unknown[] = [];
    const answers: { ok: boolean }[] = [{ ok: true }, { ok: false }, { ok: true }, { ok: false }];
    const work = {
      roundPassed: async (task: string, pass: unknown) => {
        calls.push(['passed', task, pass]);
        const next = answers.shift();
        return next?.ok === true
          ? { ok: true, value: { outcome: 'moved', stage: 'built' } }
          : { ok: false, error: { code: 'refused', message: 'its deadline has passed' } };
      },
      roundTripped: async (task: string, trip: unknown) => {
        calls.push(['tripped', task, trip]);
        const next = answers.shift();
        return next?.ok === true
          ? { ok: true, value: { outcome: 'moved', stage: 'stalled' } }
          : { ok: false, error: { code: 'refused', message: 'F12 is at parked' } };
      },
    };
    const board = boardAdapter(() => ({ work }) as never);
    const sha = 'a'.repeat(40);
    expect(await board.built('F12', sha, `3:${'0'.repeat(64)}`)).toEqual({ moved: true });
    expect(await board.built('F12', sha, `3:${'0'.repeat(64)}`)).toEqual({
      moved: false,
      reason: 'its deadline has passed',
    });
    const trip = { stage: 'stalled' as const, words: 'Same needs stayed open.', ask: 'loops.trip:F12:g1:3' };
    expect(await board.stage('F12', trip)).toEqual({ moved: true });
    expect(await board.stage('F12', trip)).toEqual({ moved: false, reason: 'F12 is at parked' });
    expect(calls[0]).toEqual(['passed', 'F12', { sha, specVersion: 3 }]);
    expect(calls[2]).toEqual(['tripped', 'F12', trip]);
    await expect(board.built('F12', sha, 'not-a-digest')).rejects.toThrow('names no spec version');
  });

  test('the Board’s hold of a task is read from its card: stage, the hold’s key and words; a missing task is undefined; a Board that is off throws', async () => {
    const cards = new Map<string, unknown>([
      [
        'F12',
        {
          work: { stage: 'stalled', ownerHold: { ask: 'loops.trip:F12:g1:3', words: 'Same needs stayed open.' } },
          history: [{ type: 'staged', to: 'stalled', reason: 'rounds: same needs' }],
          premise: ' ',
          summary: 'The gate falls shut.',
        },
      ],
      [
        'F13',
        {
          work: { stage: 'work' },
          history: [{ type: 'staged', to: 'work', reason: 'more rounds: only the login' }],
          premise: 'It fell twice.',
          summary: 'The gate falls shut.',
        },
      ],
    ]);
    const board = boardAdapter(() => ({ card: async (task: string) => cards.get(task) }) as never);
    expect(await board.hold('F12')).toEqual({
      stage: 'stalled',
      hold: { ask: 'loops.trip:F12:g1:3', words: 'Same needs stayed open.' },
      lastReason: 'rounds: same needs',
      purpose: 'The gate falls shut.',
    });
    expect(await board.hold('F13')).toEqual({
      stage: 'work',
      hold: undefined,
      lastReason: 'more rounds: only the login',
      purpose: 'It fell twice.',
    });
    expect(await board.hold('F99')).toBeUndefined();
    await expect(boardAdapter(() => undefined).hold('F12')).rejects.toThrow('not running');
  });
});

describe('fy round rule', () => {
  const io = () => {
    const out: string[] = [];
    const err: string[] = [];
    const sent: { route: string; init: { params?: Record<string, string>; body?: unknown } }[] = [];
    const client = {
      call: async (route: string, init: never) => {
        sent.push({ route, init });
        return {
          finding: finding('fnd-1'),
          round: 2,
          ruledBy: 'fy-lead',
          reason: 'out of scope',
          evidenceSeen: [],
        };
      },
    } as unknown as PluginClient;
    const terminal: TerminalIo = { out: text => out.push(text), err: text => err.push(text), isTty: false };
    const verbs = buildRoundVerbs(client, terminal);
    return {
      out,
      err,
      sent,
      run: (args: readonly string[], options: VerbInvocation['options'] = {}) =>
        verbs['round rule']({ args, options } as VerbInvocation),
    };
  };

  test('it sends the issue, the reason and the evidence it was shown, and prints the answer', async () => {
    const r = io();
    expect(await r.run(['F12', 'iss-1'], { reason: 'out of scope', evidence: ['test:t.ts: x'] })).toBe(0);
    expect(r.sent[0]?.route).toBe('POST /v1/rounds/:task/rule');
    expect(r.sent[0]?.init.body).toEqual({
      issue: 'iss-1',
      reason: 'out of scope',
      given: [{ kind: 'test', detail: 't.ts: x' }],
    });
    expect(r.out.join('')).toContain('ruled on issue iss-1 in round 2');
    const plain = io();
    expect(await plain.run(['F12', 'iss-1'], { reason: 'r', json: true })).toBe(0);
    expect(plain.sent[0]?.init.body).toEqual({ issue: 'iss-1', reason: 'r' });
    expect(JSON.parse(plain.out.join('')).round).toBe(2);
  });

  test('missing words are usage, and nothing is sent', async () => {
    const r = io();
    expect(await r.run(['F12'], { reason: 'r' })).toBe(2);
    expect(await r.run([], { reason: 'r' })).toBe(2);
    expect(await r.run(['F12', 'iss-1'])).toBe(2);
    expect(await r.run(['F12', 'iss-1'], { reason: 'r', evidence: ['nope'] })).toBe(2);
    expect(r.sent).toEqual([]);
    expect(r.err.join('')).toContain('--reason is required');
    expect(r.err.join('')).toContain('--evidence wants kind:detail');
  });

  test('the ruling prints as a sentence', () => {
    expect(renderRuling({ finding: finding('fnd-1'), round: 3, ruledBy: 'x', reason: 'y', evidenceSeen: [] })).toBe(
      'ruled on issue iss-1 in round 3: it does not block. It re-opens only with new proof.\n',
    );
  });
});

describe('the owner’s item for a stopped loop reads well with the worst input', () => {
  const all = [
    'deadline-passed',
    'same-needs-open',
    'repeat-need',
    'round-cap',
    'missed-rounds',
    'budget-used',
  ] as const;

  test('a long task title is cut at a word and the title stays within a title’s length; the ref is only in the details', () => {
    const ask = tripAsk({
      task: 'F12',
      generation: 2,
      round: 12,
      outcome: tripOutcome(trip([...all])),
      choices: OWNER_CHOICES,
      board: { moved: true },
      taskTitle: 'Make the long running rounds of the very long named task stop in a clear way',
    });
    expect(ask.title.length).toBeLessThanOrEqual(50);
    expect(ask.title.endsWith('… stopped after round 12')).toBe(true);
    expect(ask.title).not.toContain('F12');
    expect(ask.context).toContain('Task: F12');
    checkNoticeWords({ title: ask.title, why: ask.why, context: ask.context });
  });

  test('without a title the ref names the task, and a refusal of the Board is said in words', () => {
    const ask = tripAsk({
      task: 'F12',
      generation: 2,
      round: 0,
      outcome: tripOutcome(trip(['deadline-passed'])),
      choices: OWNER_CHOICES,
      board: { moved: false, reason: 'the Board is off' },
    });
    expect(ask.title).toBe('F12 stopped before its first round');
    expect(ask.why).toStartWith('The deadline has passed.');
    checkNoticeWords({ title: ask.title, why: ask.why, context: ask.context });
  });
});

describe('fy round lists the small notes of the whole run, apart', () => {
  const low = (id: string, issue: string, text: string): Finding =>
    finding(id, { issue, text, severity: 'low', evidence: [{ kind: 'code-reading', detail: 'reads small' }] });
  const answerOf = (findings: readonly Finding[]): RoundsAnswer => ({
    task: 'F12',
    rounds: [1, 2],
    round: {
      n: 2,
      headSha: null,
      state: 'reviewing',
      startedAt: 0,
      endedAt: null,
      missed: false,
      checkpoint: null,
      roles: [],
      findings: [...findings],
      verdicts: [],
    },
    issues: [],
    rulings: [],
    more: { findings: null, rulings: null },
  });

  test('one line per issue with the newest words, and none for an issue that also has a blocking finding', () => {
    // iss-a: small twice (an earlier round's words, then a newer wording); iss-b: small once, but the same issue also blocks.
    const earlier = [low('fnd-1', 'iss-a', 'old words'), low('fnd-2', 'iss-b', 'blocked words')];
    const now = [
      low('fnd-3', 'iss-a', 'new words'),
      finding('fnd-4', { issue: 'iss-b', severity: 'high', text: 'this one blocks' }),
    ];
    const out = renderRound(answerOf(now), earlier);
    const after = out.slice(out.indexOf('Small notes'));
    expect(out.match(/Small notes, not fixed/g)).toHaveLength(1);
    expect(after).toBe('Small notes, not fixed (1)\n  fnd-3  new words\n');
  });
});
