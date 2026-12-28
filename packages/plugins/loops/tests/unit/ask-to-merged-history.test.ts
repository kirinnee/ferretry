/**
 * THE LANE REPLAY AGAINST THE BOARD'S OWN WRITERS. Sequences of real writes through EVERY writer that can touch a task: a ferret's
 * quick start, assign and unassign, every stage move, a drop, a refile, the scheduler's park (a note only), stall and lift, the
 * watcher's PR observations (a merge moves the task a minute later), a second PR, and a ferret's triage. It runs on both kinds of task: one
 * a ferret thought of, and one that is the owner's own ask (which a ferret's start does not move: only its triage does). After EVERY write the replayed lane is the
 * lane Board stores (or the stretch is "Not known"), every earlier stretch still says what Board stored then, no row is Done, and a
 * task whose only PR merged with nobody working after it ends at that merge, unless it stands at its spec with the plan still to write:
 * no merge moves that one, so it is open.
 */
import { describe, expect, test } from 'bun:test';
import type { Task, TaskEvent } from '@ferretry/plugin-board/contract';
import { AGENT_ASK, boardTask, OTHER_PROJECT, PROJECT } from '../../../board/tests/support/board.ts';
import { triage } from '../../../board/tests/unit/work/fixtures.ts';
import { isPlanOwed } from '../../../board/daemon/lib/work/triage-first.ts';
import { handBackWrite, resumeWrite, stallWrite } from '../../../board/daemon/lib/work/plan-writes.ts';
import { workWorld } from '../../../board/tests/support/work.ts';
import { type Facts, buildView, endOf } from '../../../rounds/app/features/ask-to-merged/model.ts';
import { assignedSpans, replayLanes } from '../../../rounds/app/features/ask-to-merged/lanes.ts';

const T0 = Date.parse('2026-12-20T09:00:00Z');
const ID = 'F1' as never;
const H = 3_600_000;
const owner = { kind: 'owner' } as const;
/** The owner's own ask: a ferret that starts on it moves nothing until it is triaged. */
const OWNER_ASK = { text: 'fix the footer link', source: 'owner' } as const;

const seeded = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const MOVES: ReadonlySet<string> = new Set(['created', 'triaged', 'superseded', 'staged', 'dropped']);
const URLS = ['https://github.com/acme/app/pull/1', 'https://github.com/acme/app/pull/2'] as const;
const STAGES = ['parked', 'work', 'work', 'stalled', 'discovery', 'spec', 'built', 'done'] as const;

/** One world, one task, a clock the test moves (a step may leave it where it is: equal instants). */
const boardRun = (ask: { readonly text: string; readonly source: string } = AGENT_ASK) => {
  // A task a ferret asked for is a part of a triaged one, so it begins when a ferret starts on it.
  const world = workWorld([boardTask({ id: 'F1', owner: 'lead', ask })], { parts: true });
  let now = T0;
  (world.ports.clock as { now: () => string }).now = () => new Date(now).toISOString();
  const stored = (): Task => world.store.cards.get(ID) as Task;
  return { world, tick: (ms: number) => (now += ms), now: () => now, stored };
};

