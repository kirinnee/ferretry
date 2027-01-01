/**
 * THE MERGE GRANT OVER THE REAL STORES (D18): the real `mergeWiring`, over a real Board (`board.sqlite`), real Asks
 * (`asks.sqlite`, the real topic services and answers feed), the real Loops round runner and its stores, and a real state
 * folder. Only what is outside those is stood in: the ferrets' lineage, the role ferrets the rounds start, and CI.
 *
 * One story, in order: a task's spec is approved on a topic, its rounds pass a head, and then each thing that may or may not
 * merge it is tried.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplyingAnswer, AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { itemFile } from '@ferretry/core-asks/contract/v2/testing';
import { state, systemClock } from '@ferretry/kernel/host';
import type { BoardApi } from '@ferretry/plugin-board/contract';
import { TopicFieldsService } from '../../../../../core/asks/daemon/lib/topics/fields.ts';
import { TopicsService } from '../../../../../core/asks/daemon/lib/topics/service.ts';
import { type AsksRig, asksRig } from '../../../../../core/asks/tests/support/daemon/asks-db-rig.ts';
import { requiredSections, type TaskId, triageDepth, workSpecOf } from '../../../../board/contract/index.ts';
import { AnswerFeed } from '../../../../board/daemon/adapters/answer-feed.ts';
import { AsksThreads, entryOfKey } from '../../../../board/daemon/adapters/asks.ts';
import { actorOf, BoardService, requireValidTask } from '../../../../board/daemon/lib/board/index.ts';
import { KeyedSerial } from '../../../../board/daemon/lib/projects/index.ts';
import { RoundOutcomeService } from '../../../../board/daemon/lib/work/round-outcome-service.ts';
import { specWiring } from '../../../../board/daemon/spec-wiring.ts';
import { boardTask, PROJECT, world as boardWorld } from '../../../../board/tests/support/board.ts';
import { doorTo, raiseOld, roundWork } from '../../../../board/tests/support/work.ts';
import { type BoardDbRig, boardDbRig } from '../../../../board/tests/support/board-db-rig.ts';
import { triage } from '../../../../board/tests/unit/work/fixtures.ts';
import { boardAdapter } from '../../../../loops/daemon/lib/rounds/adapters.ts';
import { judgePassedOn } from '../../../../loops/daemon/lib/rounds/judged.ts';
import { HEAD_A, HEAD_B, SPEC } from '../../../../loops/tests/support/rounds-facts.ts';
import { CONFIG, review, rig as roundsRig, toReviewing } from '../../../../loops/tests/support/rounds-rig.ts';
import { MergeClaimsState, MergeGrantsState, MergeRequestsState, START_RULES } from '../../../contract/index.ts';
import { AskPasses } from '../../../daemon/features/gh-ask/passes.ts';
import type { MergeTarget } from '../../../daemon/features/merge-consent/resolver.ts';
import { mergeWiring } from '../../../daemon/features/merge-consent/wiring.ts';
import { mergeGrantFacts } from '../../../daemon/lib/merge-grant/facts.ts';
import { topicGrant } from '../../../daemon/lib/merge-grant/topic-grant.ts';

const LEAD = 'fy-lead';
const HELPER = 'fy-helper';
const TASK = 'F12' as TaskId;
const URL_12 = 'https://github.com/o/r/pull/12';
const OWNER = { kind: 'owner' } as const;
const pr = (specVersion?: number) => ({
  url: URL_12,
  number: 12,
  repo: 'o/r',
  state: 'open' as const,
  draft: false,
  checks: 'passing' as const,
  mergedAt: null,
  mergeSha: null,
  releasedIn: null,
  polledAt: new Date(Date.now()).toISOString(), // the snapshot is fresh whenever the test runs
  ...(specVersion === undefined ? {} : { specVersion }),
});
const target = (extra: Partial<MergeTarget> = {}): MergeTarget => ({
  project: PROJECT,
  account: 'github-1' as never,
  repo: 'o/r',
  number: 12,
  title: 'Refuse a blank name',
  headSha: HEAD_A,
  ferret: LEAD,
  ...extra,
});

let asksDb: AsksRig;
let boardDb: BoardDbRig;
let home = '';

beforeAll(async () => {
  asksDb = await asksRig({
    now: () => new Date().toISOString(),
    tellers: new Set(['vault', 'accounts', 'board', 'git-accounts']),
  });
  boardDb = await boardDbRig();
  home = await mkdtemp(join(tmpdir(), 'fy-merge-grant-'));
});
afterAll(async () => {
  await asksDb.dispose();
  await boardDb.dispose();
  await rm(home, { recursive: true, force: true });
});

/** The stack as the daemon composes it, with a task at spec on a topic the owner has not yet said anything about. */
async function stack() {
  const deps = {
    store: asksDb.store(),
    asks: asksDb.service(),
    clock: { now: () => new Date().toISOString() },
    publish: { changed: () => {} },
  };
  /** Whether the Topics plugin is on, asked at each call as the daemon asks it (`topicsLive`). */
  let live = true;
  const topics = new TopicsService({ ...deps, activity: () => 'unavailable', topicsLive: () => live });
  const fields = new TopicFieldsService({ ...deps, topics });
  /** One plugin's view of Asks, composed the way `core/asks/daemon/index.ts` does it. */
  const asksView = (plugin: string): AsksApiV2 => {
    const view = asksDb.service().view(plugin);
    const extra: Partial<AsksApiV2> = {
      raiseAgenda: (agenda, meta) => topics.raiseAgenda(plugin, agenda, meta),
      standingTopic: input => topics.standingTopic(plugin, input),
      // The permission gate as `core/asks/daemon/index.ts` wires it: topics off, a topic has no stored word to read (it counts as `ask`),
      // and the owner's word cannot be recorded (absent, never a quiet no-op). THIS COPIES the gate of the daemon by hand, so it would stay green if the
      // real one broke: the other half of the chain (a real host reads nothing while topics are off) is proved by core/asks tests/unit/daemon/topics-gate.test.ts.
      topicFields: topic => (live ? fields.topicFields(topic) : Promise.resolve(undefined)),
      get setTopicAutonomy() {
        return live
          ? (...args: Parameters<NonNullable<AsksApiV2['setTopicAutonomy']>>) =>
              fields.setTopicAutonomy(plugin, ...args)
          : undefined;
      },
    };
    return new Proxy(view, {
      get: (from, property) => {
        if (property in extra) return (extra as Record<string | symbol, unknown>)[property];
        const member = Reflect.get(from, property) as unknown;
        return typeof member === 'function' ? (member as (...args: unknown[]) => unknown).bind(from) : member;
      },
    });
  };

  const topic = await topics.createTopic(
    'asks',
    { topic: { title: 'Names', premise: 'Names.', tabs: [] } },
    { requestId: crypto.randomUUID(), by: 'host' },
  );
  const record = triage();
  const ports = boardWorld({ store: boardDb.store as never, serial: new KeyedSerial() });
  const service = new BoardService(ports);
  const seed = async (task: ReturnType<typeof boardTask>): Promise<void> => {
    await boardDb.store.write(task.id as TaskId, async () => ({ task, result: null }));
  };
  await seed(
    boardTask({
      id: TASK,
      owner: LEAD,
      askedBy: 'person',
      links: { prs: [pr()], branch: null, commits: [], docs: [] },
      work: { kind: 'make', stage: 'spec', triage: record, topic: { ferret: 'lead', id: topic.id } },
    }),
  );

  const boardAsks = asksView('board');
  const wiring = specWiring({
    tell: undefined,
    lines: { judge: async () => 'tell' },
    ports: {
      store: boardDb.store,
      clock: ports.clock,
      names: ports.names,
      machineId: ports.machineId,
      serial: ports.serial,
      valid: requireValidTask,
      actorOf: (caller: never) => actorOf(caller, ports.names),
    } as never,
    host: service,
    ...{ asks: boardAsks, door: doorTo(boardAsks) },
  });
  boardAsks.registerSource({
    apply: async (answer: ApplyingAnswer) => {
      const outcome = await wiring.apply(entryOfKey(answer.raiseKey ?? ''), answer, false);
      return outcome === undefined || outcome === 'applied' ? 'applied' : { refused: outcome.refused };
    },
  });
  let log = { format: 1 as const, cursor: null as string | null, answered: {}, retrying: null };
  const feed = new AnswerFeed(
    boardAsks,
    {
      read: async () => log,
      write: async value => {
        log = value as typeof log;
      },
    },
    async answer => {
      const outcome = await wiring.apply(entryOfKey(answer.raiseKey ?? ''), answer as never, true);
      return outcome === undefined || outcome === 'applied'
        ? 'applied'
        : outcome.kind === 'gone'
          ? 'gone'
          : { refused: outcome.refused, retry: outcome.kind === 'transient' };
    },
    async () => undefined,
    { warn: () => undefined },
    () => Date.now(),
  );
  /** The owner answers the board's agenda of that raise key, and the board applies what Asks recorded. */
  const answer = async (key: string, choice: string): Promise<void> => {
    const open = await asksDb
      .service()
      .view('board')
      .find({ state: ['open'], limit: 100 });
    for (const row of open.rows) {
      if ((await asksDb.service().show(row.id))?.raiseKey !== key) continue;
      const read = await topics.readAgenda(row.id as never, { existing: false });
      if (read === undefined) break;
      await topics.answerAgenda(
        'asks',
        row.id as never,
        { etag: read.etag, reply: { type: 'choice', choice } },
        { requestId: crypto.randomUUID(), by: 'device:phone' },
      );
      await feed.drain();
      return;
    }
    throw new Error(`no open agenda ${key}`);
  };

  const spec = [
    SPEC,
    ...requiredSections(record.kind, triageDepth(record))
      .filter(name => !SPEC.includes(`## ${name}`))
      .flatMap(name => [`## ${name}`, name === 'Decisions' ? '- as it was [rule]' : 'said', '']),
    // An earlier task of the topic stands open, so the plan says how it fits (its own reader asks for it, not the list above).
    '## Fits with the open work',
    '- nothing fits: another place, with words of its own',
    '',
  ].join('\n');
  // An earlier plan of the same topic, already approved by the owner.
  await seed(
    boardTask({
      id: 'F9' as TaskId,
      owner: LEAD,
      askedBy: 'person',
      work: {
        kind: 'make',
        stage: 'work',
        triage: record,
        topic: { ferret: 'lead', id: topic.id },
        spec: workSpecOf({
          version: 1,
          markdown: '## Goal\n\nearlier\n',
          approved: { via: 'owner', by: 'owner', at: '2026-12-01T00:00:00.000Z' },
        }),
      },
    }),
  );
  await wiring.service.write(TASK, { markdown: spec }, OWNER);
  await answer(`board.spec:${TASK}:v1`, 'approve');
  // How the topic runs is no question of the Board's any more; one an older build asked stands open still, and the owner's answer to it counts.
  await raiseOld(boardAsks, `autonomy:${topic.id}`, {
    ...{ task: { id: TASK, title: 'Names', owner: LEAD }, topic: topic.id, title: 'How should this topic run?' },
    presses: [
      { id: 'ask', label: 'Ask me every time', detail: 'Every spec comes to you.' },
      { id: 'own', label: 'Keep going on its own', detail: 'Specs a ferret thought of run on.' },
    ],
  });

  // The Board's own round outcome, as the daemon wires it: the judge's pass builds the task through the stage rules.
  const rounds = new RoundOutcomeService(
    {
      store: boardDb.store,
      clock: ports.clock,
      names: ports.names,
      machineId: ports.machineId,
      serial: ports.serial,
      valid: requireValidTask,
      actorOf: (caller: never) => actorOf(caller, ports.names),
      // Loops is not under test here: the rounds' pass is judged as it was, with no mark kept.
      reviews: { standing: async () => ({ kind: 'off' }), mark: async () => undefined },
    } as never,
    service as never,
  );
  const api = {
    card: async (id: TaskId) => (await service.card(id).catch(() => undefined))?.card,
    mergeGate: async (url: string) => await service.mergeGate(url),
    work: roundWork({ rounds }),
  } as unknown as BoardApi;

  const folder = state.createStatePort({
    home,
    pluginId: 'git-accounts',
    files: [MergeClaimsState, MergeGrantsState, MergeRequestsState],
    fs: state.createNodeHostFs(),
  });
  return {
    topic,
    wiring,
    answer,
    seed,
    api,
    folder,
    asksView,
    /** Turns the Topics plugin on or off for the gate, with every row left where it is. */
    topicsLive: (on: boolean): void => {
      live = on;
    },
  };
}

