/**
 * A ferret's governed `gh pr merge` against the REAL Board gate (E2E blocker 2): the stack wait a stacked task holds on the task
 * below it is read through Pulls' one merge-order reader into the runner, and refuses the merge until the lower PR has merged.
 * The same wait, made after consent was given but before the merge was dispatched, refuses at dispatch.
 */
import { describe, expect, test } from 'bun:test';
import { GhRunAnswerSchema, START_RULES } from '../../../contract/index.ts';
import { type PrLink, PrLinkSchema } from '../../../../board/contract/index.ts';
import { BoardService } from '../../../../board/daemon/lib/board/service.ts';
import { boardTask, MemoryBoardStore, NOW, world } from '../../../../board/tests/support/board.ts';
import { readMergeHold } from '../../../../pulls/daemon/features/merge/order.ts';
import { GhRunner } from '../../../daemon/features/gh-run/gh-runner.ts';
import type { MergeConsentSource } from '../../../contract/index.ts';
import type { MergeRefusal } from '../../../daemon/features/merge-consent/resolver.ts';
import { unusedAsking } from '../../support/unused-asking.ts';
import { fakeCheckouts } from '../../unit/fake-checkouts.ts';

const ACCOUNT = 'github-4242';
const PROJECT = '00000000-0000-4000-8000-000000000001';
const HEAD = 'a'.repeat(40);
const SOURCE: MergeConsentSource = { kind: 'topic-grant', tasks: ['F1'], topics: ['A1'] };

const prLink = (number: number, state: PrLink['state'] = 'open'): PrLink =>
  PrLinkSchema.parse({
    url: `https://github.com/acme/app/pull/${String(number)}`,
    number,
    repo: 'acme/app',
    state,
    draft: false,
    checks: 'passing',
    checksRevision: HEAD,
    mergedAt: state === 'merged' ? NOW : null,
    mergeSha: state === 'merged' ? 'b'.repeat(40) : null,
    polledAt: NOW,
    releasedIn: null,
  });

const lowerTask = (state: PrLink['state'] = 'open') => {
  const task = boardTask({ id: 'F1', work: { kind: 'make', stage: 'work' } });
  return { ...task, links: { ...task.links, prs: [prLink(1, state)] } };
};
const stackedTask = () => {
  const task = boardTask({
    id: 'F2',
    work: { kind: 'make', stage: 'work' },
    dependsOn: [{ task: { id: 'F1' }, until: 'stack-after', freedBy: 'merged', since: NOW }],
  });
  return { ...task, links: { ...task.links, prs: [prLink(2)] } };
};

/** The runner with the REAL gate behind `mergeOrder`: Board's service, through Pulls' reader, exactly as the daemon wires it. */
function rig(
  store: MemoryBoardStore,
  options: {
    readonly duringAudit?: (event: string) => void;
    /** What the owner's live setting says at the final verification (default: still granted). */
    readonly verify?: () =>
      | { readonly allowed: false; readonly sentence: string; readonly reason?: MergeRefusal }
      | undefined;
  } = {},
) {
  const service = new BoardService(world({ store }));
  const ran: string[][] = [];
  const dispatched: string[] = [];
  const reads: string[] = [];
  /** The order the runner reached its ports in: the final verification must be the last of them before the send. */
  const events: string[] = [];
  const audits: { outcome: string; detail: Record<string, unknown> }[] = [];
  const free = { allowed: true as const, source: SOURCE };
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
        const number = /\/pulls\/(\d+)$/u.exec(call.path)?.[1];
        if (number === undefined) return { status: 404, body: {}, headers: {} };
        return { status: 200, body: { state: 'open', title: `PR ${number}`, head: { sha: HEAD } }, headers: {} };
      },
      run: async (_account, spec) => {
        events.push('run');
        ran.push([...spec.args]);
        return { exitCode: 0, stdout: 'merged', stderr: '' };
      },
    },
    consent: {
      refusal: async () => undefined,
      decide: async () => free,
      dispatch: async () => {
        dispatched.push('dispatch');
        return free;
      },
      verify: async () => {
        events.push('verify');
        await Promise.resolve();
        return options.verify?.() ?? free;
      },
    },
    mergeOrder: async (repo, number) => {
      events.push('gate');
      reads.push(`${repo.owner}/${repo.name}#${String(number)}`);
      return await readMergeHold({ mergeGate: pr => service.mergeGate(pr) }, repo, number);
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
      options.duringAudit?.(String(draft.event));
      await Promise.resolve();
      audits.push({ outcome: draft.outcome, detail: draft.detail as Record<string, unknown> });
    },
  });
  const merge = async (number: number) =>
    await runner.run(
      { actor: { kind: 'host' }, ferret: 'ferret-1' },
      { argv: ['pr', 'merge', String(number), '--squash'], cwd: '/w' },
    );
  return { merge, ran, dispatched, reads, events, audits, service };
}

