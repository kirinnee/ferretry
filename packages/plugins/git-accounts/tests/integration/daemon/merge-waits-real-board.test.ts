/**
 * A ferret's governed `gh pr merge` against the REAL Board gate: what the board says should merge first (a stack, a dependency) is read through Pulls' one
 * merge-order reader into the runner, and stands in the answer of the merge. It holds no merge back; the owner's own "may ferrets merge" does.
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

describe('a ferret’s merge says what the board has before it, and goes out', () => {
  test('the stacked top PR merges, and its answer names the task it waits on', async () => {
    const store = new MemoryBoardStore([lowerTask(), stackedTask()]);
    const w = rig(store);
    expect((await w.service.mergeGate(prLink(2).url)).waits).toMatchObject([
      { card: { id: 'F2' }, on: { id: 'F1' }, until: 'stack-after' },
    ]);

    expect(await w.merge(2)).toEqual({
      exitCode: 0,
      stdout: 'merged',
      stderr: expect.stringContaining('For you to know: on the board &F2 waits on &F1 (stack-after).'),
    });
    expect(w.ran).toHaveLength(1);
    expect(w.audits.at(-1)).toMatchObject({ outcome: 'succeeded' });
  });

  test('nothing is said where nothing waits: the lower PR, and the top one once the lower is merged', async () => {
    const store = new MemoryBoardStore([lowerTask(), stackedTask()]);
    const w = rig(store);
    expect(await w.merge(1)).toEqual({ exitCode: 0, stdout: 'merged', stderr: '' });
    store.cards.set('F1', lowerTask('merged') as never);
    expect(await w.merge(2)).toEqual({ exitCode: 0, stdout: 'merged', stderr: '' });
    expect(w.ran).toHaveLength(2);
  });

  test('a stack recorded while the merge-intent audit is pending is said too: the gate is read once, right before the send', async () => {
    const store = new MemoryBoardStore([lowerTask(), { ...stackedTask(), dependsOn: [] }]);
    const w = rig(store, {
      duringAudit: event => {
        if (event.includes('merge')) store.cards.set('F2', stackedTask() as never);
      },
    });
    expect(await w.merge(2)).toMatchObject({ exitCode: 0, stderr: expect.stringContaining('&F2 waits on &F1') });
    expect(w.reads).toEqual(['acme/app#2']);
  });

  test('the final consent verification is the last await before the send, after the last gate read', async () => {
    const w = rig(new MemoryBoardStore([lowerTask(), { ...stackedTask(), dependsOn: [] }]));
    expect(await w.merge(2)).toMatchObject({ exitCode: 0 });
    expect(w.events.slice(-3)).toEqual(['gate', 'verify', 'run']);
  });

  test('consent changed to never while the gate read is pending refuses: nothing is sent', async () => {
    const store = new MemoryBoardStore([lowerTask(), { ...stackedTask(), dependsOn: [] }]);
    let never = false;
    const w = rig(store, {
      verify: () =>
        never ? { allowed: false, sentence: 'The owner turned merging off.', reason: 'never' as const } : undefined,
    });
    const original = store.read.bind(store);
    store.read = async scope => {
      const answer = await original(scope);
      never = true;
      return answer;
    };
    expect(await w.merge(2)).toEqual({ refused: 'The owner turned merging off.' });
    expect(w.reads).toHaveLength(1);
    expect(w.events.at(-1)).toBe('verify');
    expect(w.ran).toEqual([]);
  });

  test('32 open build-after dependencies: the answer is a valid one, names ten and says "and 22 more"', async () => {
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
    const parsed = GhRunAnswerSchema.parse(answer);
    // Counted first: the look at the whole answer may write its matcher into it.
    expect(JSON.stringify(parsed).match(/\(build-after\)/gu)).toHaveLength(10);
    expect(parsed).toMatchObject({ exitCode: 0, stderr: expect.stringContaining('and 22 more') });
    expect(w.ran).toHaveLength(1);
  });

  test('a gate that cannot be read holds nothing back: the merge goes out and says that the waits could not be read', async () => {
    const store = new MemoryBoardStore([lowerTask(), stackedTask()]);
    const w = rig(store);
    w.service.mergeGate = async () => {
      throw new Error('board down');
    };
    expect(await w.merge(2)).toMatchObject({ exitCode: 0, stderr: expect.stringContaining("board's waits") });
    expect(w.ran).toHaveLength(1);
  });
});
