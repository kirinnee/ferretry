import { describe, expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, ferretStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { ApiRequest, CallStanding } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { type TestHost, testHost, type TestHostOptions } from '@ferretry/kernel/testing';
import {
  FerretFiles,
  FerretsPort,
  type FerretId,
  type FerretRecord,
  type FerretWorkRule,
  FerretWorkRules,
  type HandOver,
} from '../../../../contract/index.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';
import ferrets from '../../../../daemon/index.ts';
import { HOOK_ASK_LIMIT } from '../../../../daemon/lib/hook-signal/limiter.ts';

/** `POST /v1/ferrets/hook-ask` over the real Ferrets daemon half, with Board's seat as a fake that has a word for `f1` alone. */
const ASK = '/v1/ferrets/hook-ask';
const callerHeader = 'x-test-caller';
const standingFor = (request: ApiRequest): CallStanding => {
  const raw = request.headers.get(callerHeader);
  return raw?.startsWith('ferret:') === true ? ferretStanding(raw.slice(7) as FerretId) : ownerStanding();
};
const as = (ferret: string) => ({ headers: { [callerHeader]: `ferret:${ferret}` } });

const record = (id: string): FerretRecord => ({
  format: 1,
  id: ferretId(id),
  name: id,
  role: 'lead',
  harness: 'claude-code',
  runner: 'tmux',
  folder: `/work/${id}`,
  state: 'working',
  createdAt: T0,
  stateAt: T0,
});

const start = async (rule: FerretWorkRule | undefined, spawn?: TestHostOptions['spawn']): Promise<TestHost> => {
  const taker = implementDaemon(
    definePlugin({
      id: 'board',
      title: 'Board (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: FerretWorkRules }] },
    }),
    {
      build: () => ({ hooks: { 'ferret.work-rule': () => (rule === undefined ? [] : [{ id: 'board', item: rule }]) } }),
    },
  );
  const first = await testHost({
    everyDirectory: true,
    ...(spawn === undefined ? {} : { spawn }),
    plugins: [ferrets, taker],
    gate: new StandInAdmission(standingFor),
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
  });
  for (const each of [record('f1'), record('f2')])
    first.state('ferrets').plant(FerretFiles, JSON.stringify(each), each.id);
  return await first.restart();
};

const rule: FerretWorkRule = {
  note: async ferret => (ferret === ferretId('f1') ? 'triage the wish' : undefined),
  handOver: async ferret => (ferret === ferretId('f1') ? 'triage first' : undefined),
};

describe('POST /v1/ferrets/hook-ask', () => {
  test('a ferret hears the word of its own work, as the output of its harness’s hook', async () => {
    const h = await start(rule);
    const note = await h.request('POST', ASK, { ...as('f1'), body: { event: 'prompt' } });
    expect([note.status, note.json()]).toEqual([
      200,
      { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'triage the wish' } },
    ]);
    const refused = await h.request('POST', ASK, { ...as('f1'), body: { event: 'hand-over' } });
    expect(refused.json()).toMatchObject({ hookSpecificOutput: { permissionDecisionReason: 'triage first' } });
    const other = await h.request('POST', ASK, { ...as('f2'), body: { event: 'hand-over' } });
    expect([other.status, other.json()]).toEqual([200, {}]);
  });

  test('nothing is said, and nothing is stopped, where nobody keeps the work or the rule breaks', async () => {
    const nobody = await start(undefined);
    expect((await nobody.request('POST', ASK, { ...as('f1'), body: { event: 'hand-over' } })).json()).toEqual({});
    const broken = await start({
      note: async () => {
        throw new Error('no');
      },
      handOver: async () => {
        throw new Error('no');
      },
    });
    const answer = await broken.request('POST', ASK, { ...as('f1'), body: { event: 'hand-over' } });
    expect([answer.status, answer.json()]).toEqual([200, {}]);
  });

  test('a person has no ferret to ask about; over the limit a ferret goes on, and another one is still heard', async () => {
    const h = await start(rule);
    expect((await h.request('POST', ASK, { body: { event: 'prompt' } })).status).toBe(403);
    for (let count = 0; count < HOOK_ASK_LIMIT.reports; count += 1)
      await h.request('POST', ASK, { ...as('f1'), body: { event: 'hand-over' } });
    const over = await h.request('POST', ASK, { ...as('f1'), body: { event: 'hand-over' } });
    expect([over.status, over.json()]).toEqual([200, {}]);
    expect((await h.request('POST', ASK, { ...as('f2'), body: { event: 'prompt' } })).status).toBe(200);
  });
});

describe('a harness whose tool requests reach the daemon asks the same rule by the port', () => {
  const askedBy = async (git: (args: readonly string[]) => number | null) => {
    const asked: string[] = [];
    const h = await start(rule, async (_program, args) => {
      asked.push(args.join(' '));
      return { exitCode: git(args), signal: null, stdout: '', stderr: '' };
    });
    const port = h.provided(FerretsPort);
    return {
      asked,
      may: async (ferret: string, acts: readonly HandOver[]) => await port.mayHandOver?.(ferretId(ferret), acts),
    };
  };
  /** A repository where no merge, rebase, cherry-pick or revert waits. */
  const quiet = (args: readonly string[]): number => (args.includes('--verify') ? 1 : 0);

  test('a push and a pull request ask at once; a commit asks when it is new work, in the folder it goes to', async () => {
    const { asked, may } = await askedBy(quiet);
    expect(await may('f1', [{ act: 'push' }])).toBe('triage first');
    expect(await may('f1', [{ act: 'pull-request' }])).toBe('triage first');
    expect(asked).toEqual([]);
    expect(await may('f1', [{ act: 'commit', folder: 'part' }])).toBe('triage first');
    expect(asked[0]).toContain('-C /work/f1/part rev-parse');
    expect(await may('f2', [{ act: 'commit' }])).toBeUndefined();
  });

  test('a commit that ends a merge goes, and so does one whose folder nobody can read; what stands behind it is still asked', async () => {
    const { asked, may } = await askedBy(() => 0);
    expect(await may('f1', [{ act: 'commit' }])).toBeUndefined();
    expect(await may('f1', [{ act: 'commit' }, { act: 'push' }])).toBe('triage first');
    const before = asked.length;
    expect(await may('f1', [{ act: 'commit', unsure: true }])).toBeUndefined();
    expect(await may('nobody', [{ act: 'commit' }])).toBeUndefined();
    expect(asked).toHaveLength(before);
  });
});
