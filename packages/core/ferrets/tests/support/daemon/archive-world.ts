/**
 * A Ferrets host with the archive switched on and Board and Agenda stood in by fakes with their real ids, each
 * contributing its half of `session.archive-keeps` (U6). A test starts ferrets, finishes them, moves the clock past the
 * archive's age and runs the job, then reads `GET /v1/archived-sessions` and the archive document.
 */
import { randomUUID } from 'node:crypto';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import {
  type ArchiveTaskStanding,
  ArchiveKeeps,
  type ArchiveKeepSource,
  FerretChanged,
  type FerretChangedPayload,
  type FerretId,
  Harnesses,
  Runners,
  RUNTIME_START_KEY,
  RuntimeStart,
  type RuntimeStartSource,
} from '../../../contract/index.ts';
import { FakeHarness, FakeRunner } from '../../../contract/testing/index.ts';
import { fakePacks } from '../../unit/daemon/ferrets/route-fixture.ts';
import ferrets from '../../../daemon/index.ts';
import type { ArchivedSessions } from '../../../daemon/lib/protocol/session.ts';

export const HOUR_MS = 3_600_000;

/** What Board says: the tasks it holds, and whether it can answer at all. */
class FakeBoard {
  cards: ArchiveTaskStanding[] = [];
  broken = false;
  asked = 0;
  source(): ArchiveKeepSource {
    return {
      kind: 'board',
      cards: async () => {
        this.asked += 1;
        if (this.broken) throw new Error('the board could not be read');
        return this.cards;
      },
    };
  }
}

/** What Agenda says: the ferrets whose own board holds an open item, and whether it can answer at all. */
class FakeAgenda {
  open = new Set<string>();
  broken = false;
  /** Answers instead of the set when present (a look that hangs, or one that changes with the call). */
  answer: ((ferret: string) => boolean | Promise<boolean>) | undefined;
  asked: string[] = [];
  source(): ArchiveKeepSource {
    return {
      kind: 'agenda',
      hasOpenItem: async ferret => {
        this.asked.push(ferret);
        if (this.broken) throw new Error('the agenda could not be read');
        return this.answer === undefined ? this.open.has(ferret) : await this.answer(ferret);
      },
    };
  }
}

const keeper = (id: 'board' | 'agenda', source: unknown) =>
  implementDaemon(
    definePlugin({
      id,
      title: `${id} (fake)`,
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: ArchiveKeeps }] },
    }),
    { build: () => ({ hooks: { 'session.archive-keeps': () => [{ id, item: source as ArchiveKeepSource }] } }) },
  );

/** Hears `ferret.changed` the way Updates, Warden and Board do. */
const listener = (heard: FerretChangedPayload[]) =>
  implementDaemon(
    definePlugin({
      id: 'updates',
      title: 'Updates (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: FerretChanged }] },
    }),
    { build: () => ({ hooks: { 'ferret.changed': (payload: FerretChangedPayload) => void heard.push(payload) } }) },
  );

const harnessPlugin = (harness: FakeHarness) =>
  implementDaemon(
    definePlugin({
      id: 'claude-code',
      title: 'Claude Code (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: Harnesses, key: 'claude-code' }] },
    }),
    { build: () => ({ hooks: { 'harnesses:claude-code': harness } }) },
  );
const runnerPlugin = (runner: FakeRunner) =>
  implementDaemon(
    definePlugin({
      id: 'terminals',
      title: 'Terminals (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: Runners, key: 'tmux' }] },
    }),
    { build: () => ({ hooks: { 'runners:tmux': runner } }) },
  );

const runtimesPlugin = (source: RuntimeStartSource) =>
  implementDaemon(
    definePlugin({
      id: 'runtimes',
      title: 'Runtimes (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: RuntimeStart, key: RUNTIME_START_KEY }] },
    }),
    { build: () => ({ hooks: { 'runtime.start:runtimes': source } }) },
  );

export interface ArchiveWorldOptions {
  /** What `retention.yaml` says for the ferret kind, as the runner would read it: hours, or off. Absent is the 72 h default. */
  readonly afterHours?: number | 'off';
  /** Leave Board's half out (the plugin is not there). */
  readonly noBoard?: boolean;
  /** Leave Agenda's half out. */
  readonly noAgenda?: boolean;
  /** What Board contributes INSTEAD of its keep source (a garbage item the hook must refuse). */
  readonly boardItem?: unknown;
  /** Packs stands in, admitting every helper (a child start needs its yes, ruling #43). */
  readonly packs?: boolean;
  /** Runtimes stands in with this source (what a named runtime starts with and serves). */
  readonly runtimes?: RuntimeStartSource;
  /** Every `ferret.changed` the host announces lands here. */
  readonly heard?: FerretChangedPayload[];
}