describe('a ferret merge reads the board gate’s task waits through the one reader', () => {
  test('the stacked top PR is refused, naming the task it waits on; nothing is dispatched or run', async () => {
    const store = new MemoryBoardStore([lowerTask(), stackedTask()]);
    const w = rig(store);
    expect((await w.service.mergeGate(prLink(2).url)).waits).toMatchObject([
      { card: { id: 'F2' }, on: { id: 'F1' }, until: 'stack-after' },
    ]);

    expect(await w.merge(2)).toEqual({ refused: expect.stringContaining('&F2 waits on &F1 (stack-after)') });
    expect(w.dispatched).toEqual([]);
    expect(w.ran).toEqual([]);
    expect(w.audits.at(-1)).toMatchObject({ outcome: 'refused', detail: { reason: 'repo-order' } });
  });

  test('the lower PR is not held by the stack and merges; then the top is admitted', async () => {
    const store = new MemoryBoardStore([lowerTask(), stackedTask()]);
    const w = rig(store);
    expect(await w.merge(1)).toMatchObject({ exitCode: 0 });
    expect(w.ran).toHaveLength(1);

    store.cards.set('F1', lowerTask('merged') as never);
    expect(await w.merge(2)).toMatchObject({ exitCode: 0 });
    expect(w.ran).toHaveLength(2);
  });

  test('a stack made after the first read, during consent, refuses at dispatch', async () => {
    const store = new MemoryBoardStore([lowerTask(), { ...stackedTask(), dependsOn: [] }]);
    const w = rig(store);
    // The first read finds the PR free; the stack is stored right after it, before the dispatch boundary reads again.
    const original = store.read.bind(store);
    let stacked = false;
    store.read = async scope => {
      const answer = await original(scope);
      if (!stacked) {
        stacked = true;
        store.cards.set('F2', stackedTask() as never);
      }
      return answer;
    };

    expect(await w.merge(2)).toEqual({ refused: expect.stringContaining('&F2 waits on &F1 (stack-after)') });
    expect(w.reads).toHaveLength(2);
    expect(w.dispatched).toEqual([]);
    expect(w.ran).toEqual([]);
  });

  test('a stack recorded while the merge-intent audit is pending refuses: the gate is the last thing read before the send', async () => {
    const store = new MemoryBoardStore([lowerTask(), { ...stackedTask(), dependsOn: [] }]);
    const w = rig(store, {
      duringAudit: event => {
        if (event.includes('merge')) store.cards.set('F2', stackedTask() as never);
      },
    });
    expect((await w.service.mergeGate(prLink(2).url)).waits).toEqual([]);
    expect(await w.merge(2)).toEqual({ refused: expect.stringContaining('&F2 waits on &F1 (stack-after)') });
    // The first read, the read before the yes is spent, and the one after the audit and the consent check.
    expect(w.reads).toHaveLength(3);
    expect(w.ran).toEqual([]);
    expect((await w.service.mergeGate(prLink(2).url)).waits).toHaveLength(1);
    expect(w.audits.at(-1)).toMatchObject({ outcome: 'refused', detail: { reason: 'repo-order' } });
  });

  test('the final consent verification is the last await before the send, after the last gate read', async () => {
    const w = rig(new MemoryBoardStore([lowerTask(), { ...stackedTask(), dependsOn: [] }]));
    expect(await w.merge(2)).toMatchObject({ exitCode: 0 });
    expect(w.events.slice(-3)).toEqual(['gate', 'verify', 'run']);
  });

  test('consent changed to never while the final gate read is pending refuses: nothing is sent', async () => {
    const store = new MemoryBoardStore([lowerTask(), { ...stackedTask(), dependsOn: [] }]);
    let never = false;
    const w = rig(store, {
      verify: () =>
        never ? { allowed: false, sentence: 'The owner turned merging off.', reason: 'never' as const } : undefined,
    });
    // The third read of the board's gate is the final one: the owner's setting changes while it is pending.
    const original = store.read.bind(store);
    store.read = async scope => {
      const answer = await original(scope);
      if (w.reads.length === 3) never = true;
      return answer;
    };
    expect(await w.merge(2)).toEqual({ refused: 'The owner turned merging off.' });
    expect(w.reads).toHaveLength(3);
    expect(w.events.at(-1)).toBe('verify');
    expect(w.ran).toEqual([]);
  });

  test('32 open build-after dependencies: the refusal is a valid answer, names ten and says "and 22 more"', async () => {
    const lows = Array.from({ length: 32 }, (_, index) =>
      boardTask({ id: `F${String(10 + index)}`, work: { kind: 'make', stage: 'work' } }),
    );
    const top = {
      ...stackedTask(),
      dependsOn: lows.map(low => ({ task: { id: low.id }, until: 'build-after', freedBy: 'merged', since: NOW })),
    };
    const w = rig(new MemoryBoardStore([lowerTask(), ...lows, top] as never));
    expect((await w.service.mergeGate(prLink(2).url)).waits).toHaveLength(32);
    const answer = await w.merge(2);
    // The answer the route sends: it parses (a refusal is at most 1000 characters), and it points at \`fy task merge-gate\`.
    const parsed = GhRunAnswerSchema.parse(answer);
    expect(parsed).toEqual({ refused: expect.stringContaining('and 22 more') });
    expect(JSON.stringify(parsed)).toContain('fy task merge-gate');
    expect(JSON.stringify(parsed).match(/\(build-after\)/gu)).toHaveLength(10);
    expect(w.ran).toEqual([]);
  });

  test('a gate that cannot be read is no clearance: a throwing board refuses, saying the waits could not be read', async () => {
    const store = new MemoryBoardStore([lowerTask(), stackedTask()]);
    const w = rig(store);
    w.service.mergeGate = async () => {
      throw new Error('board down');
    };
    expect(await w.merge(2)).toEqual({ refused: expect.stringContaining("board's waits") });
    expect(w.ran).toEqual([]);
  });
});