describe('a ferret’s merge, decided over the real Board, Asks, Loops and state stores', () => {
  test('the topic’s word or the owner’s yes, with or without the judge’s pass; a helper and an old grant never', async () => {
    const made = await stack();
    const loops = await roundsRig(CONFIG, fakes => {
      fakes.board = boardAdapter(() => made.api);
      fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] };
    });
    const asks = made.asksView('git-accounts');
    const clock = systemClock();
    const { consent } = mergeWiring({
      devices: async () => [],
      rules: () => START_RULES,
      rulesMoved: () => undefined,
      audit: async () => undefined,
      state: made.folder,
      // Real time; only the wait between two looks at an unanswered question is skipped.
      clock: {
        now: clock.now,
        nowMs: clock.nowMs,
        after: ((ms: number, fn: () => void) => {
          if (ms <= 2_000) queueMicrotask(fn);
          return () => {};
        }) as never,
      },
      stopping: () => false,
      ferrets: () =>
        ({
          get: async (id: string) =>
            id === LEAD ? { name: 'jonas' } : id === HELPER ? { name: 'kit', parent: LEAD } : undefined,
          resolve: async () => ({ kind: 'unknown' }),
        }) as never,
      projects: () => undefined,
      asks: () => asks,
      passes: new AskPasses(),
      board: () => made.api,
      loops: () => ({
        judgePassed: judgePassedOn({
          runs: loops.runs,
          rounds: loops.rounds,
          board: boardAdapter(() => made.api),
          ledger: loops.ledger,
        }),
      }),
      api: async () => ({ status: 404, body: {}, headers: {} }),
    });
    const mergeQuestions = async () =>
      (
        await asksDb
          .service()
          .view('git-accounts')
          .find({ state: ['open'], limit: 100, search: 'wants to merge' })
      ).rows;

    // Before any round ran nothing refuses for lack of a judge: a topic with no word sends the lead to the owner's question.
    expect(await consent.decide(target())).toMatchObject({
      allowed: false,
      sentence: expect.stringContaining('Still waiting'),
    });
    expect(await mergeQuestions()).toHaveLength(1);

    const reviewer = await toReviewing(loops, HEAD_A);
    await review(loops, reviewer, 1, HEAD_A, 'ready');
    await loops.ticks(3);
    expect((await loops.run())?.state).toBe('passed');

    // A record the old per-session grant left on disk, and a topic with no word: the owner is asked.
    const written = await made.folder.update(
      MergeGrantsState,
      () => ({ format: 1 as const, grant: { ferret: LEAD, project: PROJECT, by: 'host', at: clock.now() } }),
      LEAD,
    );
    expect(written.ok).toBe(true);
    const ungranted = await consent.decide(target());
    expect(ungranted).toMatchObject({
      allowed: false,
      sentence: expect.stringContaining('has not let F12’s topic run on its own'),
    });
    expect(await mergeQuestions()).toHaveLength(1);

    // The owner lets the topic run on its own: the lead holding the task merges, through the last look too.
    await made.answer(`board.autonomy:${made.topic.id}`, 'own');
    const granted = await consent.decide(target());
    expect(granted).toEqual({
      allowed: true,
      source: { kind: 'topic-grant', tasks: [TASK], topics: [made.topic.id] },
    });
    if (!granted.allowed) throw new Error('expected the grant');
    expect((await consent.dispatch(target(), granted.source)).allowed).toBe(true);
    expect((await consent.verify(target(), granted.source)).allowed).toBe(true);

    // Topics off: the stored word `own` counts as `ask` (never as own, never an error that lets it through): the lead is refused and the
    // owner is asked again; topics on again, nothing was lost, and the word holds.
    made.topicsLive(false);
    expect(await consent.decide(target())).toMatchObject({
      allowed: false,
      sentence: expect.stringContaining('has not let F12’s topic run on its own'),
    });
    // A grant taken BEFORE the switch does not carry through it: the dispatch and the last look both refuse while topics are off.
    expect((await consent.dispatch(target(), granted.source)).allowed).toBe(false);
    expect((await consent.verify(target(), granted.source)).allowed).toBe(false);
    made.topicsLive(true);
    expect((await consent.dispatch(target(), granted.source)).allowed).toBe(true);
    expect((await consent.verify(target(), granted.source)).allowed).toBe(true);
    expect(await consent.decide(target())).toMatchObject({ allowed: true, source: { kind: 'topic-grant' } });

    // A helper never merges, grant or not.
    expect(await consent.decide(target({ ferret: HELPER }))).toMatchObject({ allowed: false, reason: 'helper' });

    // A head the judge has not passed is merged all the same: the pass is no condition.
    expect(await consent.decide(target({ headSha: HEAD_B }))).toMatchObject({
      allowed: true,
      source: { kind: 'topic-grant' },
    });

    // A task riding this one that only links the pull request under a replaced spec is history, not a second gate.
    await made.seed(
      boardTask({
        id: 'F13' as TaskId,
        owner: 'fy-other',
        parent: { id: TASK },
        links: { prs: [pr(1)], branch: null, commits: [], docs: [] },
        work: { kind: 'make', stage: 'work', spec: workSpecOf({ version: 2, markdown: '## Goal\n\nrevised\n' }) },
      }),
    );
    expect((await made.api.mergeGate?.(URL_12))?.unit.map(ref => ref.id)).toContain('F13');
    expect(await consent.decide(target())).toMatchObject({ allowed: true, source: { kind: 'topic-grant' } });

    // What a merge card says of the review: the judge's pass is of one head only.
    const pull = { repo: 'o/r', number: 12 };
    expect(await consent.reviewed({ ...pull, headSha: HEAD_A })).toBe(true);
    expect(await consent.reviewed({ ...pull, headSha: HEAD_B })).toBe(false);
    // One that no task holds was never to be reviewed here, so nothing is said of it.
    expect(await consent.reviewed({ repo: 'o/r', number: 99, headSha: HEAD_A })).toBeUndefined();

    // The person merges on the card: the question that stands open closes, and the ferret that asked and the one of the card hear it, once each.
    expect(await mergeQuestions()).toHaveLength(1);
    for (let press = 0; press < 2; press += 1)
      await consent.mergedByPerson({ ...pull, headSha: HEAD_A, ferret: 'fy-card' });
    expect(await mergeQuestions()).toEqual([]);
    const leased = await asksDb.db().claim(100, 60_000);
    if (!leased.ok) throw new Error('the outbox could not be read');
    const said = leased.value.effects.filter(row => row.effectId.startsWith('tell:git-accounts:merged:'));
    expect(said.map(row => (JSON.parse(row.payload) as { ferret: string }).ferret).toSorted()).toEqual([
      'fy-card',
      LEAD,
    ]);
    expect(said[0]?.payload).toContain('The person merged o/r#12 themselves.');
    expect(await consent.decide(target())).toMatchObject({ allowed: true });
  });
});