describe('the replay against what the Board stores', () => {
  /** The event types the writers really made, over every slice (the last case of the replay below says the property is not vacuous). */
  const written = new Set<string>();
  /** How often a merge met a task whose plan was still owed (the same last case asks for one at least). */
  let planOwed = 0;
  /**
   * Seeds `from` to `to` of one kind of task. All 90 seeds were ONE case, which takes 1.7 s on a quiet server and timed out at
   * Bun's 5000 ms beside other work (red twice at load 138 and 238, green alone), so the seeds are dealt over several cases
   * of ten: none gets near the limit on a loaded box, and a red names the slice.
   */
  const replaySeeds = async (
    asked: { readonly text: string; readonly source: string },
    from: number,
    to: number,
  ): Promise<void> => {
    for (let seed = from; seed <= to; seed++) {
      const next = seeded(seed);
      const pick = <T>(of: readonly T[]): T => of[Math.floor(next() * of.length)] as T;
      const run = boardRun(asked);
      const after: { readonly at: number; readonly lane: string; readonly noted: boolean }[] = [];
      const linked: string[] = [];
      const observe = (url: string, state: 'open' | 'merged') =>
        run.world.board.recordPullRequests(ID, {
          link: [],
          observed: [
            {
              url,
              state,
              draft: false,
              checks: 'passing',
              checksSha: 'a'.repeat(40),
              createdAt: new Date(run.now()).toISOString(),
              // GitHub merged it a minute before the watcher saw it, as it does: the watcher's own move comes AFTER the merge.
              mergedAt: state === 'merged' ? new Date(Math.max(T0, run.now() - 60_000)).toISOString() : null,
              mergeSha: state === 'merged' ? 'c'.repeat(40) : null,
            },
          ],
          releases: [],
        } as never);
      const scheduler = (write: ReturnType<typeof handBackWrite>) => {
        if (write.kind === 'write') run.world.store.cards.set(ID, write.task);
      };
      for (let step = 0; step < 28; step++) {
        run.tick(next() < 0.3 ? 0 : Math.floor(next() * 4 * H));
        const before = run.stored().history.length;
        const kind = Math.floor(next() * 15);
        const iso = new Date(run.now()).toISOString();
        try {
          if (kind < 2) await run.world.work.quickStart(ID, { kind: 'ferret', ferret: pick(['mara', 'kit']) });
          else if (kind < 4)
            await run.world.board.act(ID, { action: 'assign', assignee: pick(['mara', 'kit', null]) } as never, owner);
          else if (kind < 7) await run.world.work.move(ID, { stage: pick(STAGES), reason: 'seeded' } as never, owner);
          else if (kind === 7 && next() < 0.3)
            await run.world.board.act(ID, { action: 'drop', reason: 'seeded' } as never, owner);
          else if (kind === 8)
            await run.world.board.act(
              ID,
              { action: 'refile', projectId: pick([PROJECT, OTHER_PROJECT]) } as never,
              owner,
            );
          else if (kind === 9) scheduler(handBackWrite(run.stored() as never, 'handed back', iso));
          else if (kind === 10)
            scheduler(
              pick([stallWrite(run.stored() as never, 'no slot', iso), resumeWrite(run.stored() as never, iso)]),
            );
          else if (kind === 11 && linked.length < URLS.length) {
            const url = URLS[linked.length] as string;
            await run.world.board.act(ID, { action: 'link', pr: url } as never, owner);
            linked.push(url);
          } else if (kind === 12)
            await run.world.work.triage(
              ID,
              { triage: triage({ size: pick(['tiny', 'small', 'tiny']) }) },
              pick([owner, { kind: 'ferret', ferret: 'lead' } as const]),
            );
          else if (kind >= 13 && linked.length > 0) await observe(pick(linked), pick(['open', 'merged', 'merged']));
        } catch {
          // A refusal writes nothing: the Board's own rules decided it.
        }
        const task = run.stored();
        for (const event of task.history.slice(before)) written.add(event.type);
        const events: readonly TaskEvent[] = task.history;
        const end = run.now() + 1;
        const lane = (await run.world.board.card(ID)).card.lane;
        const here = `${asked.source} seed ${String(seed)} step ${String(step)}`;
        // The scheduler parks, stalls and lifts with only a daemon note and no lane: after one the replay cannot know until the next recorded move.
        const sinceMove = [...events].reverse().findIndex(event => MOVES.has(event.type));
        const noted = events
          .slice(sinceMove === -1 ? 0 : events.length - sinceMove)
          .some(event => event.type === 'note' && event.actor.kind === 'daemon');
        after.push({ at: run.now(), lane, noted });
        const replay = replayLanes(events, { start: T0, end, current: lane });
        const last = replay.at(-1)?.lane;
        expect(last === lane || last === null, here).toBe(true);
        expect(replay.reduce((sum, part) => sum + (part.to - part.from), 0)).toBe(end - T0);
        // Every earlier stretch still says what the Board stored then, or that it is not known.
        for (const [index, mark] of after.entries()) {
          const upTo = after[index + 1]?.at ?? end;
          if (upTo <= mark.at) continue;
          const sample = mark.at + (upTo - mark.at) / 2;
          const part = replay.find(each => each.from <= sample && sample < each.to);
          expect(
            mark.noted || part?.lane === mark.lane || part?.lane === null,
            `${here} at write ${String(index)}`,
          ).toBe(true);
        }
        const open = assignedSpans(events, task.assignee).find(span => span.to === null && span.endUnknown !== true);
        expect(open?.ferret ?? null, here).toBe(task.assignee);
        const prs = task.links.prs.map(pr => ({
          number: pr.number,
          openedAt: pr.createdAt === null || pr.createdAt === undefined ? null : Date.parse(pr.createdAt),
          mergedAt: pr.mergedAt === null ? null : Date.parse(pr.mergedAt),
          state: pr.state,
        }));
        const facts: Facts = {
          now: end,
          createdAt: T0,
          laneId: lane,
          assignee: task.assignee,
          history: { state: 'ok', value: { events, complete: true } },
          ferrets: { state: 'ok', value: [] },
          prs,
          ci: { state: 'ok', value: [] },
          rounds: { state: 'ok', value: [] },
          asks: { state: 'ok', value: [] },
          older: [],
        };
        const view = buildView(facts);
        const ended = endOf(facts);
        expect(
          view.rows.map(row => row.key),
          here,
        ).not.toContain('done');
        expect(
          view.rows.reduce((sum, row) => sum + row.ms, 0),
          here,
        ).toBe(ended.end - T0);
        expect(view.rows.reduce((sum, row) => sum + row.share, 0)).toBe(view.rows.length === 0 ? 0 : 100);
        // A task whose only PR merged, and that nobody but the daemon touched after, ended at that merge. One whose plan is still owed
        // stands at its spec from its triage on, and a merge does not write the plan: it is open until now.
        const only = prs.length === 1 ? prs[0] : undefined;
        if (only?.mergedAt != null) {
          const merged = only.mergedAt;
          const quiet = events.every(event => Date.parse(event.at) <= merged || event.actor.kind === 'daemon');
          if (quiet && isPlanOwed(task)) {
            planOwed += 1;
            expect(ended, here).toEqual({ end, kind: 'open' });
          } else if (quiet) expect(ended, here).toEqual({ end: merged, kind: 'merged' });
        }
      }
    }
  };

  const SLICE = 10;
  for (const [asked, seeds] of [
    [AGENT_ASK, 60],
    [OWNER_ASK, 30],
  ] as const)
    for (let from = 1; from <= seeds; from += SLICE)
      test(`after every write of every writer the replay says what the Board stores, the parts add up, and a plain merge ends at the merge (${asked.source} seeds ${String(from)} to ${String(Math.min(seeds, from + SLICE - 1))})`, async () => {
        await replaySeeds(asked, from, Math.min(seeds, from + SLICE - 1));
      });

  test('the property is not vacuous: the writers really made each of these', () => {
    for (const type of ['staged', 'assigned', 'dropped', 'refiled', 'linked', 'note', 'triaged'])
      expect([...written]).toContain(type);
    expect(planOwed).toBeGreaterThan(0);
  });

  test('a ferret that started on the task holds it with no assigned event; a drop ends the task in Done', async () => {
    const run = boardRun();
    run.tick(3_600_000);
    await run.world.work.quickStart(ID, { kind: 'ferret', ferret: 'mara' });
    run.tick(3_600_000);
    await run.world.board.act(ID, { action: 'drop', reason: 'no' } as never, owner);
    run.tick(3_600_000);
    const events = run.stored().history;
    expect(events.map(event => event.type)).toEqual(['created', 'staged', 'dropped']);
    expect(assignedSpans(events, 'mara')).toEqual([{ ferret: 'mara', from: T0 + 3_600_000, to: null }]);
    const end = run.now();
    expect(replayLanes(events, { start: T0, end }).map(part => [part.lane, part.to - part.from])).toEqual([
      ['new', 3_600_000],
      ['doing', 3_600_000],
      ['done', 3_600_000],
    ]);
    const facts = {
      now: end,
      createdAt: T0,
      laneId: 'done',
      history: { state: 'ok', value: { events, complete: true } },
      prs: [],
    } as const;
    expect(endOf(facts)).toEqual({ end: T0 + 7_200_000, kind: 'dropped' });
  });
  test('the owner’s own ask: a ferret that starts on it changes nothing; its triage (tiny, low risk) takes it to work in one write', async () => {
    const run = boardRun(OWNER_ASK);
    run.tick(H);
    await run.world.work.quickStart(ID, { kind: 'ferret', ferret: 'mara' });
    // Nothing moved: no event, still in Triage, and nobody holds it.
    expect(run.stored().history.map(event => event.type)).toEqual(['created']);
    expect((await run.world.board.card(ID)).card.lane).toBe('new');
    expect(run.stored().assignee).toBeNull();
    // The replay says New, as the Board does.
    expect(
      replayLanes(run.stored().history, { start: T0, end: run.now(), current: 'new' }).map(part => [
        part.lane,
        part.to - part.from,
      ]),
    ).toEqual([['new', H]]);
    run.tick(H);
    // Its lead (the task's owner ferret) triages it: a ferret that only started on it may not.
    await run.world.work.triage(ID, { triage: triage({ size: 'tiny' }) }, { kind: 'ferret', ferret: 'lead' });
    run.tick(H);
    const events = run.stored().history;
    expect(events.map(event => event.type)).toEqual(['created', 'triaged', 'staged']);
    const lane = (await run.world.board.card(ID)).card.lane;
    expect(lane).toBe('doing');
    // New until the triage, then Doing; the ferret that triaged it holds it from then on.
    expect(
      replayLanes(events, { start: T0, end: run.now(), current: lane }).map(part => [part.lane, part.to - part.from]),
    ).toEqual([
      ['new', 2 * H],
      ['doing', H],
    ]);
    expect(assignedSpans(events, run.stored().assignee)).toEqual([{ ferret: 'lead', from: T0 + 2 * H, to: null }]);
  });

  test('a task the scheduler parked with only a note and a person moved back is Not known for the time between', async () => {
    const run = boardRun();
    run.tick(H);
    await run.world.work.quickStart(ID, { kind: 'ferret', ferret: 'mara' });
    run.tick(2 * H);
    const write = handBackWrite(run.stored() as never, 'handed back', new Date(run.now()).toISOString());
    if (write.kind !== 'write') throw new Error('the scheduler refused the hand back');
    run.world.store.cards.set(ID, write.task);
    run.tick(47 * H);
    await run.world.work.move(ID, { stage: 'work', reason: 'back' } as never, owner);
    run.tick(H);
    const events = run.stored().history;
    const lane = (await run.world.board.card(ID)).card.lane;
    const parts = replayLanes(events, { start: T0, end: run.now(), current: lane });
    // Before the park the stretch is whatever was recorded; from the last recorded move to the lift it is not known, not Doing.
    expect(parts.map(part => [part.lane, part.to - part.from])).toEqual([
      ['new', H],
      [null, 49 * H],
      [lane, H],
    ]);
  });

  test('the events that carry no lane leave the lane where it was (the rest of the kinds are listed in lanes.ts)', async () => {
    const run = boardRun();
    run.tick(H);
    await run.world.work.quickStart(ID, { kind: 'ferret', ferret: 'mara' });
    for (const action of [
      { action: 'note', text: 'hello' },
      { action: 'clarify', text: 'more', source: 'owner' },
      { action: 'link', branch: 'feat/x' },
    ]) {
      run.tick(H);
      const before = run.stored().history.length;
      await run.world.board.act(ID, action as never, owner);
      const events = run.stored().history;
      expect(events.length).toBe(before + 1);
      const replay = replayLanes(events, { start: T0, end: run.now() });
      expect(replay.map(part => part.lane)).toEqual(['new', 'doing']);
    }
  });
});