/** How long each test host's ferrets stay live before the runner archives them (what `retention.yaml` would say). */
const ARCHIVE_AFTER = new WeakMap<object, number | 'off'>();

export async function archiveWorld(options: ArchiveWorldOptions = {}) {
  const board = new FakeBoard();
  const agenda = new FakeAgenda();
  const runner = new FakeRunner();
  const harness = new FakeHarness();
  const h = await testHost({
    everyDirectory: true,
    plugins: [
      ferrets,
      harnessPlugin(harness),
      runnerPlugin(runner),
      ...(options.noBoard === true
        ? []
        : [keeper('board', 'boardItem' in options ? options.boardItem : board.source())]),
      ...(options.noAgenda === true ? [] : [keeper('agenda', agenda.source())]),
      ...(options.packs === true ? [fakePacks().plugin] : []),
      ...(options.runtimes === undefined ? [] : [runtimesPlugin(options.runtimes)]),
      ...(options.heard === undefined ? [] : [listener(options.heard)]),
    ],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
  });
  ARCHIVE_AFTER.set(h, options.afterHours ?? 72);
  return { h, board, agenda, runner, harness };
}

/** Starts a ferret (autonomous unless `mode` says a person drives it) and returns its id. */
export async function startFerret(
  h: TestHost,
  name: string,
  more: { readonly mode?: 'auto' | 'interactive'; readonly parent?: string; readonly runtime?: string } = {},
): Promise<FerretId> {
  const answer = await h.request('POST', '/v1/ferrets', {
    body: {
      name,
      folder: `/work/${name}`,
      ...(more.mode === undefined ? {} : { mode: more.mode }),
      ...(more.runtime === undefined ? {} : { runtime: more.runtime }),
    },
    headers: { 'x-fy-request-id': randomUUID() },
  });
  if (answer.status !== 201) throw new Error(`start ${name}: ${String(answer.status)} ${answer.body}`);
  return answer.json<{ id: FerretId }>().id;
}

/** Lets every timer the clock moved, and every write they started, run to its end. */
export async function settle(h: TestHost): Promise<void> {
  for (let turn = 0; turn < 40; turn += 1) {
    await h.clock.advance(0);
    await new Promise(resolve => setImmediate(resolve));
  }
  await h.settle();
}

/** Stops a ferret and waits until its state document says so (the document follows the registry on its own lane). */
export async function finishFerret(h: TestHost, id: FerretId): Promise<void> {
  const stopped = await h.request('POST', `/v1/ferrets/${id}/stop`, { body: {} });
  if (stopped.status >= 300) throw new Error(`stop ${id}: ${String(stopped.status)}`);
  await settle(h);
}

/** Moves the clock and settles. */
export async function pass(h: TestHost, by: number): Promise<void> {
  await h.clock.advance(by);
  await settle(h);
}

/**
 * What the kernel's retention runner does with the ferret kind, once: it asks for what is due by `now - afterHours` (a CUTOFF,
 * never now) and archives each, one by one. `off` asks for nothing.
 */
export async function tickArchive(h: TestHost, afterHours?: number | 'off'): Promise<void> {
  const hours = afterHours ?? ARCHIVE_AFTER.get(h) ?? 72;
  if (hours !== 'off') {
    const cutoff = instantFromEpochMs(h.clock.nowMs() - hours * 3_600_000);
    // As the runner does: one ask each, then one more for what was refused once something else on the page was archived.
    const refused: string[] = [];
    let acted = 0;
    for (const candidate of await h.retention.due('ferret', 'archive', cutoff, 100)) {
      if ((await h.retention.archive('ferret', candidate.id)).done) acted += 1;
      else refused.push(candidate.id);
    }
    for (const id of acted > 0 ? refused : []) await h.retention.archive('ferret', id);
  }
  await settle(h);
}

/** `GET /v1/archived-sessions`: how many, and the newest `limit` as ordinary views. */
export async function archived(h: TestHost, limit = 100): Promise<ArchivedSessions> {
  const answer = await h.request('GET', '/v1/archived-sessions', { query: { limit: String(limit) } });
  if (answer.status !== 200) throw new Error(`archived: ${String(answer.status)} ${answer.body}`);
  return answer.json<ArchivedSessions>();
}
