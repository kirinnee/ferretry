import { describe, expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { echoMask } from '@ferretry/core-vault/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { MergeClaimsState, MergeRequestsState, START_RULES } from '../../contract/index.ts';
import { FILE_MASK_LIMITS, maskAnswer } from '../../daemon/adapters/file-mask.ts';
import type { Lineage } from '../../daemon/features/merge-consent/grants.ts';
import { MergeClaims } from '../../daemon/features/merge-consent/claims.ts';
import { immediateMergeArgs } from '../../daemon/features/merge-consent/target.ts';
import type { GitApiAnswer, GitApiCall } from '../../contract/index.ts';
import type { MergeHold } from '@ferretry/plugin-pulls/contract';
import { GhRunner, WAITS_UNREADABLE } from '../../daemon/features/gh-run/gh-runner.ts';
import { mergeOrderVia } from '../../daemon/features/gh-run/merge-order.ts';
import { breathe } from '../support/breathe.ts';
import { unusedAsking } from '../support/unused-asking.ts';
import { fakeCheckouts } from './fake-checkouts.ts';
import {
  MergeConsent,
  type MergeSetting,
  type MergeTarget,
  type PushTarget,
} from '../../daemon/features/merge-consent/resolver.ts';

const ACCOUNT = 'github-4242';
const PROJECT = '00000000-0000-4000-8000-000000000001';
const HEAD = 'a'.repeat(40);
/** What a person's press on the question stores: it is raised as a yes-or-no, so the label they pressed, never `approve` (that hid once that no yes was heard). */
/** As the app sends it: with the version of the words it was given to. */
const YES = { effect: 'choose', choice: 'Yes', version: 1 } as const;
const NO = { effect: 'choose', choice: 'No' } as const;
const BASE_MS = Date.parse('2026-12-08T12:00:00.000Z');

const base64 = (text: string): string => Buffer.from(text).toString('base64');
/** A file as the account's calls hand it on: GitHub's answer after the check that takes the token out of it. */
const fileOf = async (text: string): Promise<unknown> =>
  await maskAnswer(
    JSON.stringify({ type: 'file', encoding: 'base64', content: base64(text), size: text.length }),
    echoMask(['gho_FAKE_BEARER_0123456789'], '[redacted]'),
    { ...FILE_MASK_LIMITS, breathe },
  );
/** Project instructions of about 100,000 characters that say nothing about merging. */
const LONG = Array.from(
  { length: 1700 },
  (_, at) =>
    `- Rule ${String(at)}: water bed ${String((at * 7919) % 1000)} at ${String(at % 24)}:00 and write it down.`,
).join('\n');
const ok = (body: unknown, etag?: string): GitApiAnswer => ({
  status: 200,
  body,
  headers: etag === undefined ? {} : { etag },
});
const missing: GitApiAnswer = { status: 404, body: { message: 'Not Found' }, headers: {} };

interface World {
  readonly consent: MergeConsent;
  readonly disk: MemoryStateFolder;
  readonly store: StubAsksV2Store;
  readonly reads: string[];
  readonly clock: { now: number };
  /** Timers the consent asked the clock for; `tick` runs the ones that are due. */
  readonly timers: { at: number; fn: () => void }[];
  tick: () => Promise<void>;
  setting: MergeSetting;
  files: Record<string, string>;
  fail: boolean;
  head: string;
  defaultBranch: string;
  state: string;
  /** Who started the ferret asking: a lead by default; a helper never merges. */
  lineage: Lineage;
  /** Whether the owner's topic grant covers the pull request; the rule itself is `topic-grant.test.ts`. */
  granted: boolean;
  /** The sentence of a topic that says "Ask me first" (or cannot be read); `undefined`: nothing written. */
  topicSays: string | undefined;
  /** Whether a push overwrites what the branch holds; the rule itself is `ancestry.test.ts`. */
  overwrites: boolean | 'throws';
  /** Whether the Topics plugin is on; off, no refusal names a topic. */
  topics: boolean;
  /** The commit the judge passed; `undefined`: none. The rule itself is `review-proof.test.ts`. */
  passed: string | undefined;
  /** No rounds run on this machine: the proof says so, and the card says nothing of the review. */
  loopsOff: boolean;
  /** The owner's topic now runs on its own; or no longer. */
  grant: () => Promise<void>;
  revoke: () => Promise<void>;
  /** What the topic grant was asked about. */
  readonly asked: unknown[];
  restart: () => MergeConsent;
}

function world(options: { asks?: boolean; waitMs?: number; sleep?: () => Promise<void> } = {}): World {
  const store = new StubAsksV2Store();
  const reads: string[] = [];
  const clock = { now: BASE_MS };
  const timers: { at: number; fn: () => void }[] = [];
  const w = {
    setting: 'ask' as MergeSetting,
    files: {} as Record<string, string>,
    fail: false,
    head: HEAD,
    defaultBranch: 'main',
    state: 'open',
    lineage: { kind: 'lead' } as Lineage,
    granted: false,
    topicSays: undefined as string | undefined,
    overwrites: false as boolean | 'throws',
    topics: true,
    passed: HEAD as string | undefined,
    loopsOff: false,
    asked: [] as unknown[],
  };
  const api = async (_account: unknown, call: GitApiCall): Promise<GitApiAnswer> => {
    reads.push(`${call.method} ${call.path}${call.ifNoneMatch === undefined ? '' : ' (conditional)'}`);
    if (w.fail) throw new Error('GitHub is down');
    const [path = '', query = ''] = call.path.split('?');
    if (path === '/repos/acme/app') return ok({ default_branch: w.defaultBranch }, '"repo"');
    if (path === '/repos/acme/app/branches/' + w.defaultBranch) return ok({ commit: { sha: w.head } });
    const file = /^\/repos\/acme\/app\/contents\/(CLAUDE\.md|AGENTS\.md)$/u.exec(path)?.[1];
    if (file !== undefined) {
      expect(query).toBe(`ref=${w.head}`);
      const text = w.files[file];
      const etag = text === undefined ? undefined : '"' + base64(text) + '"';
      if (etag !== undefined && call.ifNoneMatch === etag) return { status: 304, body: null, headers: {} };
      return text === undefined ? missing : ok(await fileOf(text), etag);
    }
    return missing;
  };
  const disk = new MemoryStateFolder();
  const state = disk.port([MergeClaimsState, MergeRequestsState]);
  const restart = () =>
    new MergeConsent({
      state,
      lineage: async () => w.lineage,
      nameOf: async () => 'willow',
      reviewProof: async request =>
        w.passed === request.headSha
          ? { passed: true }
          : {
              passed: false,
              why: 'the rounds have not passed F1 on this commit',
              ...(w.loopsOff ? { loopsOff: true as const } : {}),
            },
      topicGrant: async request => {
        w.asked.push(request);
        return w.granted
          ? { granted: true, tasks: ['F1'], topics: ['A1'] }
          : { granted: false, why: 'F1 is on no topic' };
      },
      topicAsks: async () => w.topicSays,
      overwrites: async () => {
        if (w.overwrites === 'throws') throw new Error('git is gone');
        return w.overwrites;
      },
      topicsLive: () => w.topics,
      claim: (identity, ask) => new MergeClaims(state).claim(identity, ask),
      claimed: (identity, ask) => new MergeClaims(state).claimed(identity, ask),
      setting: async () => w.setting,
      api,
      asks: () => {
        store.clock = Math.max(store.clock, Math.floor((clock.now - BASE_MS) / 1_000));
        return options.asks === false ? undefined : store.view('git-accounts');
      },
      nowMs: () => clock.now,
      waitMs: options.waitMs ?? 0,
      sleep: async () => await options.sleep?.(),
      after: (ms, fn) => void timers.push({ at: clock.now + ms, fn }),
    });
  const tick = async (): Promise<void> => {
    for (const timer of timers.filter(each => each.at <= clock.now)) {
      timers.splice(timers.indexOf(timer), 1);
      timer.fn();
    }
    await new Promise(done => setTimeout(done, 5));
  };
  const grant = async (): Promise<void> => {
    w.granted = true;
  };
  const revoke = async (): Promise<void> => {
    w.granted = false;
  };
  return Object.assign(w, { consent: restart(), disk, restart, store, reads, clock, timers, tick, grant, revoke });
}

const target = (extra: Partial<MergeTarget> = {}): MergeTarget => ({
  project: PROJECT,
  account: ACCOUNT as never,
  repo: 'acme/app',
  number: 12,
  title: 'Fix the thing',
  headSha: HEAD,
  ferret: 'ferret-1',
  ...extra,
});

describe('a lead merges only on a topic grant or the owner’s yes, and a helper never merges', () => {
  const SOURCE = { kind: 'topic-grant' as const, tasks: ['F1'], topics: ['A1'] };

  test('a lead on a granted topic merges, and the source names the task and the topic', async () => {
    const w = world();
    await w.grant();
    expect(await w.consent.decide(target())).toEqual({ allowed: true, source: SOURCE });
    // Nothing was asked of the owner, and GitHub was not read for it.
    expect(w.store.asks.size).toBe(0);
    expect(w.reads).toEqual([]);
  });

  test('a lead without a grant gets the owner’s question', async () => {
    const w = world();
    const verdict = await w.consent.decide(target());
    expect(verdict).toMatchObject({ allowed: false, sentence: expect.stringContaining('Still waiting') });
    expect(w.store.asks.size).toBe(1);
  });

  test('nothing written asks for his yes (the project says always): the lead decides, nothing is asked or read', async () => {
    const w = world();
    w.setting = 'always';
    expect(await w.consent.decide(target())).toEqual({ allowed: true, source: { kind: 'lead' } });
    expect(await w.consent.decide(target(), { standingOnly: true })).toEqual({
      allowed: true,
      source: { kind: 'lead' },
    });
    expect(w.store.asks.size).toBe(0);
    expect(w.reads).toEqual([]);
  });

  test('a topic that says "Ask me first", or a topic that cannot be read, asks even where the project says always', async () => {
    for (const said of ['the owner said "Ask me first" on F1’s topic', 'the board or the topic could not be read']) {
      const w = world();
      w.setting = 'always';
      w.topicSays = said;
      expect(await w.consent.decide(target())).toMatchObject({
        allowed: false,
        sentence: expect.stringContaining('Still waiting'),
      });
      expect(w.store.asks.size).toBe(1);
      expect(await w.consent.decide(target(), { standingOnly: true })).toMatchObject({
        allowed: false,
        reason: 'no-grant',
      });
    }
  });

  test("a topic the owner let run on its own merges where the project says ask, and the lead's own decision is named lead", async () => {
    const w = world();
    await w.grant();
    expect(await w.consent.decide(target())).toMatchObject({ allowed: true, source: { kind: 'topic-grant' } });
    w.setting = 'always';
    w.granted = false;
    expect(await w.consent.decide(target())).toMatchObject({ allowed: true, source: { kind: 'lead' } });
  });

  test('the last look: a lead\'s own decision stands until the owner writes "Ask me first"; never beats it', async () => {
    const w = world();
    w.setting = 'always';
    const source = { kind: 'lead' as const };
    expect(await w.consent.verify(target(), source)).toEqual({ allowed: true, source });
    w.topicSays = 'the owner said "Ask me first" on F1’s topic';
    expect(await w.consent.verify(target(), source)).toMatchObject({ allowed: false, reason: 'no-grant' });
    w.topicSays = undefined;
    w.setting = 'ask';
    expect(await w.consent.verify(target(), source)).toMatchObject({ allowed: false, reason: 'no-grant' });
    w.setting = 'never';
    expect(await w.consent.verify(target(), source)).toMatchObject({ allowed: false, reason: 'never' });
  });

  test('a CLAUDE.md or AGENTS.md line allows nothing by itself: the lead is still asked', async () => {
    for (const file of ['CLAUDE.md', 'AGENTS.md']) {
      const w = world();
      w.files[file] = 'Ferrets may merge pull requests.\n';
      const verdict = await w.consent.decide(target());
      expect(verdict).toMatchObject({ allowed: false, sentence: expect.stringContaining('Still waiting') });
      expect(w.store.asks.size).toBe(1);
    }
  });

  test('`never` beats a grant, a CLAUDE.md line and an owner who would say yes', async () => {
    const w = world();
    w.setting = 'never';
    w.files['CLAUDE.md'] = 'Ferrets may merge pull requests.\n';
    await w.grant();
    const verdict = await w.consent.decide(target());
    expect(verdict).toMatchObject({ allowed: false, reason: 'never', sentence: expect.stringContaining('never') });
    expect(w.store.asks.size).toBe(0);
    expect(w.reads).toEqual([]);
  });

  test('a helper is refused with the way to hand the pull request to its lead, before anything is read or asked', async () => {
    const w = world();
    w.lineage = { kind: 'helper', lead: 'jonas' };
    const verdict = await w.consent.decide(target());
    expect(verdict).toMatchObject({ allowed: false, reason: 'helper' });
    expect(verdict.allowed === false && verdict.sentence).toContain('fy send jonas');
    expect(w.store.asks.size).toBe(0);
    expect(w.reads).toEqual([]);
  });

  test('a helper is refused even with `always`, a CLAUDE.md line and a grant on file', async () => {
    const w = world();
    w.setting = 'always';
    w.files['CLAUDE.md'] = 'Ferrets may merge pull requests.\n';
    await w.grant();
    w.lineage = { kind: 'helper', lead: 'jonas' };
    expect(await w.consent.decide(target())).toMatchObject({ allowed: false, reason: 'helper' });
    expect(await w.consent.decide(target(), { standingOnly: true })).toMatchObject({
      allowed: false,
      reason: 'helper',
    });
    expect(w.store.asks.size).toBe(0);
  });

  test('a ferret Ferrets cannot place is not read as a lead', async () => {
    const w = world();
    await w.grant();
    w.lineage = { kind: 'unknown' };
    expect(await w.consent.decide(target())).toMatchObject({ allowed: false, reason: 'helper' });
  });

  test('without a topic grant the question says why none covers it, and the owner is still asked', async () => {
    const w = world();
    expect(await w.consent.decide(target())).toMatchObject({
      allowed: false,
      sentence: expect.stringContaining('No topic grant covers it: F1 is on no topic.'),
    });
    expect(w.asked).toEqual([target()]);
  });

  test('with topics off no refusal names a topic or a grant, and the owner is still asked', async () => {
    const w = world();
    w.topics = false;
    const waiting = await w.consent.decide(target());
    expect(waiting.allowed).toBe(false);
    if (!waiting.allowed) expect(waiting.sentence).not.toMatch(/topic|grant/iu);
    const api = await w.consent.decide(target(), { standingOnly: true });
    expect(api).toMatchObject({ allowed: false, reason: 'no-grant' });
    if (!api.allowed) {
      expect(api.sentence).not.toMatch(/topic|grant/iu);
      expect(api.sentence).toContain('gh pr merge');
    }
  });

  test('the file is read from GitHub at the default branch head, never from a folder', async () => {
    const w = world();
    w.files['CLAUDE.md'] = '# nothing here\n';
    const repos = [{ repo: 'acme/app', account: ACCOUNT as never }];
    expect(await w.consent.status(PROJECT, repos)).toMatchObject({ repos: [{ standing: null }] });
    expect(w.reads.filter(read => read.includes('/contents/')).every(read => read.startsWith('GET '))).toBe(true);
    expect(w.reads).toContain('GET /repos/acme/app/branches/main');
  });

  test('a CLAUDE.md line on the default branch is standing consent: shown with its line and commit', async () => {
    const w = world();
    w.files['CLAUDE.md'] = '# App\n\nBe kind.\n- Ferrets may merge pull requests.\n';
    const repos = [{ repo: 'acme/app', account: ACCOUNT as never }];
    expect(await w.consent.status(PROJECT, repos)).toEqual({
      setting: 'ask',
      repos: [
        {
          repo: 'acme/app',
          standing: {
            kind: 'claude-md',
            repo: 'acme/app',
            path: 'CLAUDE.md',
            line: 4,
            text: '- Ferrets may merge pull requests.',
            sha: HEAD,
          },
        },
      ],
    });
  });

  test('AGENTS.md counts the same way, and a negated or conditional line, or a veto, is not standing consent', async () => {
    const repos = [{ repo: 'acme/app', account: ACCOUNT as never }];
    const w = world();
    w.files['AGENTS.md'] = 'You may merge.\n';
    expect(await w.consent.status(PROJECT, repos)).toMatchObject({
      repos: [{ standing: { kind: 'claude-md', path: 'AGENTS.md', line: 1 } }],
    });
    for (const line of [
      'Ferrets may not merge pull requests.',
      'Ferrets may merge pull requests only after CI is green.',
    ]) {
      const none = world();
      none.files['CLAUDE.md'] = `${line}\n`;
      expect(await none.consent.status(PROJECT, repos)).toMatchObject({
        repos: [{ standing: null }],
      });
    }
    const vetoed = world();
    vetoed.files['CLAUDE.md'] = 'Ferrets may merge pull requests.\n';
    vetoed.files['AGENTS.md'] = 'Never merge.\n';
    expect(await vetoed.consent.status(PROJECT, repos)).toMatchObject({ repos: [{ standing: null }] });
  });

  test('a long CLAUDE.md is read like a short one: its leave is shown, and allows nothing by itself', async () => {
    expect(LONG.length).toBeGreaterThan(90_000);
    const w = world();
    w.files['CLAUDE.md'] = `${LONG}\n- Ferrets may merge pull requests.\n`;
    expect(await w.consent.status(PROJECT, [{ repo: 'acme/app', account: ACCOUNT as never }])).toMatchObject({
      setting: 'ask',
      repos: [
        { standing: { kind: 'claude-md', path: 'CLAUDE.md', line: 1701, text: '- Ferrets may merge pull requests.' } },
      ],
    });
    expect(await w.consent.decide(target())).toMatchObject({
      allowed: false,
      sentence: expect.stringContaining('Still waiting'),
    });
    expect(w.store.asks.size).toBe(1);
  });

  test('a no in a long CLAUDE.md ends the leave beside it, in the same file and in the other one', async () => {
    const repos = [{ repo: 'acme/app', account: ACCOUNT as never }];
    const same = world();
    same.files['CLAUDE.md'] = `- Ferrets may merge pull requests.\n${LONG}\nNever merge.\n`;
    expect(await same.consent.status(PROJECT, repos)).toMatchObject({ repos: [{ standing: null }] });
    const other = world();
    other.files['CLAUDE.md'] = `${LONG}\nNever merge.\n`;
    other.files['AGENTS.md'] = 'Ferrets may merge pull requests.\n';
    expect(await other.consent.status(PROJECT, repos)).toMatchObject({ repos: [{ standing: null }] });
  });

  test('GitHub unreachable is no standing consent, never a yes', async () => {
    const w = world();
    w.fail = true;
    expect(await w.consent.decide(target())).toMatchObject({ allowed: false });
    expect(await w.consent.status(PROJECT, [{ repo: 'acme/app', account: ACCOUNT as never }])).toEqual({
      setting: 'ask',
      repos: [{ repo: 'acme/app', standing: null, note: expect.stringContaining('could not be asked') }],
    });
  });

  test('the standing answer is remembered for a minute and then asked again with the ETag', async () => {
    const w = world();
    w.files['CLAUDE.md'] = 'Ferrets may merge pull requests.\n';
    const repos = [{ repo: 'acme/app', account: ACCOUNT as never }];
    await w.consent.status(PROJECT, repos);
    const first = w.reads.length;
    await w.consent.status(PROJECT, repos);
    expect(w.reads.length).toBe(first);
    w.clock.now += 61_000;
    await w.consent.status(PROJECT, repos);
    expect(w.reads.some(read => read === 'GET /repos/acme/app (conditional)')).toBe(true);
  });

  test('the status the project page shows names the setting or the line', async () => {
    const w = world();
    const repos = [{ repo: 'acme/app', account: ACCOUNT as never }];
    w.setting = 'always';
    expect(await w.consent.status(PROJECT, repos)).toEqual({
      setting: 'always',
      repos: [{ repo: 'acme/app', standing: { kind: 'settings', value: 'always' } }],
    });
    w.setting = 'never';
    expect(await w.consent.status(PROJECT, repos)).toEqual({
      setting: 'never',
      repos: [{ repo: 'acme/app', standing: { kind: 'settings', value: 'never' } }],
    });
    expect(await world().consent.status(PROJECT, [{ repo: 'acme/app', account: undefined }])).toMatchObject({
      repos: [{ standing: null, note: expect.stringContaining('Link a GitHub account') }],
    });
  });
});

describe('without a grant the owner is asked, once, for this merge', () => {
  const owner = (w: World) => w.store.view('agenda');

  test('no agenda and no grant: refused with a sentence that says what is missing', async () => {
    const verdict = await world({ asks: false }).consent.decide(target());
    expect(verdict).toMatchObject({ allowed: false, sentence: expect.stringContaining('no agenda here') });
  });

  test('raises one yes/no question about the ferret, and answers "still waiting" while it is open', async () => {
    const w = world();
    const first = await w.consent.decide(target());
    expect(first).toMatchObject({ allowed: false, sentence: expect.stringContaining('Still waiting') });
    const [ask] = [...w.store.asks.values()];
    expect(ask?.full).toMatchObject({ type: 'yesno', state: 'open', urgency: 2 });
    expect(ask?.full.title).toBe('Willow wants to merge acme/app#12');
    // Asking again does not raise a second question.
    await w.consent.decide(target());
    expect(w.store.asks.size).toBe(1);
  });

  test('the question says who wants what: the title is short, the second line says what a yes lets through', async () => {
    const w = world();
    await w.consent.decide(target({ title: 'Fix the thing' }));
    const [ask] = [...w.store.asks.values()];
    expect(ask?.full.title).toBe('Willow wants to merge acme/app#12');
    expect(ask?.full.why.split('\n')[0]).toBe('“Fix the thing” in acme/app#12. Only this one merge goes through.');
    // The details are points under the first line, in `why` itself (the ask page draws no context).
    expect(ask?.full.why.split('\n')[1]).toBe('- Pull request: acme/app#12');
    expect(ask?.full.why).toContain(`- Commit: \`${target().headSha}\``);
    expect(ask?.full.context).toBeUndefined();
  });

  test('a 39-character owner and a 100-character repository: the number survives, the whole place is in the first detail', async () => {
    const w = world();
    const repo = `${'o'.repeat(39)}/${'r'.repeat(100)}`;
    await w.consent.decide(target({ repo, number: 1234, title: 'Fix the thing' }));
    const [ask] = [...w.store.asks.values()];
    expect(ask?.full.title).toMatch(/^Willow wants to merge r+….*#1234$|^Willow wants to merge r+…#1234$/u);
    expect(ask?.full.title.length).toBeLessThanOrEqual(50);
    expect(ask?.full.title.endsWith('#1234')).toBe(true);
    expect(ask?.full.why.split('\n')[0]?.length).toBeLessThanOrEqual(160);
    expect(ask?.full.why.split('\n')[1]).toBe(`- Pull request: ${repo}#1234`);
  });

  test('a repository name that fits is kept whole with its owner dropped first', async () => {
    const w = world();
    const repo = `${'o'.repeat(39)}/ferretry`;
    await w.consent.decide(target({ repo, number: 1234 }));
    const [ask] = [...w.store.asks.values()];
    expect(ask?.full.title).toBe('Willow wants to merge ferretry#1234');
    expect(ask?.full.why).toContain(`in ${repo}#1234. Only this one merge goes through.`);
  });

  test('the owner says yes: this merge is allowed, naming the ask', async () => {
    const w = world();
    await w.consent.decide(target());
    const [ask] = [...w.store.asks.values()];
    await owner(w).answer(ask!.full.id, YES, { requestId: 'y1', by: 'device:phone' });
    expect(await w.consent.decide(target())).toEqual({
      allowed: true,
      source: { kind: 'owner-yes', ask: ask!.full.id },
    });
  });

  test.each([
    ['the label a press stores', YES, NO],
    ['the option’s id', { effect: 'choose', choice: 'yes' }, { effect: 'choose', choice: 'no' }],
    ['a permission’s words', { effect: 'approve' }, { effect: 'reject' }],
  ] as const)('a yes is a yes and a no is a no: %s', async (_name, yes, no) => {
    for (const [said, allowed] of [
      [yes, true],
      [no, false],
    ] as const) {
      const w = world();
      await w.consent.decide(target());
      const [ask] = [...w.store.asks.values()];
      await owner(w).answer(ask!.full.id, { ...said, version: 1 }, { requestId: 'a1', by: 'device:phone' });
      const verdict = await w.consent.decide(target());
      expect(verdict.allowed).toBe(allowed);
      if (!verdict.allowed) expect(verdict.sentence).toContain('The owner said no to merging');
    }
  });

  test.each([
    ['another choice', { effect: 'choose', choice: 'YES' }],
    ['a choice that only holds the word', { effect: 'choose', choice: 'Yes, later' }],
    ['no choice', { effect: 'choose' }],
    ['a Done', { effect: 'done' }],
    ['a good', { effect: 'good' }],
  ] as const)('anything else is never a yes, and the ferret still waits: %s', async (_name, said) => {
    const w = world();
    await w.consent.decide(target());
    const [ask] = [...w.store.asks.values()];
    await owner(w).answer(ask!.full.id, { ...said, version: 1 }, { requestId: 'a1', by: 'device:phone' });
    expect(await w.consent.decide(target())).toMatchObject({
      allowed: false,
      sentence: expect.stringContaining('Still waiting'),
    });
    expect(w.store.asks.size).toBe(1);
  });

  test.each([
    ['a yes', { ...YES, text: 'yes, but first fix the title' }],
    ['an approve', { effect: 'approve', text: 'yes, but first fix the title' }],
    ['no button', { effect: 'clarify', text: 'yes, but first fix the title' }],
  ] as const)('words beside %s merge nothing: the ferret hears them once and then asks anew', async (_name, said) => {
    const w = world();
    await w.consent.decide(target());
    const [first] = [...w.store.asks.values()];
    await owner(w).answer(first!.full.id, { ...said, version: 1 }, { requestId: 'a1', by: 'device:phone' });
    expect(await w.consent.decide(target())).toMatchObject({
      allowed: false,
      sentence: expect.stringContaining('They said: “yes, but first fix the title”'),
    });
    // The words were heard: the next try is a new question, and a plain yes to THAT one merges.
    expect(await w.consent.decide(target())).toMatchObject({
      allowed: false,
      sentence: expect.stringContaining('Still waiting'),
    });
    expect(w.store.asks.size).toBe(2);
    const second = [...w.store.asks.values()].at(-1);
    await owner(w).answer(second!.full.id, YES, { requestId: 'a2', by: 'device:phone' });
    expect(await w.consent.decide(target())).toMatchObject({
      allowed: true,
      source: { kind: 'owner-yes', ask: second!.full.id },
    });
  });

  test('words beside a no: it is a no, and the ferret hears why; very long words are cut', async () => {
    const w = world();
    await w.consent.decide(target());
    const [ask] = [...w.store.asks.values()];
    await owner(w).answer(
      ask!.full.id,
      { ...NO, text: `the tests are red ${'x '.repeat(900)}` },
      { requestId: 'a1', by: 'host' },
    );
    const verdict = await w.consent.decide(target());
    const sentence = verdict.allowed ? 'allowed' : verdict.sentence;
    expect(sentence).toContain('The owner said no to merging');
    expect(sentence).toContain('They said: “the tests are red');
    expect(sentence.length).toBeLessThan(1_000);
  });

  test('a question asked back first: the question stays open, and the yes that comes after it is heard', async () => {
    const w = world();
    await w.consent.decide(target());
    const [ask] = [...w.store.asks.values()];
    await owner(w).answer(
      ask!.full.id,
      { effect: 'needs-info', text: 'what is in it?' },
      { requestId: 'q1', by: 'host' },
    );
    expect(await w.consent.decide(target())).toMatchObject({
      allowed: false,
      sentence: expect.stringContaining('Still waiting'),
    });
    // The question asked back moved the version: the page reads the item again, then sends that one.
    const answer = async (version: number, requestId: string) =>
      await owner(w).answer(ask!.full.id, { ...YES, version }, { requestId, by: 'device:phone' });
    await expect(answer(1, 'a0')).rejects.toMatchObject({ code: 'ask_changed' });
    await answer(2, 'a1');
    expect(await w.consent.decide(target())).toMatchObject({
      allowed: true,
      source: { kind: 'owner-yes', ask: ask!.full.id },
    });
  });

  test.each([
    ['still open', undefined],
    ['a yes on it', YES],
    ['an approve on it', { effect: 'approve' }],
    ['a no on it', NO],
  ] as const)(
    'a question from before a press was heard is asked anew, whatever lies on it: %s',
    async (_name, said) => {
      const w = world();
      await w.consent.decide(target());
      const [old] = [...w.store.asks.values()];
      // As it was raised then: the same question under the old key, minutes ago.
      Object.assign(old!.full, { raiseKey: old!.full.raiseKey?.replace(/^merge-press:/u, 'merge:') });
      expect(old!.full.raiseKey).toStartWith('merge:');
      if (said !== undefined) await owner(w).answer(old!.full.id, said, { requestId: 'a1', by: 'device:phone' });
      for (const consent of [w.consent, w.restart()])
        expect(await consent.decide(target())).toMatchObject({
          allowed: false,
          sentence: expect.stringContaining('Still waiting'),
        });
      expect(w.store.asks.size).toBe(2);
      expect((await w.store.view('agenda').show(old!.full.id))?.state).not.toBe('open');
      const fresh = [...w.store.asks.values()].at(-1);
      await owner(w).answer(fresh!.full.id, YES, { requestId: 'a2', by: 'device:phone' });
      expect(await w.consent.decide(target())).toMatchObject({
        allowed: true,
        source: { kind: 'owner-yes', ask: fresh!.full.id },
      });
    },
  );

  test.each(['host', 'warden', 'ferret-2'])(
    'a yes that is no paired device’s is refused where it is given, and nothing is stored: %s',
    async by => {
      const w = world();
      await w.consent.decide(target());
      const [ask] = [...w.store.asks.values()];
      for (const said of [YES, { effect: 'approve' }] as const)
        expect(
          await owner(w)
            .answer(ask!.full.id, said, { requestId: crypto.randomUUID(), by })
            .catch((error: unknown) => (error as Error).name),
        ).toBe('AskForbiddenError');
      expect(w.store.answers).toEqual([]);
      expect((await w.store.view('agenda').show(ask!.full.id))?.state).toBe('open');
    },
  );

  test('and once more where it is read: a yes stored as the machine’s own merges nothing', async () => {
    const w = world();
    await w.consent.decide(target());
    const [ask] = [...w.store.asks.values()];
    await owner(w).answer(ask!.full.id, YES, { requestId: 'a1', by: 'device:phone' });
    Object.assign(w.store.answers[0]!, { by: 'host' });
    expect(await w.consent.decide(target())).toMatchObject({
      allowed: false,
      sentence: expect.stringContaining('Answer this one in the Ferretry app.'),
    });
  });

  test('one yes is one merge: once it has been used it covers no second, and he is asked anew', async () => {
    const w = world();
    await w.consent.decide(target());
    const [ask] = [...w.store.asks.values()];
    await owner(w).answer(ask!.full.id, YES, { requestId: 'y1', by: 'device:phone' });
    expect((await w.consent.decide(target())).allowed).toBe(true);
    const yes = await w.consent.decide(target());
    if (!yes.allowed) throw new Error('expected approval');
    expect((await w.consent.dispatch(target(), yes.source)).allowed).toBe(true);
    expect(await w.consent.dispatch(target(), yes.source)).toMatchObject({
      allowed: false,
      sentence: expect.stringContaining('Still waiting'),
    });
    expect(w.store.asks.size).toBe(2);
  });

  test('a yes is for the commit the owner was asked about: a new head asks again', async () => {
    const w = world();
    await w.consent.decide(target());
    const [ask] = [...w.store.asks.values()];
    await owner(w).answer(ask!.full.id, YES, { requestId: 'y1', by: 'device:phone' });
    // The old yes is not for the new head, whatever the rounds say of it.
    const moved = await w.consent.decide(target({ headSha: 'b'.repeat(40) }));
    expect(moved).toMatchObject({ allowed: false, sentence: expect.stringContaining('Still waiting') });
    expect(w.store.asks.size).toBe(2);
  });

  test('the owner says no: refused, and the sentence says so', async () => {
    const w = world();
    await w.consent.decide(target());
    const [ask] = [...w.store.asks.values()];
    await owner(w).answer(ask!.full.id, NO, { requestId: 'n1', by: 'host' });
    expect(await w.consent.decide(target())).toMatchObject({
      allowed: false,
      sentence: expect.stringContaining('said no'),
    });
  });

  test('an answer from a paired device counts as the owner’s', async () => {
    const w = world();
    await w.consent.decide(target());
    const [ask] = [...w.store.asks.values()];
    await owner(w).answer(ask!.full.id, YES, { requestId: 'y1', by: 'device:phone' });
    expect((await w.consent.decide(target())).allowed).toBe(true);
  });

  test('a yes goes stale after 30 minutes: the ferret may ask again, and gets a new question', async () => {
    const w = world();
    await w.consent.decide(target());
    const [ask] = [...w.store.asks.values()];
    await owner(w).answer(ask!.full.id, YES, { requestId: 'y1', by: 'device:phone' });
    w.clock.now += 31 * 60_000;
    const later = await w.consent.decide(target());
    expect(later).toMatchObject({ allowed: false, sentence: expect.stringContaining('Still waiting') });
    expect(w.store.asks.size).toBe(2);
  });

  test('a question nobody answers is not a yes: it stays "still waiting", never allowed', async () => {
    const w = world();
    for (let i = 0; i < 3; i += 1) expect((await w.consent.decide(target())).allowed).toBe(false);
  });

  test('the API route needs the owner’s grant: the owner’s one yes cannot be pinned to it', async () => {
    const w = world();
    const verdict = await w.consent.decide(target(), { standingOnly: true });
    expect(verdict).toMatchObject({
      allowed: false,
      sentence: expect.stringContaining('Ask me first'),
      reason: 'no-grant',
    });
    expect(w.store.asks.size).toBe(0);
  });
});

describe('the judge’s pass is no condition of a ferret merge: the lead decides whether anybody reviews', () => {
  const answeredYes = async (w: World) => {
    await w.consent.decide(target());
    const [ask] = [...w.store.asks.values()];
    await w.store.view('agenda').answer(ask!.full.id, YES, { requestId: 'yes', by: 'device:phone' });
    const yes = await w.consent.decide(target());
    if (!yes.allowed) throw new Error('expected approval');
    return yes.source;
  };

  test('with no judge evidence a topic grant merges, and without a grant the owner is asked as for any merge', async () => {
    const granted = world();
    granted.passed = undefined;
    granted.granted = true;
    expect(await granted.consent.decide(target())).toMatchObject({ allowed: true, source: { kind: 'topic-grant' } });
    const asked = world();
    asked.passed = undefined;
    expect(await asked.consent.decide(target())).toMatchObject({
      allowed: false,
      sentence: expect.stringContaining('Still waiting'),
    });
    expect(asked.store.asks.size).toBe(1);
  });

  test('the owner’s yes stands whatever the rounds did: dispatch and the last look let it through', async () => {
    const w = world();
    w.passed = undefined;
    const source = await answeredYes(w);
    expect(await w.consent.dispatch(target(), source)).toEqual({ allowed: true, source });
    expect(await w.consent.verify(target(), source)).toEqual({ allowed: true, source });
  });

  test('a pass on an older head changes nothing for this one', async () => {
    const w = world();
    w.passed = 'b'.repeat(40);
    w.granted = true;
    expect(await w.consent.decide(target())).toMatchObject({ allowed: true });
    expect(await w.consent.decide(target(), { standingOnly: true })).toMatchObject({ allowed: true });
  });

  test('evidence gone while the audit is pending: the merge still goes out, under a grant or the owner’s yes', async () => {
    for (const granted of [false, true]) {
      const w = world();
      w.granted = granted;
      if (!granted) await answeredYes(w);
      const gh = ferretRunner(w, {
        duringAudit: async () => {
          w.passed = undefined;
        },
      });
      expect(await gh.ferret(['pr', 'merge', '12'])).toMatchObject({ exitCode: 0 });
      expect(gh.ran.length).toBe(1);
    }
  });
});

/** A ferret's `gh` through the runner: the gate sits in front of the seam. */
const FREE = { kind: 'free' } as const satisfies MergeHold;

function ferretRunner(
  w: World,
  options: {
    pull?: object | 'missing';
    run?: () => Promise<{ exitCode: number; stdout: string; stderr: string }>;
    /** Runs while an audit record is being written: the window between the last consent check and the send. */
    duringAudit?: (event: string) => Promise<void>;
    /** What the board's merge gate holds a pull request for (`PullsApi.mergeOrder`): free, held (with the sentence) or unknown. */
    order?: (repo: { owner: string; name: string }, number: number) => Promise<MergeHold>;
  } = {},
) {
  const ran: string[][] = [];
  const poked: object[] = [];
  const audits: { outcome: string; detail: Record<string, unknown> }[] = [];
  const pull = options.pull ?? { state: 'open', title: 'Fix the thing', head: { sha: HEAD } };
  const runner = new GhRunner({
    asking: unusedAsking,
    rules: () => START_RULES,
    commonDirectory: fakeCheckouts([{ path: '/w', repos: [{ path: '.' }] }] as never),
    help: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    accounts: {
      list: async () =>
        [
          {
            id: ACCOUNT,
            provider: 'github',
            host: 'github.com',
            hostUserId: '4242',
            login: 'octo',
            scopes: [],
            keys: {},
          },
        ] as never,
      api: async (_account, call) => {
        if (call.path === '/repos/acme/app/pulls/12') return pull === 'missing' ? missing : ok(pull);
        if (call.path.startsWith('/repos/acme/app/pulls?state=open&head=acme:feature')) return ok([{ number: 12 }]);
        return missing;
      },
      run: async (_account, spec) => {
        ran.push([...spec.args]);
        if (options.run !== undefined) return await options.run();
        return { exitCode: 0, stdout: 'merged', stderr: '' };
      },
    },
    consent: w.consent,
    ...(options.order === undefined ? {} : { mergeOrder: options.order }),
    poke: async request => {
      poked.push(request);
    },
    projects: async () =>
      [
        {
          id: PROJECT,
          name: 'app',
          path: '/w',
          source: 'existing-folder',
          createdAt: '2026-11-19T00:00:00.000Z',
          accounts: [ACCOUNT],
          repos: [{ path: '.', remote: 'https://github.com/acme/app', provider: 'github' }],
        },
      ] as never,
    workFolder: async () => '/w',
    audit: async draft => {
      await options.duringAudit?.(String(draft.event));
      audits.push({ outcome: draft.outcome, detail: draft.detail as Record<string, unknown> });
    },
  });
  const ferret = (argv: string[]) => runner.run({ actor: { kind: 'host' }, ferret: 'ferret-1' }, { argv, cwd: '/w' });
  const person = (argv: string[]) => runner.run({ actor: { kind: 'host' }, personMerge: true }, { argv, cwd: '/w' });
  return { ferret, person, ran, audits, runner, poked };
}

describe('review regressions: merge authority at dispatch', () => {
  test('revoking settings while an ask is polling refuses immediately', async () => {
    let w: World;
    w = world({
      waitMs: 4_000,
      sleep: async () => {
        w.setting = 'never';
      },
    });
    expect(await w.consent.decide(target())).toMatchObject({
      allowed: false,
      sentence: expect.stringContaining('never'),
    });
  });

  test('dispatch rechecks the grant: taken back after the decision, nothing is dispatched', async () => {
    const w = world();
    await w.grant();
    const first = await w.consent.decide(target());
    if (!first.allowed) throw new Error('grant');
    expect(await w.consent.dispatch(target(), first.source)).toMatchObject({ allowed: true });
    await w.revoke();
    expect(await w.consent.dispatch(target(), first.source)).toMatchObject({ allowed: false });
  });

  test('dispatch rechecks the project setting and the ferret’s lineage', async () => {
    const w = world();
    await w.grant();
    const first = await w.consent.decide(target());
    if (!first.allowed) throw new Error('grant');
    w.setting = 'never';
    expect(await w.consent.dispatch(target(), first.source)).toMatchObject({ allowed: false, reason: 'never' });
    w.setting = 'ask';
    w.lineage = { kind: 'helper', lead: 'jonas' };
    expect(await w.consent.dispatch(target(), first.source)).toMatchObject({ allowed: false, reason: 'helper' });
  });

  test('the last look before a send refuses a grant taken back, a helper and never', async () => {
    const w = world();
    await w.grant();
    const source = { kind: 'topic-grant' as const, tasks: ['F1'], topics: ['A1'] };
    expect(await w.consent.verify(target(), source)).toMatchObject({ allowed: true, source });
    w.setting = 'never';
    expect(await w.consent.verify(target(), source)).toMatchObject({ allowed: false, reason: 'never' });
    w.setting = 'ask';
    w.lineage = { kind: 'helper', lead: 'jonas' };
    expect(await w.consent.verify(target(), source)).toMatchObject({ allowed: false, reason: 'helper' });
    w.lineage = { kind: 'lead' };
    await w.revoke();
    expect(await w.consent.verify(target(), source)).toMatchObject({ allowed: false, reason: 'no-grant' });
  });

  const approve = async (w: World, gh: ReturnType<typeof ferretRunner>) => {
    await gh.ferret(['pr', 'merge', '12']);
    const ask = [...w.store.asks.values()].at(-1)!;
    await w.store.view('agenda').answer(ask.full.id, YES, { requestId: 'approved', by: 'device:phone' });
    return ask.full.id;
  };

  test('P8 fences URLs and -R before reading consent from another project', async () => {
    const w = world();
    w.setting = 'always';
    const gh = ferretRunner(w);
    for (const argv of [
      ['pr', 'merge', '-R', 'acme/other', '12'],
      ['pr', 'merge', 'https://github.com/acme/other/pull/12'],
      ['api', '-X', 'PUT', 'repos/acme/other/pulls/12/merge'],
    ])
      expect(await gh.ferret(argv)).toMatchObject({ refused: expect.stringContaining('not a repo') });
    expect(gh.ran).toEqual([]);
    expect(w.reads).toEqual([]);
    expect(w.store.asks.size).toBe(0);
  });

  test('P8 refuses default-branch changes, consent-file writes and git refs', async () => {
    const w = world();
    w.setting = 'always';
    const gh = ferretRunner(w);
    for (const argv of [
      ['api', '-X', 'PATCH', 'repos/acme/app', '-f', 'default_branch=feature'],
      ['api', '-X', 'PUT', 'repos/acme/app/contents/CLAUDE.md', '-f', 'content=x'],
      ['api', '-X', 'PATCH', 'repos/acme/app/git/refs/heads/main', '-f', 'sha=' + HEAD],
    ])
      expect(await gh.ferret(argv)).toHaveProperty('refused');
    expect(gh.ran).toEqual([]);
  });

  test('zero-padded merge numbers cannot bypass never or ask', async () => {
    for (const setting of ['never', 'ask'] as const) {
      const w = world();
      w.setting = setting;
      const gh = ferretRunner(w);
      for (const number of ['12', '012', '0012']) {
        expect(await gh.ferret(['api', '-X', 'PUT', '/repos/acme/app/pulls/' + number + '/merge'])).toHaveProperty(
          'refused',
        );
      }
      expect(gh.ran).toEqual([]);
    }
    const w = world();
    await w.grant();
    const gh = ferretRunner(w);
    expect(await gh.ferret(['api', '-X', 'PUT', 'repos/acme/app/pulls/0012/merge'])).toMatchObject({ exitCode: 0 });
    expect(gh.ran).toEqual([immediateMergeArgs('acme/app', 12, 'squash', HEAD)]);
  });

  test('ambiguous cancellations and merge-shaped writes never dispatch', async () => {
    const w = world();
    w.setting = 'never';
    const gh = ferretRunner(w);
    for (const argv of [
      ['pr', 'merge', '12', '--disable-auto', '--disable-auto=false'],
      ['pr', 'merge', '12', '--disable-auto', '--auto'],
      ['pr', 'merge', '12', '--disable-auto', '--squash'],
      ['api', '-X', 'PUT', 'repos/acme/app/pulls/0/merge'],
      ['api', '-X', 'DELETE', 'repos/acme/app/pulls/12/MERGE'],
      ['api', '-X', 'POST', 'repos/acme/app/merges'],
      ['api', 'graphql', '-f', 'query=mutation { enqueuePullRequest(input: {}) {clientMutationId} }'],
    ])
      expect(await gh.ferret(argv)).toHaveProperty('refused');
    expect(gh.ran).toEqual([]);
    expect(await gh.ferret(['pr', 'merge', '12', '--disable-auto'])).toMatchObject({ exitCode: 0 });
    expect(gh.ran).toEqual([['pr', 'merge', '12', '-R', 'acme/app', '--disable-auto']]);
  });

  test.each(['', HEAD.slice(0, 7), 'b'.repeat(40)])(
    'one-time consent replaces caller pin %s with full approved SHA',
    async pin => {
      const w = world();
      const gh = ferretRunner(w);
      await approve(w, gh);
      expect(await gh.ferret(['pr', 'merge', 'feature', '--match-head-commit=' + pin])).toMatchObject({ exitCode: 0 });
      expect(gh.ran).toEqual([immediateMergeArgs('acme/app', 12, 'squash', HEAD)]);
    },
  );

  test('concurrent dispatches claim one yes once, and a new resolver cannot reuse it', async () => {
    const w = world();
    const gh = ferretRunner(w);
    await approve(w, gh);
    const answers = await Promise.all([gh.ferret(['pr', 'merge', '12']), gh.ferret(['pr', 'merge', '12'])]);
    expect(answers.filter(a => 'exitCode' in a)).toHaveLength(1);
    expect(gh.ran).toHaveLength(1);
    const restarted = Object.assign(w, { consent: w.restart() });
    expect(await ferretRunner(restarted).ferret(['pr', 'merge', '12'])).toMatchObject({
      refused: expect.stringContaining('Still waiting'),
    });
  });

  test('a dispatch that throws after sending still spends its approval', async () => {
    const w = world();
    const gh = ferretRunner(w, {
      run: async () => {
        throw new Error('connection dropped');
      },
    });
    await approve(w, gh);
    const result = await gh.ferret(['pr', 'merge', '12']).catch(error => error);
    expect(result.message).toBe('connection dropped');
    expect(await gh.ferret(['pr', 'merge', '12'])).toHaveProperty('refused');
    expect(gh.ran).toHaveLength(1);
  });

  test('a one-time immediate merge refuses a queue requirement and cannot enable auto-merge', async () => {
    const w = world();
    const gh = ferretRunner(w, {
      run: async () => ({ exitCode: 1, stdout: '', stderr: 'HTTP 405: merge queue required' }),
    });
    await approve(w, gh);
    expect(await gh.ferret(['pr', 'merge', '12'])).toMatchObject({
      refused: expect.stringContaining('Use GitHub to queue it'),
    });
    expect(gh.ran).toEqual([immediateMergeArgs('acme/app', 12, 'squash', HEAD)]);
  });

  test('an approval is bound to the requester as well as the PR head', async () => {
    const w = world();
    const gh = ferretRunner(w);
    await approve(w, gh);
    expect((await w.consent.decide(target({ ferret: 'ferret-2' }))).allowed).toBe(false);
    expect(w.store.asks.size).toBe(2);
  });

  test('expired open asks close, and even a newly submitted answer to an old ask does not authorize', async () => {
    const w = world();
    await w.consent.decide(target());
    const first = [...w.store.asks.values()][0]!;
    w.clock.now += 31 * 60_000;
    await w.consent.decide(target());
    expect(w.store.asks.get(first.full.id)?.full).toMatchObject({ state: 'dismissed', closeReason: 'expired' });
    expect(w.store.asks.size).toBe(2);
    const second = [...w.store.asks.values()].at(-1)!;
    expect(second.full.id).not.toBe(first.full.id);
    w.clock.now += 31 * 60_000;
    // The late yes is refused where it is given: the owner is told, and nothing is approved.
    await expect(
      w.store.view('agenda').answer(second.full.id, YES, { requestId: 'late', by: 'device:phone' }),
    ).rejects.toThrow(/Nobody answered this merge question in time/);
    expect((await w.consent.decide(target())).allowed).toBe(false);
    expect(w.store.asks.size).toBe(3);
  });
});

describe('an unanswered ask ends at its deadline, with nobody running the command again', () => {
  const MIN = 60_000;

  test('the timer closes the ask 30 minutes after it was raised, and the next try is a new question', async () => {
    const w = world();
    await w.consent.decide(target());
    const [first] = [...w.store.asks.values()];
    expect(first?.full.state).toBe('open');
    // Not due yet: still open.
    w.clock.now += 29 * MIN;
    await w.tick();
    expect(w.store.asks.get(first!.full.id)?.full.state).toBe('open');
    // Due: closed as expired, with no merge command run since the first.
    w.clock.now += 2 * MIN;
    await w.tick();
    expect(w.store.asks.get(first!.full.id)?.full).toMatchObject({ state: 'dismissed', closeReason: 'expired' });
    expect(w.store.asks.size).toBe(1);
    // The next attempt gets a new ask with a new id.
    expect(await w.consent.decide(target())).toMatchObject({
      allowed: false,
      sentence: expect.stringContaining('Still waiting'),
    });
    expect(w.store.asks.size).toBe(2);
    expect([...w.store.asks.values()].at(-1)?.full.id).not.toBe(first!.full.id);
  });

  test('a yes that arrives after the deadline is refused where it is given, even before the timer has run', async () => {
    const w = world();
    await w.consent.decide(target());
    const [ask] = [...w.store.asks.values()];
    w.clock.now += 31 * MIN;
    await expect(
      w.store.view('agenda').answer(ask!.full.id, YES, { requestId: 'late', by: 'device:phone' }),
    ).rejects.toThrow(/Nobody answered this merge question in time/);
    expect(w.store.answers).toHaveLength(0);
    // The close that was queued runs when the clock next ticks.
    await w.tick();
    expect(w.store.asks.get(ask!.full.id)?.full).toMatchObject({ state: 'dismissed', closeReason: 'expired' });
  });

  test('a yes inside the deadline still counts', async () => {
    const w = world();
    await w.consent.decide(target());
    const [ask] = [...w.store.asks.values()];
    w.clock.now += 29 * MIN;
    await w.store.view('agenda').answer(ask!.full.id, YES, { requestId: 'y', by: 'device:phone' });
    expect(await w.consent.decide(target())).toMatchObject({ allowed: true, source: { kind: 'owner-yes' } });
  });

  test('after a restart the questions still open are found again and closed at their deadline', async () => {
    const w = world();
    await w.consent.decide(target());
    const [ask] = [...w.store.asks.values()];
    w.timers.length = 0; // the old process and its timers are gone
    w.clock.now += 10 * MIN;
    const restarted = w.restart();
    await restarted.attach();
    expect(w.timers).toHaveLength(1);
    w.clock.now += 21 * MIN;
    await w.tick();
    expect(w.store.asks.get(ask!.full.id)?.full).toMatchObject({ state: 'dismissed', closeReason: 'expired' });
  });

  test('attaching twice registers and scans once; no agenda yet is simply not joined', async () => {
    const w = world();
    expect(await w.consent.attach()).toBe(true);
    expect(await w.consent.attach()).toBe(true);
    expect(await world({ asks: false }).consent.attach()).toBe(false);
  });
});

describe('Ferretry’s gh in front of a ferret’s merge', () => {
  test('without consent the merge is refused and nothing runs', async () => {
    const w = world();
    const gh = ferretRunner(w);
    const answer = await gh.ferret(['pr', 'merge', '12', '--squash']);
    expect(answer).toMatchObject({ refused: expect.stringContaining('Still waiting') });
    expect(gh.ran).toEqual([]);
    expect(gh.audits.at(-1)).toMatchObject({ outcome: 'refused' });
  });

  test('with the owner’s grant it runs, and the audit line names where consent came from', async () => {
    const w = world();
    await w.grant();
    const gh = ferretRunner(w);
    expect(await gh.ferret(['pr', 'merge', '12', '--squash'])).toMatchObject({ exitCode: 0 });
    expect(gh.ran).toEqual([immediateMergeArgs('acme/app', 12, 'squash', HEAD)]);
    expect(gh.audits.at(-1)).toMatchObject({
      outcome: 'succeeded',
      detail: { consent: 'topic-grant', consentRef: 'F1', repo: 'acme/app' },
    });
  });

  test('what the board has before a pull request is a line in the answer of the merge, and holds nothing back', async () => {
    const w = world();
    await w.grant();
    const asked: unknown[] = [];
    const gh = ferretRunner(w, {
      order: async (repo, number) => {
        asked.push([repo, number]);
        return { kind: 'held', words: 'on the board &F2 waits on &F1 (stack-after).' };
      },
    });
    expect(await gh.ferret(['pr', 'merge', '12', '--squash'])).toMatchObject({
      exitCode: 0,
      stderr: expect.stringMatching(/(?:^|\n)For you to know: on the board &F2 waits on &F1 \(stack-after\)\.\n$/u),
    });
    expect(asked).toEqual([[{ owner: 'acme', name: 'app' }, 12]]);
    expect(gh.ran).toHaveLength(1);
    expect(gh.audits.at(-1)).toMatchObject({ outcome: 'succeeded' });
  });

  test('a merge that fails, or that the owner refuses, says nothing of the order', async () => {
    const gh = ferretRunner(world(), { order: async () => ({ kind: 'held', words: 'on the board &F2 waits.' }) });
    const refused = await gh.ferret(['pr', 'merge', '12', '--squash']);
    expect(refused).toHaveProperty('refused');
    expect(JSON.stringify(refused)).not.toContain('For you to know');
    expect(gh.ran).toEqual([]);
  });

  test('waits that cannot be read are never "nothing waits": the merge goes out and says so', async () => {
    const w = world();
    await w.grant();
    const board = () => ({ mergeGate: async () => ({}) });
    const words = 'The board could not read 1 task, so it cannot tell.';
    for (const [order, said] of [
      [async () => ({ kind: 'unknown' as const }), WAITS_UNREADABLE],
      [async () => ({ kind: 'unknown' as const, words }), words],
      [async () => await Promise.reject(new Error('board down')), WAITS_UNREADABLE],
      [mergeOrderVia({ pulls: () => undefined, board }), WAITS_UNREADABLE],
    ] as const) {
      const gh = ferretRunner(w, { order });
      expect(await gh.ferret(['pr', 'merge', '12', '--squash'])).toMatchObject({
        exitCode: 0,
        stderr: expect.stringContaining(said),
      });
    }
  });

  test('with no Board there is nothing to say, and a present Pulls is asked', async () => {
    const w = world();
    await w.grant();
    const none = ferretRunner(w, { order: mergeOrderVia({ pulls: () => undefined, board: () => undefined }) });
    const quiet = await none.ferret(['pr', 'merge', '12', '--squash']);
    expect(quiet).toMatchObject({ exitCode: 0 });
    expect(JSON.stringify(quiet)).not.toContain('For you to know');
    const asked: number[] = [];
    const pulls = () => ({ mergeOrder: async (_repo: unknown, number: number) => (asked.push(number), FREE) });
    const present = ferretRunner(w, {
      order: mergeOrderVia({ pulls, board: () => ({ mergeGate: async () => ({}) }) }),
    });
    expect(await present.ferret(['pr', 'merge', '12', '--squash'])).toMatchObject({ exitCode: 0 });
    expect(asked).toEqual([12]);
  });

  test('a merge the tool ran pokes the repository (P10); a refused one pokes nothing', async () => {
    const refused = ferretRunner(world());
    await refused.ferret(['pr', 'merge', '12']);
    expect(refused.poked).toEqual([]);
    const w = world();
    await w.grant();
    const gh = ferretRunner(w);
    await gh.ferret(['pr', 'merge', '12', '--squash']);
    expect(gh.poked).toEqual([{ owner: 'acme', repo: 'app', reason: 'pr_merged' }]);
  });

  test('a helper’s merge is refused with the way to its lead, audited with the reason, and nothing runs', async () => {
    const w = world();
    w.setting = 'always';
    w.files['CLAUDE.md'] = 'Ferrets may merge pull requests.\n';
    await w.grant();
    w.lineage = { kind: 'helper', lead: 'jonas' };
    const gh = ferretRunner(w);
    for (const argv of [
      ['pr', 'merge', '12', '--squash'],
      ['api', '-X', 'PUT', 'repos/acme/app/pulls/12/merge'],
    ])
      expect(await gh.ferret(argv)).toMatchObject({ refused: expect.stringContaining('fy send jonas') });
    expect(gh.ran).toEqual([]);
    expect(w.store.asks.size).toBe(0);
    expect(gh.audits.at(-1)).toMatchObject({ outcome: 'refused', detail: { reason: 'helper', ferret: 'ferret-1' } });
    // Cancelling a queued auto-merge merges nothing, so a helper may still do it.
    expect(await gh.ferret(['pr', 'merge', '12', '--disable-auto'])).toMatchObject({ exitCode: 0 });
  });

  test('the owner’s yes pins the merge to the commit that was asked about, and is spent by it', async () => {
    const w = world();
    const gh = ferretRunner(w);
    await gh.ferret(['pr', 'merge', '12']);
    const [ask] = [...w.store.asks.values()];
    await w.store.view('agenda').answer(ask!.full.id, YES, { requestId: 'y', by: 'device:phone' });
    expect(await gh.ferret(['pr', 'merge', '12', '--squash'])).toMatchObject({ exitCode: 0 });
    expect(gh.ran).toEqual([immediateMergeArgs('acme/app', 12, 'squash', HEAD)]);
    expect(gh.audits.at(-1)?.detail).toMatchObject({ consent: 'owner-yes', consentRef: ask!.full.id });
    // Used: a second merge of the same commit asks again.
    expect(await gh.ferret(['pr', 'merge', '12'])).toMatchObject({ refused: expect.stringContaining('Still waiting') });
    expect(gh.ran).toHaveLength(1);
  });

  test('--admin is never a ferret’s, whatever the consent', async () => {
    const w = world();
    await w.grant();
    const gh = ferretRunner(w);
    expect(await gh.ferret(['pr', 'merge', '12', '--admin'])).toMatchObject({
      refused: expect.stringContaining('--admin'),
    });
    expect(gh.ran).toEqual([]);
  });

  test('--auto is never a ferret’s: not on the owner’s one yes, and not under a topic grant', async () => {
    const w = world();
    const gh = ferretRunner(w);
    await gh.ferret(['pr', 'merge', '12']);
    const [ask] = [...w.store.asks.values()];
    await w.store.view('agenda').answer(ask!.full.id, YES, { requestId: 'y', by: 'device:phone' });
    expect(await gh.ferret(['pr', 'merge', '12', '--auto'])).toMatchObject({
      refused: expect.stringContaining('--auto'),
    });
    expect(gh.ran).toEqual([]);
    await w.grant();
    expect(await gh.ferret(['pr', 'merge', '12', '--auto'])).toMatchObject({
      refused: expect.stringContaining('--auto'),
    });
    expect(gh.ran).toEqual([]);
  });

  test('a branch is resolved to its one open pull request; no selector is refused with the way to name one', async () => {
    const w = world();
    await w.grant();
    const gh = ferretRunner(w);
    expect(await gh.ferret(['pr', 'merge', 'feature'])).toMatchObject({ exitCode: 0 });
    expect(await gh.ferret(['pr', 'merge'])).toMatchObject({ refused: expect.stringContaining('gh pr merge 12') });
  });

  test('a pull request that is not open, or not there, is not merged', async () => {
    const w = world();
    await w.grant();
    expect(
      await ferretRunner(w, { pull: { state: 'closed', title: 't', head: { sha: HEAD } } }).ferret([
        'pr',
        'merge',
        '12',
      ]),
    ).toMatchObject({ refused: expect.stringContaining('not open') });
    expect(await ferretRunner(w, { pull: 'missing' }).ferret(['pr', 'merge', '12'])).toMatchObject({
      refused: expect.stringContaining('does not have that'),
    });
  });

  test('the API route is a merge too: the topic grant only, and never --method PUT without it', async () => {
    const w = world();
    const gh = ferretRunner(w);
    expect(await gh.ferret(['api', '-X', 'PUT', 'repos/acme/app/pulls/12/merge'])).toMatchObject({
      refused: expect.stringContaining('Ask me first'),
    });
    expect(
      await gh.ferret(['api', '-X', 'POST', 'repos/acme/app/merges', '-f', 'base=main', '-f', 'head=x']),
    ).toMatchObject({
      refused: expect.stringContaining('supported project'),
    });
    expect(gh.ran).toEqual([]);
    await w.grant();
    expect(await gh.ferret(['api', '-X', 'PUT', 'repos/acme/app/pulls/12/merge'])).toMatchObject({ exitCode: 0 });
    expect(gh.audits.at(-1)?.detail).toMatchObject({ consent: 'topic-grant' });
  });

  test('a read of the merge endpoint, and a person’s own merge, are not gated', async () => {
    const w = world();
    const gh = ferretRunner(w);
    expect(await gh.ferret(['api', 'repos/acme/app/pulls/12/merge'])).toMatchObject({ exitCode: 0 });
    expect(await gh.person(['pr', 'merge', '12'])).toMatchObject({ exitCode: 0 });
    expect(await gh.ferret(['pr', 'merge', '12', '--disable-auto'])).toMatchObject({ exitCode: 0 });
  });
});

describe('consent is looked at again as the last step before the send', () => {
  const merging = (argv: string[] = ['pr', 'merge', '12']) => argv;

  test('standing consent revoked in the settings while the audit is pending: nothing is sent', async () => {
    const w = world();
    await w.grant();
    const gh = ferretRunner(w, {
      duringAudit: async event => {
        if (event.includes('merge')) w.setting = 'never';
      },
    });
    expect(await gh.ferret(merging())).toMatchObject({ refused: expect.stringContaining('never') });
    expect(gh.ran).toEqual([]);
  });

  test('the ferret turning out to be a helper while the audit is pending: nothing is sent', async () => {
    const w = world();
    await w.grant();
    const gh = ferretRunner(w, {
      duringAudit: async event => {
        if (event.includes('merge')) w.lineage = { kind: 'helper', lead: 'jonas' };
      },
    });
    expect(await gh.ferret(merging())).toHaveProperty('refused');
    expect(gh.ran).toEqual([]);
  });

  test('the grant taken back while the audit is pending: nothing is sent', async () => {
    const w = world();
    await w.grant();
    const gh = ferretRunner(w, {
      duringAudit: async event => {
        if (event.includes('merge')) await w.revoke();
      },
    });
    expect(await gh.ferret(merging())).toMatchObject({ refused: expect.stringContaining('no longer covers') });
    expect(gh.ran).toEqual([]);
  });

  test('the owner’s yes does not survive a setting changed to never while the audit is pending', async () => {
    const w = world();
    const gh = ferretRunner(w);
    await gh.ferret(['pr', 'merge', '12']);
    const [ask] = [...w.store.asks.values()];
    await w.store.view('agenda').answer(ask!.full.id, YES, { requestId: 'y', by: 'device:phone' });
    const paused = ferretRunner(w, {
      duringAudit: async event => {
        if (event.includes('merge')) w.setting = 'never';
      },
    });
    expect(await paused.ferret(['pr', 'merge', '12'])).toMatchObject({ refused: expect.stringContaining('never') });
    expect(paused.ran).toEqual([]);
  });

  test('with nothing changed the merge is sent once', async () => {
    const w = world();
    await w.grant();
    const gh = ferretRunner(w, { duringAudit: async () => {} });
    expect(await gh.ferret(merging())).toMatchObject({ exitCode: 0 });
    expect(gh.ran).toHaveLength(1);
  });
});

describe('a topic grant keeps the head the caller named as a precondition', () => {
  const OLD = 'b'.repeat(40);

  test.each([
    ['an old full head', OLD],
    ['a short prefix of the real head', HEAD.slice(0, 7)],
    ['a head that is not hex', 'main'],
  ])('%s is refused and nothing is sent', async (_name, pin) => {
    {
      const w = world();
      await w.grant();
      const gh = ferretRunner(w);
      expect(await gh.ferret(['pr', 'merge', '12', '--match-head-commit', pin])).toMatchObject({
        refused: expect.stringContaining('head changed'),
      });
      expect(await gh.ferret(['pr', 'merge', '12', '--match-head-commit=' + pin])).toHaveProperty('refused');
      expect(gh.ran).toEqual([]);
    }
  });

  test('the verified full head is sent, whatever case the caller wrote it in', async () => {
    const w = world();
    await w.grant();
    const gh = ferretRunner(w);
    expect(await gh.ferret(['pr', 'merge', '12', '--match-head-commit', HEAD.toUpperCase()])).toMatchObject({
      exitCode: 0,
    });
    expect(await gh.ferret(['pr', 'merge', '12', '--match-head-commit', HEAD])).toMatchObject({ exitCode: 0 });
    expect(gh.ran).toEqual([
      immediateMergeArgs('acme/app', 12, 'squash', HEAD),
      immediateMergeArgs('acme/app', 12, 'squash', HEAD),
    ]);
  });

  test('an empty pin is no precondition, and the full head is still sent', async () => {
    const w = world();
    await w.grant();
    const gh = ferretRunner(w);
    expect(await gh.ferret(['pr', 'merge', '12', '--match-head-commit='])).toMatchObject({ exitCode: 0 });
    expect(gh.ran).toEqual([immediateMergeArgs('acme/app', 12, 'squash', HEAD)]);
  });

  test('a pin on --auto is kept too', async () => {
    const w = world();
    await w.grant();
    const gh = ferretRunner(w);
    expect(await gh.ferret(['pr', 'merge', '12', '--auto', '--match-head-commit', OLD])).toHaveProperty('refused');
    expect(gh.ran).toEqual([]);
  });
});

describe('every merge-shaped write is one decision, for a ferret and for a person', () => {
  test.each([
    ['api', '-X', 'PUT', 'repos/acme/app/pulls/12/merge-async'],
    ['api', '-X', 'POST', 'repos/acme/app/pulls/12/merge-async'],
    ['api', '-X', 'POST', 'repos/acme/app/pulls/12/auto_merge'],
    ['api', '-X', 'PUT', 'repos/acme/app/pulls/12/merge_queue'],
    ['api', '-X', 'POST', 'repos/acme/app/merge-upstream', '-f', 'branch=main'],
    ['api', '-X', 'PUT', 'repos/acme/app/pulls/12/enqueue'],
    ['api', '-X', 'POST', 'repos/acme/app/pulls/12/merge-queue-entries'],
    ['api', 'repos/acme/app/pulls/12/merge-async', '-f', 'sha=x'],
  ])('%j never reaches GitHub as a ferret, whatever the consent', async (...cols: unknown[]) => {
    const argv = cols as string[];
    const w = world();
    await w.grant();
    const gh = ferretRunner(w);
    expect(await gh.ferret(argv)).toHaveProperty('refused');
    expect(gh.ran).toEqual([]);
  });

  test.each([
    ['api', '-X', 'PUT', 'repos/acme/app/pulls/12/merge-async'],
    ['api', '-X', 'POST', 'repos/acme/app/pulls/12/auto_merge'],
    ['api', '-X', 'POST', 'repos/acme/app/merge-upstream', '-f', 'branch=main'],
  ])('%j is refused for a person too: only the one merge resource is ever written', async (...cols: unknown[]) => {
    const argv = cols as string[];
    const w = world();
    const gh = ferretRunner(w);
    expect(await gh.person(argv)).toHaveProperty('refused');
    expect(await gh.runner.run({ actor: { kind: 'host' } }, { argv, cwd: '/w' })).toHaveProperty('refused');
    expect(gh.ran).toEqual([]);
  });

  test('a repository whose own name has merge in it is not a merge', async () => {
    const w = world();
    const gh = ferretRunner(w);
    expect(
      await gh.runner.run(
        { actor: { kind: 'host' } },
        { argv: ['api', '-X', 'PATCH', 'repos/acme/merge-tool/issues/3', '-f', 'state=closed'], cwd: '/w' },
      ),
    ).not.toHaveProperty('refused', expect.stringContaining('merge'));
  });
});

describe('the merge gate asks the project’s never and the helper rule first, before GitHub or any flag', () => {
  test('a helper whose pull request GitHub cannot find is still sent to its lead, and the audit says helper', async () => {
    const w = world();
    w.lineage = { kind: 'helper', lead: 'jonas' };
    const gh = ferretRunner(w, { pull: 'missing' });
    expect(await gh.ferret(['pr', 'merge', '12'])).toMatchObject({ refused: expect.stringContaining('fy send jonas') });
    expect(gh.audits.at(-1)).toMatchObject({ outcome: 'refused', detail: { reason: 'helper', ferret: 'ferret-1' } });
    expect(w.reads).toEqual([]);
  });

  test('a helper that adds --admin, names no pull request or asks for --auto is sent to its lead, not told about the flag', async () => {
    const w = world();
    w.lineage = { kind: 'helper', lead: 'jonas' };
    const gh = ferretRunner(w);
    for (const argv of [
      ['pr', 'merge', '12', '--admin'],
      ['pr', 'merge', '12', '--auto'],
      ['pr', 'merge'],
      ['api', '-X', 'PUT', 'repos/acme/app/pulls/12/merge', '-f', 'sha=' + HEAD],
    ])
      expect(await gh.ferret(argv)).toMatchObject({ refused: expect.stringContaining('fy send jonas') });
    expect(gh.ran).toEqual([]);
  });

  test('a project that says never refuses before GitHub is asked, for a lead with a grant too', async () => {
    const w = world();
    await w.grant();
    w.setting = 'never';
    const gh = ferretRunner(w, { pull: 'missing' });
    expect(await gh.ferret(['pr', 'merge', '12', '--admin'])).toMatchObject({
      refused: expect.stringContaining('never'),
    });
    expect(gh.audits.at(-1)).toMatchObject({ outcome: 'refused', detail: { reason: 'never' } });
    expect(gh.ran).toEqual([]);
  });

  test('taking an auto-merge back stays its own path: it needs no consent, for a helper or under never', async () => {
    const w = world();
    w.lineage = { kind: 'helper', lead: 'jonas' };
    w.setting = 'never';
    const gh = ferretRunner(w);
    expect(await gh.ferret(['pr', 'merge', '12', '--disable-auto'])).toMatchObject({ exitCode: 0 });
  });

  test('a lead is not sent to anyone: --admin is still named as the problem', async () => {
    const w = world();
    const gh = ferretRunner(w);
    expect(await gh.ferret(['pr', 'merge', '12', '--admin'])).toMatchObject({
      refused: expect.stringContaining('--admin'),
    });
  });
});

describe('a lead under a topic grant merges only through the immediate, head-checked REST merge', () => {
  test('every grant merge is the same REST call as the owner’s yes, pinned to the live head, never --auto', async () => {
    const w = world();
    await w.grant();
    const gh = ferretRunner(w);
    for (const argv of [
      ['pr', 'merge', '12', '--rebase'],
      ['pr', 'merge', '12', '--squash', '--match-head-commit', HEAD],
    ])
      expect(await gh.ferret(argv)).toMatchObject({ exitCode: 0 });
    expect(gh.ran).toEqual([
      immediateMergeArgs('acme/app', 12, 'rebase', HEAD),
      immediateMergeArgs('acme/app', 12, 'squash', HEAD),
    ]);
    expect(gh.ran.flat()).not.toContain('--auto');
    expect(gh.ran.flat()).not.toContain('--admin');
  });

  test('a branch that requires a merge queue says to use GitHub to queue it, and leaves the merge to the owner', async () => {
    const w = world();
    await w.grant();
    const gh = ferretRunner(w, {
      run: async () => ({ exitCode: 1, stdout: '', stderr: 'Changes must be made through the merge queue' }),
    });
    expect(await gh.ferret(['pr', 'merge', '12'])).toMatchObject({
      refused: expect.stringContaining('Use GitHub to queue it'),
    });
    expect(gh.audits.at(-1)).toMatchObject({ outcome: 'refused', detail: { consent: 'topic-grant' } });
  });

  test('a --auto asked under a grant raises no question and sends nothing, and an owner’s yes is not spent by it', async () => {
    const w = world();
    const gh = ferretRunner(w);
    expect(await gh.ferret(['pr', 'merge', '12', '--auto'])).toMatchObject({
      refused: expect.stringContaining('--auto'),
    });
    expect(w.store.asks.size).toBe(0);
  });
});

describe('a direct push to the default branch asks the owner about that push (D18)', () => {
  const OLD = '1'.repeat(40);
  const NEW = '2'.repeat(40);
  const push = (extra: Partial<PushTarget> = {}): PushTarget => ({
    project: PROJECT,
    account: ACCOUNT as never,
    repo: 'acme/app',
    ferret: 'ferret-1',
    ref: 'refs/heads/main',
    oldSha: OLD,
    newSha: NEW,
    ...extra,
  });
  const answer = async (w: World, said: typeof YES | typeof NO): Promise<void> => {
    const ask = [...w.store.asks.values()].at(-1);
    await w.store.view('agenda').answer(ask!.full.id, said, { requestId: `push-${ask!.full.id}`, by: 'device:phone' });
  };

  test("a push to the default branch is the lead's own decision where the project says always, and asked where it says ask", async () => {
    const w = world();
    w.setting = 'always';
    expect(await w.consent.decidePush(push())).toEqual({ allowed: true, source: { kind: 'lead' } });
    expect(w.store.asks.size).toBe(0);
    // A push that overwrites what the branch holds, or one that cannot be told, asks too; one that only adds goes.
    for (const overwrites of [true, 'throws'] as const) {
      const over = world();
      over.setting = 'always';
      over.overwrites = overwrites;
      expect(await over.consent.decidePush(push())).toMatchObject({
        allowed: false,
        sentence: expect.stringContaining('Still waiting'),
      });
      expect(over.store.asks.size).toBe(1);
    }
    // The question of a push that overwrites says so, in its title and its first line; a plain push asked for does not.
    const said = world();
    said.setting = 'always';
    said.overwrites = true;
    await said.consent.decidePush(push());
    const [card] = [...said.store.asks.values()];
    expect(card?.full.title).toBe('Willow wants to merge by overwriting main');
    expect(card?.full.why.split('\n')[0]).toContain('this replaces what main of acme/app holds now');
    // Deleting the default branch is deleting for good: it asks whatever the project says.
    expect(await w.consent.decidePush(push({ newSha: '0'.repeat(40) }))).toMatchObject({
      allowed: false,
      sentence: expect.stringContaining('Still waiting'),
    });
    expect(w.store.asks.size).toBe(1);
    w.setting = 'never';
    expect(await w.consent.decidePush(push())).toMatchObject({ allowed: false, reason: 'never' });
    w.setting = 'ask';
    w.lineage = { kind: 'helper', lead: 'jonas' };
    expect(await w.consent.decidePush(push())).toMatchObject({ allowed: false, reason: 'helper' });
  });

  test('a topic grant does not cover a push: the owner is asked, and the call does not wait', async () => {
    let slept = 0;
    const w = world({
      waitMs: 60_000,
      sleep: async () => {
        slept += 1;
      },
    });
    await w.grant();
    const verdict = await w.consent.decidePush(push());
    expect(verdict).toMatchObject({ allowed: false, sentence: expect.stringContaining('Still waiting') });
    expect(slept).toBe(0);
    expect(w.asked).toEqual([]);
    const [ask] = [...w.store.asks.values()];
    expect(ask?.full.title).toBe('Willow wants to merge by pushing to main');
    expect(ask?.full.why.split('\n')[0]).toBe(
      'No pull request: pushes to main of acme/app. A yes lets only this one push through.',
    );
    expect(ask?.full.why).toContain('- From `');
    expect(ask?.full.context).toBeUndefined();
  });

  test('deleting the branch is asked in those words', async () => {
    const w = world();
    await w.consent.decidePush(push({ newSha: '0'.repeat(40) }));
    expect([...w.store.asks.values()][0]?.full.title).toContain('by deleting main');
    expect([...w.store.asks.values()][0]?.full.why.split('\n')[0]).toBe(
      'No pull request: deletes main of acme/app. A yes lets only this one deletion through.',
    );
  });

  test('his yes is one push of those commits, and no other', async () => {
    const w = world();
    await w.consent.decidePush(push());
    await answer(w, YES);
    expect(await w.consent.decidePush(push())).toMatchObject({ allowed: true, source: { kind: 'owner-yes' } });
    // Spent: the same push asked again is a new question, never the old yes.
    expect(await w.consent.decidePush(push())).toMatchObject({
      allowed: false,
      sentence: expect.stringContaining('Still waiting'),
    });
    expect(await w.consent.decidePush(push({ newSha: '3'.repeat(40) }))).toMatchObject({
      allowed: false,
      sentence: expect.stringContaining('Still waiting'),
    });
  });

  test('his no is a no', async () => {
    const w = world();
    await w.consent.decidePush(push());
    await answer(w, NO);
    expect(await w.consent.decidePush(push())).toMatchObject({
      allowed: false,
      sentence: expect.stringContaining('said no'),
    });
  });

  test('never, a helper and an unplaceable ferret are refused without asking', async () => {
    const w = world();
    w.setting = 'never';
    expect(await w.consent.decidePush(push())).toMatchObject({ allowed: false, reason: 'never' });
    w.setting = 'ask';
    w.lineage = { kind: 'helper', lead: 'jonas' };
    expect(await w.consent.decidePush(push())).toMatchObject({ allowed: false, reason: 'helper' });
    w.lineage = { kind: 'unknown' };
    expect(await w.consent.decidePush(push())).toMatchObject({ allowed: false, reason: 'helper' });
    expect(w.store.asks.size).toBe(0);
  });
});

describe('the person merged it by a press on a card', () => {
  const PRESS = { repo: 'acme/app', number: 12, headSha: HEAD };
  const toldTo = (w: World) => [...w.store.told].map(id => id.split(':').at(-1));
  const SAID = 'The person merged acme/app#12 themselves. Nothing is left to merge.';

  test('its open question closes, and a waiting `gh pr merge` hears that it is merged', async () => {
    let w: World | undefined;
    let slept = 0;
    w = world({
      waitMs: 60_000,
      sleep: async () => {
        slept += 1;
        if (slept === 1) await w?.consent.mergedByPerson({ ...PRESS, ferret: 'ferret-1' });
      },
    });
    const verdict = await w.consent.decide(target());
    expect(verdict).toMatchObject({ allowed: false, sentence: SAID });
    const [ask] = [...w.store.asks.values()];
    expect(ask?.full.state).toBe('dismissed');
    expect(ask?.full.closeReason).toBe('approved');
    // Run again later: no new question for something that is merged.
    expect(await w.consent.decide(target())).toEqual({ allowed: false, reason: 'merged', sentence: SAID });
    expect(w.store.asks.size).toBe(1);
  });

  test('the ferret of the card and the one whose question stood open hear it once each, though two devices pressed', async () => {
    const w = world();
    await w.consent.decide(target());
    for (const ferret of ['ferret-9', 'ferret-9']) await w.consent.mergedByPerson({ ...PRESS, ferret });
    expect(toldTo(w)).toEqual(['ferret-9', 'ferret-1']);
  });

  test('a question about another pull request, or another repository, stays open', async () => {
    const w = world();
    await w.consent.decide(target({ number: 13 }));
    await w.consent.decide(target({ repo: 'acme/other' }));
    await w.consent.mergedByPerson(PRESS);
    expect([...w.store.asks.values()].map(ask => ask.full.state)).toEqual(['open', 'open']);
    expect(toldTo(w)).toEqual([]);
  });

  test('merged at GitHub: its question closes by itself, never as a yes, and the ferret that asked hears it once', async () => {
    const w = world();
    await w.consent.decide(target());
    await w.consent.mergedAtGithub(PRESS);
    await w.consent.mergedAtGithub(PRESS);
    const [ask] = [...w.store.asks.values()];
    expect([ask?.full.state, ask?.full.closeReason]).toEqual(['dismissed', 'source-gone']);
    expect(toldTo(w)).toEqual(['ferret-1']);
    expect(await w.consent.decide(target())).toEqual({
      allowed: false,
      reason: 'merged',
      sentence: 'acme/app#12 is merged already. Nothing is left to merge.',
    });
  });

  test('after a press here, GitHub saying the same changes nothing', async () => {
    const w = world();
    await w.consent.decide(target());
    await w.consent.mergedByPerson(PRESS);
    await w.consent.mergedAtGithub(PRESS);
    expect([...w.store.asks.values()].map(ask => ask.full.closeReason)).toEqual(['approved']);
    expect(await w.consent.decide(target())).toMatchObject({ sentence: SAID });
  });

  test('without an agenda nothing breaks', async () => {
    await world({ asks: false }).consent.mergedByPerson({ ...PRESS, ferret: 'ferret-1' });
    await world({ asks: false }).consent.mergedAtGithub(PRESS);
  });
});

describe('what a card says of the review', () => {
  test('passed, not passed; and nothing where nobody can say', async () => {
    const w = world();
    const pull = { repo: 'acme/app', number: 12, headSha: HEAD };
    expect(await w.consent.reviewed(pull)).toBe(true);
    w.passed = undefined;
    expect(await w.consent.reviewed(pull)).toBe(false);
    // Where no rounds run on this machine a head they have not passed is "not known", never "not reviewed".
    w.loopsOff = true;
    expect(await w.consent.reviewed(pull)).toBeUndefined();
  });
});
