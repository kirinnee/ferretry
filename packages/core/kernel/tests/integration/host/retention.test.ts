import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { instantFromEpochMs } from '@ferretry/std';
import { type Admission, AdmissionPort } from '../../../contract/bound.ts';
import { queryFrom } from '../../../contract/http.ts';
import type { Archivable, RetentionOutcome } from '../../../contract/index.ts';
import { bootHost, type RunningHost } from '../../../host/host.ts';
import { realAdapters } from '../../../host/wiring.ts';
import { definePlugin, implementDaemon } from '../../../manifest/index.ts';
import { recordingAdmission, request } from '../../unit/host/fixtures.ts';

/**
 * The retention runner and `fy purge`'s two routes over a REAL booted host: a plugin offers a kind, the host's one
 * runner asks it, and the routes list and delete what is archived. No mocks of the runner, the registry or the routes.
 */

const homes: string[] = [];
const running: RunningHost[] = [];
afterEach(async () => {
  for (const host of running.splice(0)) await host.stop();
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

const HOUR = 3_600_000;
interface Thing {
  readonly id: string;
  readonly endedAt: number;
  archived: boolean;
  busy?: true;
}

function offering(things: Thing[], calls: string[]) {
  const kind: Archivable = {
    kind: 'thing',
    due: async (action, cutoff, limit) => {
      calls.push(`due:${action}`);
      return things
        .filter(thing => thing.archived === (action === 'delete') && thing.endedAt <= Date.parse(cutoff))
        .sort((a, b) => a.endedAt - b.endedAt)
        .slice(0, limit)
        .map(thing => ({ id: thing.id, due: instantFromEpochMs(thing.endedAt) }));
    },
    archive: async id => {
      calls.push(`archive:${id}`);
      const thing = things.find(each => each.id === id);
      if (thing === undefined) return { done: false, why: 'gone', sentence: 'gone' };
      thing.archived = true;
      return { done: true };
    },
    remove: async (id): Promise<RetentionOutcome> => {
      calls.push(`remove:${id}`);
      const at = things.findIndex(each => each.id === id);
      const thing = things[at];
      if (thing === undefined) return { done: false, why: 'gone', sentence: 'gone' };
      if (!thing.archived) return { done: false, why: 'not_archived', sentence: `${id} is not archived` };
      if (thing.busy === true) return { done: false, why: 'in_use', sentence: `${id} has a send in flight` };
      things.splice(at, 1);
      return { done: true };
    },
  };
  const owner = definePlugin({ id: 'owner', title: 'Owner', version: '5.0.0', api: 5, core: false, kinds: [] });
  return implementDaemon(owner, {
    build: ctx => {
      ctx.kernel.retention.offer(kind);
      return {};
    },
  });
}

async function boot(
  things: Thing[],
  calls: string[] = [],
  recorded: unknown[] = [],
  /** Stands in for Gate: a governed device that has not unlocked the machine is refused `fleet.configure`. */
  governedLocked = false,
  /** When the worker lane opens: far off for the route tests (a boot job's slice would charge the Pacer, and the purge asks it), 0 where a test kicks a job. */
  backgroundDelayMs = 3_600_000,
) {
  const parent = await mkdtemp(`${tmpdir()}/fy-retention-`);
  homes.push(parent);
  const home = `${parent}/home`;
  const gate = definePlugin({
    id: 'gate',
    title: 'Gate',
    version: '5.0.0',
    api: 5,
    core: true,
    kinds: [],
    provides: { admission: AdmissionPort },
  });
  const stand = recordingAdmission();
  const admission: Admission = {
    ...stand,
    admit: input => {
      const capability = input.descriptor.capability as { capability?: unknown; axis?: unknown } | undefined;
      const configure = capability?.axis === 'configure';
      return governedLocked && configure
        ? {
            outcome: 'refused',
            response: {
              status: 403,
              headers: new Map(),
              body: '{"error":"unlock the machine first","code":"unlock_required"}',
            },
          }
        : stand.admit(input);
    },
    judgeConfigAccess: () => ({ allowed: true }),
    recorded: input => void recorded.push(input.descriptor.audit),
  };
  const outcome = await bootHost({
    home,
    version: '5.0.0',
    implementations: [implementDaemon(gate, { build: () => ({ provides: { admission } }) }), offering(things, calls)],
    adapters: realAdapters(home, () => {}, { binary: 'fy' }),
    backgroundDelayMs,
  });
  if (outcome.kind !== 'running') throw new Error(outcome.sentence);
  running.push(outcome.host);
  return { host: outcome.host, home };
}

const json = (response: { readonly body: string }): Record<string, any> =>
  JSON.parse(response.body) as Record<string, any>;
const due = async (host: RunningHost, query: [string, string][] = []) =>
  await host.dispatch({ ...request('GET', '/v1/retention/due'), query: queryFrom(query) });
const purge = async (host: RunningHost, body: Record<string, unknown> = {}) =>
  await host.dispatch(request('POST', '/v1/retention/purge', { body: JSON.stringify(body) }));
const NOW = Date.now();
const thing = (id: string, hoursAgo: number, archived: boolean, more: Partial<Thing> = {}): Thing => ({
  id,
  endedAt: NOW - hoursAgo * HOUR,
  archived,
  ...more,
});

describe('GET /v1/retention/due is the dry run: it lists archived things and changes nothing', () => {
  test('only archived items, oldest first, each with its own time; nothing is removed', async () => {
    const things = [thing('live', 500, false), thing('b', 400, true), thing('a', 600, true)];
    const calls: string[] = [];
    const { host } = await boot(things, calls);
    const answer = await due(host);
    expect(answer.status).toBe(200);
    expect(json(answer).kinds[0].kind).toBe('thing');
    expect(json(answer).kinds[0].items.map((item: { id: string }) => item.id)).toEqual(['a', 'b']);
    expect(calls.filter(call => call.startsWith('remove'))).toEqual([]);
    expect(things).toHaveLength(3);
  });

  test('a kind nobody offers is a 404 with a sentence, and a bad age is a 400', async () => {
    const { host } = await boot([]);
    expect((await due(host, [['kind', 'nope']])).status).toBe(404);
    expect((await due(host, [['olderThan', 'soon']])).status).toBe(400);
  });

  test('olderThan keeps the newer archived items out of the list', async () => {
    const { host } = await boot([thing('new', 24, true), thing('old', 24 * 40, true)]);
    const answer = await due(host, [['olderThan', '30d']]);
    expect(json(answer).kinds[0].items.map((item: { id: string }) => item.id)).toEqual(['old']);
  });
});

describe('POST /v1/retention/purge deletes archived things only, under the plugin’s own checks, and records one audit line', () => {
  test('deletes the archived ones, leaves the live one and the busy one, and says why', async () => {
    const things = [thing('live', 500, false), thing('gone', 400, true), thing('busy', 450, true, { busy: true })];
    const recorded: unknown[] = [];
    const { host } = await boot(things, [], recorded);
    // THE PURGE ANSWERS `more: true` when the Pacer says wait: the host's own background retention tick charges the same Pacer,
    // and on a loaded runner its slice can come first, so the first answer holds nothing (CORE-70's CI run read exactly that).
    // That is the contract working, and the caller's answer to it is to ask again, so the test does.
    let calls = 0;
    let deleted = 0;
    // A refused thing is deferred once it is refused, so it is named in the answer that met it and not again in the next.
    const skipped: unknown[] = [];
    let body: Record<string, any> = {};
    do {
      if (calls > 0) await Bun.sleep(100);
      const answer = await purge(host, { kind: 'thing' });
      expect(answer.status).toBe(200);
      body = json(answer).kinds[0];
      deleted += body.deleted;
      skipped.push(...body.skipped);
      calls += 1;
    } while (body.more === true && calls < 40);
    expect(body).toMatchObject({ kind: 'thing', gone: 0, more: false });
    expect(deleted).toBe(1);
    expect(skipped).toEqual([{ id: 'busy', why: 'in_use', sentence: 'busy has a send in flight' }]);
    expect(things.map(each => each.id).sort()).toEqual(['busy', 'live']);
    // ONE audit line for each purge request, of the kind the kernel declared for the route.
    expect(recorded).toEqual(Array.from({ length: calls }, () => ({ record: 'retention.purged' })));
  });

  test('M8: a governed device that has not unlocked the machine is refused, and nothing is deleted or even listed', async () => {
    const things = [thing('gone', 400, true)];
    const calls: string[] = [];
    const { host } = await boot(things, calls, [], true);
    const answer = await purge(host, { kind: 'thing' });
    expect(answer.status).toBe(403);
    expect(json(answer).code).toBe('unlock_required');
    expect((await due(host)).status).toBe(403);
    expect(calls).toEqual([]);
    expect(things).toHaveLength(1);
  });

  test('a body with an unknown field is refused (strict)', async () => {
    const { host } = await boot([thing('a', 500, true)]);
    expect((await purge(host, { everything: true })).status).toBe(400);
  });
});

describe('the runner, by retention.yaml, with the host’s own job', () => {
  test('archives what is older than archiveAfter and nothing younger; deletes nothing without deleteAfter', async () => {
    const things = [thing('young', 1, false), thing('older', 5, false), thing('arch', 900, true)];
    const calls: string[] = [];
    const { host, home } = await boot(things, calls, [], false, 0);
    await writeFile(`${home}/config/retention.yaml`, 'format: 1\nkinds:\n  thing:\n    archiveAfter: 3h\n');
    // The kind has no built-in default, so it is untouched until the file names it: wait for the file, then run the job.
    await waitUntil(async () => {
      const status = json(await host.dispatch(request('GET', '/v1/config/status')));
      return (status.files ?? []).some(
        (file: { path: string; state: string }) => file.path === 'retention.yaml' && file.state === 'ok',
      );
    });
    host.jobs.portFor('kernel').kick('retention');
    await waitUntil(async () => things.find(each => each.id === 'older')?.archived === true);
    expect(things.find(each => each.id === 'young')?.archived).toBe(false);
    expect(calls.filter(call => call.startsWith('remove'))).toEqual([]);
  });

  test('deleteAfter set by the owner is HELD (it destroys data): the file on disk waits, nothing is deleted', async () => {
    const things = [thing('arch', 900, true)];
    const calls: string[] = [];
    const { host, home } = await boot(things, calls, [], false, 0);
    await writeFile(
      `${home}/config/retention.yaml`,
      'format: 1\nkinds:\n  thing:\n    archiveAfter: 3h\n    deleteAfter: 10d\n',
    );
    await waitUntil(async () => {
      const status = json(await host.dispatch(request('GET', '/v1/config/status')));
      return JSON.stringify(status.pending ?? []).includes('retention.yaml');
    });
    host.jobs.portFor('kernel').kick('retention');
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(calls.filter(call => call.startsWith('remove'))).toEqual([]);
    expect(things).toHaveLength(1);
  });
});

async function waitUntil(condition: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 8_000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error('waited 8000 ms');
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}