describe('a task made from an item on the topic of another ferret', () => {
  test('the word of that topic lets its lead merge, and not the ferret whose item stands there', async () => {
    const deps = {
      store: asksDb.store(),
      asks: asksDb.service(),
      clock: { now: () => new Date().toISOString() },
      publish: { changed: () => {} },
    };
    const topics = new TopicsService({
      ...deps,
      activity: () => 'unavailable',
      // The two leads work in one project, so an item of one may stand on the topic of the other.
      ferretFacts: async () => ({ ended: false, project: 'garden' }),
    });
    const fields = new TopicFieldsService({ ...deps, topics });
    const by = (ferret: string) => ({ requestId: crypto.randomUUID(), by: ferret });
    const shed = await topics.createTopic(
      'asks',
      { topic: { title: 'Shed of zeus', premise: 'Where the shed stands.', context: '', tabs: [] } } as never,
      by('zeus'),
    );
    // The owner lets that topic run on its own.
    const owns = await asksDb.store().commit({
      request: { caller: 'test', requestId: crypto.randomUUID(), digest: 'd', result: '{}' },
      statements: [
        {
          sql: "UPDATE ask_objects SET body_json = json_set(body_json, '$.autonomy', 'own') WHERE ask_id = ?",
          params: [Number(shed.id.slice(1))],
        },
      ],
      changes: [],
    });
    expect(owns.ok).toBe(true);
    expect((await fields.topicFields(shed.id as never))?.autonomy).toBe('own');

    const board = new BoardService(boardWorld({ store: boardDb.store as never, serial: new KeyedSerial() }));
    const view = asksDb.service().view('board');
    const threads = new AsksThreads({
      show: async id => await view.show(id),
      readAgenda: async id => await topics.readAgenda(id, { existing: false }),
    });
    const facts = mergeGrantFacts({
      board: () =>
        ({
          card: async (id: TaskId) => (await board.card(id)).card,
          mergeGate: async (url: string) => await board.mergeGate(url),
        }) as never,
      asks: () => ({ topicFields: async (id: never) => await fields.topicFields(id) }) as never,
      loops: () => undefined,
    });
    /** The ferret puts an item on the topic and makes a task from it, which holds a pull request; then it wants to merge that. */
    const merges = async (ferret: string, number: number, title: string) => {
      const item = itemFile({
        topic: shed.id,
        title,
        type: 'got-it',
        about: 'You asked for a small thing.',
        now: 'It is measured. Nothing is built yet.',
        tabs: 'not-needed',
        after: 'Nothing more.',
      });
      const made = await topics.createItem('asks', { item } as never, by(ferret), { near: false });
      const topic = (await threads.open(ferret, made.id))?.topicId;
      const id = `F${String(number)}` as TaskId;
      const url = `https://github.com/o/r/pull/${String(number)}`;
      const task = boardTask({
        id,
        owner: ferret,
        links: { prs: [{ ...pr(), url, number }], branch: null, commits: [], docs: [] },
        work: { kind: 'make', stage: 'work', ...(topic === undefined ? {} : { topic: { ferret, id: topic } }) },
      });
      await boardDb.store.write(id, async () => ({ task, result: null }));
      return await topicGrant(facts, { ferret, repo: 'o/r', number, headSha: HEAD_A });
    };
    expect(await merges('zeus', 71, 'Roof of the shed')).toEqual({ granted: true, tasks: ['F71'], topics: [shed.id] });
    expect(await merges('hera', 72, 'Bench beside the shed')).toEqual({
      granted: false,
      why: 'F72 is on no topic',
    });
  });
});
