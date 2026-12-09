import { describe, test } from 'bun:test';
import should from 'should';
import type { LoopEvent } from '../../../daemon/runner/keys.ts';
import type { LoopEventSource, SourcePage } from '../../../daemon/runner/ports.ts';
import { MAX_PAGES_PER_POLL, PAGE_EVENTS } from '../../../daemon/runner/sources.ts';
import { runnerWorld } from '../../support/runner-world.ts';

class FakeSource implements LoopEventSource {
  readonly reads: number[] = [];
  readonly listed: string[] = [];
  pages: SourcePage[] = [];
  open: Record<string, LoopEvent[]> = {};
  failing = false;
  constructor(readonly id = 'pulls') {}
  async read(since: number): Promise<SourcePage> {
    this.reads.push(since);
    if (this.failing) throw new Error('the feed is down');
    return this.pages.shift() ?? { events: [], version: since, reset: false };
  }
  async listOpen(event: string): Promise<readonly LoopEvent[]> {
    this.listed.push(event);
    return this.open[event] ?? [];
  }
}

const event = (entity: string, eventId = entity, extra: Partial<LoopEvent> = {}): LoopEvent => ({
  source: 'pulls',
  eventId,
  name: 'pr.opened',
  entity,
  facts: {},
  ...extra,
});

const cursor = (world: Awaited<ReturnType<typeof runnerWorld>>) =>
  world.rows<{ version: number }>("SELECT version FROM cursors WHERE source = 'pulls'")[0]?.version;

describe('event sources', () => {
  test('a page makes one queued run per matching loop and entity, and moves the cursor in the same step', async () => {
    const source = new FakeSource();
    const world = await runnerWorld({ sources: [source] });
    world.addLoop();
    world.addLoop({ on: { event: 'pr.opened', filter: { repo: 'ferretry' } } });
    source.pages.push({
      events: [
        event('pr:1', 'e1', { facts: { repo: 'ferretry' } }),
        event('pr:2', 'e2'),
        event('rel:1', 'e3', { name: 'release.published' }),
      ],
      version: 7,
      reset: false,
    });
    should(await world.poller().poll()).equal(3);
    should(world.runs().map(run => [run.run_id, run.trigger_key])).eql([
      ['L1:r1', 'pr:1'],
      ['L2:r1', 'pr:1'],
      ['L1:r2', 'pr:2'],
    ]);
    should(cursor(world)).equal(7);
    should(source.reads).eql([0]);
  });

  test('the same event twice is one run, and an event for a loop that is off is not queued', async () => {
    const source = new FakeSource();
    const world = await runnerWorld({ sources: [source] });
    world.addLoop();
    world.addLoop({}, 'paused');
    source.pages.push({ events: [event('pr:1', 'e1'), event('pr:1', 'e1')], version: 1, reset: false });
    source.pages.push({ events: [event('pr:1', 'e1')], version: 2, reset: false });
    await world.poller().poll();
    await world.poller().poll();
    should(world.runs()).have.length(1);
    should(cursor(world)).equal(2);
  });

  test('reset: true lists the open entities again and keys each, so nothing a stale cursor skipped is lost', async () => {
    const source = new FakeSource();
    const world = await runnerWorld({ sources: [source] });
    world.addLoop();
    world.addLoop({ on: { every: '0 9 * * *' } });
    await world.repo.ingest('pulls', 3, [
      { loopId: 'L1', project: 'unfiled', triggerKey: 'pr:1', round: 1, sourceEvent: 'pulls:e1' },
    ]);
    source.open['pr.opened'] = [event('pr:1', 'x1'), event('pr:2', 'x2'), event('pr:3', 'x3')];
    source.pages.push({ events: [], version: 99, reset: true });
    should(await world.poller().poll()).equal(2);
    should(source.listed).eql(['pr.opened']);
    should(world.runs().map(run => run.trigger_key)).eql(['pr:1', 'pr:2', 'pr:3']);
    should(cursor(world)).equal(99);
  });

  test('a full page is followed by the next, up to a bounded number of pages', async () => {
    const source = new FakeSource();
    const world = await runnerWorld({ sources: [source] });
    world.addLoop({ budget: { concurrent: 1 } }, 'on');
    world.db.exec("UPDATE loops SET state = 'on'");
    const full = (from: number) =>
      Array.from({ length: PAGE_EVENTS }, (_, index) => event(`pr:${String(from + index)}`));
    for (let page = 0; page < MAX_PAGES_PER_POLL + 2; page += 1)
      source.pages.push({ events: full(1 + page * PAGE_EVENTS), version: page + 1, reset: false });
    await world.poller().poll();
    should(source.reads).have.length(MAX_PAGES_PER_POLL);
    should(cursor(world)).equal(MAX_PAGES_PER_POLL);
  });

  test('past queueMax a trigger is skipped (queue-overflow) and ONE ask is owed, however often it repeats', async () => {
    const source = new FakeSource();
    const world = await runnerWorld({ sources: [source], machine: { queueMax: 2 } });
    world.addLoop();
    source.pages.push({ events: [event('pr:1'), event('pr:2'), event('pr:3')], version: 1, reset: false });
    await world.poller().poll();
    should(world.runs().map(run => [run.trigger_key, run.state, run.reason_class])).eql([
      ['pr:1', 'queued', null],
      ['pr:2', 'queued', null],
      ['pr:3', 'skipped', 'queue-overflow'],
    ]);
    source.pages.push({ events: [event('pr:3', 'again')], version: 2, reset: false });
    await world.poller().poll();
    should(world.rows<{ raise_key: string }>('SELECT raise_key FROM raises').map(row => row.raise_key)).eql([
      'L1:queue-overflow:pr:3',
    ]);
    should(world.rows<{ text: string }>("SELECT text FROM run_notes WHERE run_id = 'L1:r3'")[0]?.text).containEql(
      '2 runs queued',
    );
  });

  test('one source failing is told and never stops the others; its cursor stays', async () => {
    const broken = new FakeSource('boards');
    broken.failing = true;
    const good = new FakeSource('pulls');
    const world = await runnerWorld({ sources: [broken, good] });
    world.addLoop();
    good.pages.push({ events: [event('pr:1')], version: 4, reset: false });
    should(await world.poller().poll()).equal(1);
    should(world.warnings.some(warning => warning.includes('an event source failed'))).equal(true);
    should(world.rows('SELECT * FROM cursors WHERE source = ?', ['boards'])).have.length(0);
  });

  test('no loop names an event: nothing is listed on a reset and nothing is written', async () => {
    const source = new FakeSource();
    const world = await runnerWorld({ sources: [source] });
    world.addLoop({ on: { every: '0 9 * * *' } });
    source.pages.push({ events: [], version: 5, reset: true });
    should(await world.poller().poll()).equal(0);
    should(source.listed).eql([]);
    should(cursor(world)).equal(5);
  });
});
