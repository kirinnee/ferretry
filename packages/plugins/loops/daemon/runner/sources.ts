/**
 * THE EVENT SOURCES' JOB (PLAN §5 step 1, 2). An `event` loop is triggered by what a source reports: read from the source's own
 * `since=` page with a CURSOR the runner keeps, never from the lossy bus and never in `build()`. One page of each source per
 * poll; the runs it produced and the cursor are committed in ONE transaction (`RunnerRepo.ingest`), so a crash neither loses an
 * event nor runs it twice, and a repeated event is one run (`(loop, source_event)` is unique).
 *
 * A source answering `reset: true` (the cursor is older than it keeps) is not trusted to have shown everything: every entity that
 * is open for each event a loop names is listed again and keyed, so no per-PR event is silently dropped.
 */
import type { LoopFile, LoopId } from '../../contract/index.ts';
import type { Definitions } from './definitions.ts';
import { eventMatches, type LoopEvent, sourceEventOf } from './keys.ts';
import type { LoopEventSource, RunnerPorts } from './ports.ts';
import type { EnqueueSpec, RunnerRepo } from './repo.ts';

/** How many events one page asks for, and how many pages one poll reads before it hands the thread back. */
export const PAGE_EVENTS = 200;
export const MAX_PAGES_PER_POLL = 5;

export interface EventLoop {
  readonly id: LoopId;
  readonly project: string;
  readonly file: LoopFile;
  readonly queueMax: number;
}

/** The loops that are ON and name an event, with the file in effect and the queue room each has: read fresh at every poll. */
export const eventLoopsOf =
  (repo: Pick<RunnerRepo, 'loops'>, definitions: Pick<Definitions, 'files' | 'limitsOf'>) =>
  async (): Promise<readonly EventLoop[]> =>
    (await repo.loops()).flatMap(record => {
      const file = definitions.files().get(record.slug);
      return record.state === 'on' && file !== undefined && 'event' in file.on
        ? [{ id: record.id, project: file.project, file, queueMax: definitions.limitsOf(file).queueMax.value }]
        : [];
    });

export class SourcePoller {
  constructor(
    private readonly repo: RunnerRepo,
    private readonly ports: Pick<RunnerPorts, 'sources' | 'log'>,
    /** The loops that are ON and name an event, read fresh each poll. */
    private readonly loops: () => Promise<readonly EventLoop[]>,
  ) {}

  /** Reads every source once (a few pages when they are full). Answers how many runs it wrote. */
  async poll(): Promise<number> {
    const loops = await this.loops();
    let written = 0;
    for (const source of this.ports.sources) {
      try {
        written += await this.pollSource(source, loops);
      } catch (error) {
        // One source failing never stops the others, and its cursor stays where it was: it is read again next poll.
        this.ports.log.warn('loops: an event source failed', { source: source.id, error: String(error) });
      }
    }
    return written;
  }

  private async pollSource(source: LoopEventSource, loops: readonly EventLoop[]): Promise<number> {
    let written = 0;
    for (let pages = 0; pages < MAX_PAGES_PER_POLL; pages += 1) {
      const since = await this.repo.cursor(source.id);
      const page = await source.read(since, PAGE_EVENTS);
      const events = page.reset ? await this.relist(source, loops) : page.events;
      written += await this.take(source, page.version, events, loops);
      if (page.reset || page.events.length < PAGE_EVENTS) break;
    }
    return written;
  }

  /** The open entities for every event name some loop waits on. */
  private async relist(source: LoopEventSource, loops: readonly EventLoop[]): Promise<readonly LoopEvent[]> {
    const names = new Set<string>();
    for (const loop of loops) if ('event' in loop.file.on) names.add(loop.file.on.event);
    const listed: LoopEvent[] = [];
    for (const name of names) listed.push(...(await source.listOpen(name)));
    return listed;
  }

  private async take(
    source: LoopEventSource,
    version: number,
    events: readonly LoopEvent[],
    loops: readonly EventLoop[],
  ): Promise<number> {
    const specs: EnqueueSpec[] = [];
    const overflowed: { loop: EventLoop; key: string }[] = [];
    const queued = new Map<LoopId, number>();
    for (const event of events) {
      for (const loop of loops) {
        if (!eventMatches(loop.file.on, event)) continue;
        const waiting = queued.get(loop.id) ?? (await this.repo.queuedCount(loop.id));
        const full = waiting >= loop.queueMax;
        queued.set(loop.id, waiting + 1);
        const text = `${loop.id} has ${String(loop.queueMax)} runs queued: ${event.entity} was skipped`;
        specs.push({
          loopId: loop.id,
          project: loop.project,
          triggerKey: event.entity,
          round: 1,
          sourceEvent: sourceEventOf(event),
          ...(full ? { skip: { reasonClass: 'queue-overflow' as const, text } } : {}),
        });
        if (full) overflowed.push({ loop, key: event.entity });
      }
    }
    const written = await this.repo.ingest(source.id, version, specs);
    for (const { loop, key } of overflowed)
      await this.repo.raise(
        `${loop.id}:queue-overflow:${key}`,
        loop.id,
        `${loop.id} has ${String(loop.queueMax)} runs queued: ${key} was skipped`,
      );
    return written;
  }
}
