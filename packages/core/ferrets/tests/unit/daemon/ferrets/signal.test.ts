import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import type { TestHost } from '@ferretry/kernel/testing';
import {
  FerretDone,
  type FerretDonePayload,
  FerretHistoryFiles,
  FerretsChanged,
  FerretsPort,
  type FerretSummary,
  FerretSummaryFiles,
  FerretWaitFiles,
} from '../../../../contract/index.ts';
import { FakeHarness, FakeRunner, ferretId } from '../../../../contract/testing/index.ts';
import { as, host, record, turnEnds } from './route-fixture.ts';

/**
 * R-0371 (today's `mounts/session-signal.ts`): a ferret says what it is doing, and the daemon records it. The
 * decisions are today's `SessionSignalService`; these tests drive it through the route over Ferrets' own records.
 */

const SIGNAL = (id: string) => `/v1/ferrets/${id}/signal`;
const say = async (h: TestHost, id: string, body: unknown, who?: string) =>
  await h.request('POST', SIGNAL(id), { body, ...(who === undefined ? {} : as(who)) });

async function started(h: TestHost, body: Record<string, unknown> = {}): Promise<string> {
  const answer = await h.request('POST', '/v1/ferrets', {
    body: { folder: '/work/a', ...body },
    headers: { 'x-fy-request-id': randomUUID() },
  });
  expect(answer.status).toBe(201);
  return answer.json<{ id: string }>().id;
}
const running = async (records = [] as ReturnType<typeof record>[]) =>
  await host(records, { harness: new FakeHarness(), runner: new FakeRunner() });
const history = (h: TestHost, id: string): { type: string; data: Record<string, unknown> }[] =>
  (h.state('ferrets').raw(FerretHistoryFiles, id) as string)
    .split('\n')
    .filter(line => line !== '')
    .map(line => JSON.parse(line) as { type: string; data: Record<string, unknown> });
const summary = async (h: TestHost, id: string) => (await h.request('GET', `/v1/ferrets/${id}`)).json<FerretSummary>();

describe('signal done', () => {
  test('R-0371 a ferret that says done hands back its summary and is stopped, in that order', async () => {
    const h = await running();
    const id = await started(h);
    const answer = await say(h, id, { kind: 'done', message: 'shipped the thing' }, id);
    expect(answer.status).toBe(200);
    // Taken at once, carried out when its turn is over: until then it still reads what its own command answered.
    expect(answer.json<FerretSummary>()).toMatchObject({ id, state: 'working' });
    expect(await h.provided(FerretsPort).summary(ferretId(id))).toBeUndefined();
    await turnEnds(h, id);
    expect((await summary(h, id)).state).toBe('stopped');
    expect(await h.provided(FerretsPort).summary(ferretId(id))).toBe('shipped the thing\n');
    expect(history(h, id).map(event => event.type)).toEqual([
      'session.working_declared',
      'session.done_said',
      'session.stopped',
      'session.completed',
    ]);
    expect(history(h, id)[2]?.data).toEqual({ reason: 'completion' });
    const states = h.published
      .filter(event => event.event === FerretsChanged.name)
      .map(event => event.payload as { ferret: string; state: string })
      .filter(change => change.ferret === id)
      .map(change => change.state);
    expect(states.at(-1)).toBe('stopped');
    await h.stop();
  });

  test('its stop waits out no grace: an answer to its last words is not kept behind the stop', async () => {
    const asked: string[] = [];
    class Harness extends FakeHarness {
      override async stop(...[ferret, handle, runner, how]: Parameters<FakeHarness['stop']>) {
        asked.push(how);
        await super.stop(ferret, handle, runner, how);
      }
    }
    const h = await host([], { harness: new Harness(), runner: new FakeRunner() });
    const id = await started(h);
    await say(h, id, { kind: 'done' }, id);
    expect(asked).toEqual([]);
    await turnEnds(h, id);
    expect(asked).toEqual(['now']);
    await h.stop();
  });

  test('R-0371 a ferret that said done is finished; one the owner stopped, or that resumed, is not', async () => {
    const h = await running();
    const finished = await started(h, { name: 'aniya' });
    const stopped = await started(h, { name: 'bryn', folder: '/work/b' });
    await say(h, finished, { kind: 'done', message: 'shipped' });
    await h.request('POST', `/v1/ferrets/${stopped}/stop`, { body: {} });
    expect((await summary(h, finished)).finishedAt).toBeString();
    expect((await summary(h, stopped)).finishedAt).toBeUndefined();
    // It survives the daemon's restart, and a resume ends it.
    const again = await h.restart();
    expect((await summary(again, finished)).finishedAt).toBeString();
    await again.clock.advance(1_000);
    await again.request('POST', `/v1/ferrets/${finished}/resume`, { body: {} });
    expect((await summary(again, finished)).finishedAt).toBeUndefined();
    // Stopped by the owner after that, it did not finish.
    await again.clock.advance(1_000);
    await again.request('POST', `/v1/ferrets/${finished}/stop`, { body: {} });
    expect((await summary(again, finished)).finishedAt).toBeUndefined();
    await again.stop();
  });

  test('R-0371 a done with no message still leaves a summary file, never an absence', async () => {
    const h = await running();
    const id = await started(h);
    await say(h, id, { kind: 'done' });
    expect(await h.provided(FerretsPort).summary(ferretId(id))).toBe(
      'Task completed; inspect chat and repository diff.\n',
    );
    await h.stop();
  });

  test('R-0371 the summary is written before the process is touched, so a stop that cannot reach its harness leaves the evidence', async () => {
    // No harness or runner plugin: the stop of a ferret holding a pane answers 503 and keeps it live.
    const h = await host([{ ...record('lead'), handle: 'pane-lead' }]);
    const answer = await say(h, 'lead', { kind: 'done', message: 'evidence' });
    expect(answer.status).toBe(503);
    expect(new TextDecoder().decode(h.state('ferrets').rawBytes(FerretSummaryFiles, 'lead'))).toBe('evidence\n');
    expect((await summary(h, 'lead')).state).toBe('working');
    // The ferret did not finish, so what it wrote is not yet its report.
    expect(await h.provided(FerretsPort).summary(ferretId('lead'))).toBeUndefined();
    await h.stop();
  });
});

describe('signal waiting and working', () => {
  test('R-0371 a declared wait shows on the ferret, keeps it running, and survives a restart of the daemon', async () => {
    const h = await running();
    const id = await started(h);
    const answer = await say(h, id, { kind: 'waiting', until: '45m', condition: 'CI run' }, id);
    expect(answer.status).toBe(200);
    const view = answer.json<FerretSummary>();
    expect(view.state).toBe('working');
    expect(view.waiting).toMatchObject({ condition: 'CI run' });
    expect(Date.parse(view.waiting?.until ?? '') - Date.parse(view.waiting?.since ?? '')).toBe(45 * 60_000);
    expect((await summary(h, id)).waiting?.condition).toBe('CI run');
    const again = await h.restart();
    expect((await summary(again, id)).waiting?.condition).toBe('CI run');
    await again.stop();
  });

  test('R-0371 a deadline further out than the backstop is clamped to it, and a number alone is refused', async () => {
    const h = await running();
    const id = await started(h);
    const clamped = (await say(h, id, { kind: 'waiting', until: '48h' })).json<FerretSummary>().waiting;
    expect(Date.parse(clamped?.until ?? '') - Date.parse(clamped?.since ?? '')).toBe(4 * 60 * 60_000);
    const typo = await say(h, id, { kind: 'waiting', until: '45' });
    expect(typo.status).toBe(400);
    expect(typo.json<{ code: string }>().code).toBe('invalid_request');
    await h.stop();
  });

  test('R-0371 working ends the wait and credits the parked time back', async () => {
    const h = await running();
    const id = await started(h);
    await say(h, id, { kind: 'waiting', condition: 'build' });
    const cleared = await say(h, id, { kind: 'working' });
    expect(cleared.status).toBe(200);
    expect(cleared.json<FerretSummary>().waiting).toBeUndefined();
    const stored = JSON.parse(h.state('ferrets').raw(FerretWaitFiles, id) as string) as { creditSeconds?: number };
    expect(stored.creditSeconds).toBeGreaterThanOrEqual(0);
    expect(history(h, id).map(event => event.type)).toEqual(['session.waiting', 'session.waiting_cleared']);
    // Working with no wait writes nothing more.
    await say(h, id, { kind: 'working' });
    expect(history(h, id).length).toBe(2);
    await h.stop();
  });

  test('R-0371 a wait on a peer resolves the peer’s name to its id and refuses a peer that is nobody or itself', async () => {
    const h = await running();
    const id = await started(h, { name: 'aniya' });
    const other = await started(h, { name: 'bryn', folder: '/work/b' });
    const parked = (await say(h, id, { kind: 'waiting', peer: 'bryn' })).json<FerretSummary>();
    expect(parked.waiting).toMatchObject({ peer: other, peerName: 'bryn' });
    const nobody = await say(h, id, { kind: 'waiting', peer: 'haydn' });
    expect([nobody.status, nobody.json<{ code: string }>().code]).toEqual([404, 'unknown_peer']);
    const itself = await say(h, id, { kind: 'waiting', peer: 'aniya' });
    expect([itself.status, itself.json<{ code: string }>().code]).toEqual([409, 'signal_refused']);
    await h.stop();
  });

  test('R-0371 a stopped ferret may not declare a wait', async () => {
    const h = await running();
    const id = await started(h);
    await h.request('POST', `/v1/ferrets/${id}/stop`, { body: {} });
    const answer = await say(h, id, { kind: 'waiting' });
    expect([answer.status, answer.json<{ code: string }>().code]).toEqual([409, 'signal_refused']);
    await h.stop();
  });

  test('R-0371 every change of a wait is published, so a watcher sees it without polling', async () => {
    const h = await running();
    const id = await started(h);
    const before = h.published.filter(event => event.event === FerretsChanged.name).length;
    await say(h, id, { kind: 'waiting' });
    await say(h, id, { kind: 'working' });
    expect(h.published.filter(event => event.event === FerretsChanged.name).length).toBe(before + 2);
    await h.stop();
  });
});

describe('signal help', () => {
  test('R-0371 an interactive ferret that asks leaves a question on its history and carries on', async () => {
    const h = await running();
    const id = await started(h, { mode: 'interactive' });
    const answer = await say(h, id, { kind: 'help', message: 'which database?' });
    expect(answer.status).toBe(200);
    expect(answer.json<FerretSummary>().state).toBe('working');
    expect(history(h, id).map(event => [event.type, event.data.message ?? event.data.reason])).toEqual([
      ['interaction.question', 'which database?'],
      ['interaction.help', 'which database?'],
    ]);
    await h.stop();
  });

  test('a call for help after a done takes it back, and the row no longer says that it ends', async () => {
    const h = await running();
    const id = await started(h, { mode: 'interactive' });
    await say(h, id, { kind: 'done' }, id);
    expect(JSON.stringify(await summary(h, id))).toContain('it said done');
    expect((await say(h, id, { kind: 'help', message: 'which database?' }, id)).status).toBe(200);
    expect(JSON.stringify(await summary(h, id))).not.toContain('it said done');
    expect(history(h, id).map(event => event.type)).toContain('session.done_taken_back');
    await h.stop();
  });

  test('R-0371 an automode ferret that asks a human has nobody to answer, so it fails loudly and is stopped', async () => {
    const h = await running();
    const id = await started(h, { mode: 'auto', prompt: 'do the work' });
    const answer = await say(h, id, { kind: 'help', message: 'which database?' });
    expect(answer.json<FerretSummary>().state).toBe('stopped');
    expect(history(h, id).map(event => event.type)).toEqual([
      'interaction.question',
      'session.stopped',
      'session.protocol_violation',
    ]);
    await h.stop();
  });
});

describe('who may signal', () => {
  test('G43 R-0371 a ferret signals for itself and its helpers and for no other ferret', async () => {
    const h = await running([record('lead'), record('helper', 'lead'), record('stranger')]);
    expect((await say(h, 'lead', { kind: 'waiting' }, 'lead')).status).toBe(200);
    expect((await say(h, 'helper', { kind: 'done' }, 'lead')).status).toBe(200);
    expect((await say(h, 'stranger', { kind: 'done' }, 'lead')).status).toBe(403);
    expect((await say(h, 'lead', { kind: 'done' }, 'helper')).status).toBe(403);
    // The owner at the machine signals for any ferret.
    expect((await say(h, 'stranger', { kind: 'working' })).status).toBe(200);
    await h.stop();
  });

  test('R-0371 an unknown ferret is 404 and a body with no kind is 400', async () => {
    const h = await running([record('lead')]);
    expect((await say(h, 'nobody', { kind: 'done' })).status).toBe(404);
    expect((await say(h, 'lead', {})).status).toBe(400);
    await h.stop();
  });
});

/** A stand-in taker of `ferret.done` (observe): what Board hears, recorded. */
const doneListener = () => {
  const heard: FerretDonePayload[] = [];
  const plugin = implementDaemon(
    definePlugin({
      id: 'done-listener',
      title: 'ferret.done listener (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: FerretDone }] },
    }),
    { build: () => ({ hooks: { 'ferret.done': (payload: FerretDonePayload) => void heard.push(payload) } }) },
  );
  return { heard, plugin };
};
/** A few turns of the event loop: the hook is told from a later turn, never a real wait. */
const settle = async () => {
  for (let turn = 0; turn < 20; turn += 1) await new Promise(resolve => setImmediate(resolve));
};

describe('signal done tells `ferret.done` once per launch', () => {
  test('a done is told with the ferret and its own words', async () => {
    const { heard, plugin } = doneListener();
    const h = await host([], { harness: new FakeHarness(), runner: new FakeRunner(), plugins: [plugin] as never });
    const id = await started(h);
    expect((await say(h, id, { kind: 'done', message: 'built and tested' }, id)).status).toBe(200);
    await settle();
    expect(heard).toEqual([]);
    await turnEnds(h, id);
    await settle();
    expect(heard).toEqual([{ ferret: ferretId(id), message: 'built and tested' }]);
    await h.stop();
  });

  test('a done with no words is told with none; a wait, a question or long work is not a done', async () => {
    const { heard, plugin } = doneListener();
    const h = await host([], { harness: new FakeHarness(), runner: new FakeRunner(), plugins: [plugin] as never });
    const id = await started(h);
    await say(h, id, { kind: 'working' }, id);
    await say(h, id, { kind: 'waiting', condition: 'ci' }, id);
    await say(h, id, { kind: 'working' }, id);
    await settle();
    expect(heard).toEqual([]);
    await say(h, id, { kind: 'done' }, id);
    await turnEnds(h, id);
    await settle();
    expect(heard).toEqual([{ ferret: ferretId(id) }]);
    await h.stop();
  });

  test('a duplicate delivery of the same done is one event and one summary write', async () => {
    const { heard, plugin } = doneListener();
    const h = await host([], { harness: new FakeHarness(), runner: new FakeRunner(), plugins: [plugin] as never });
    const id = await started(h);
    expect((await say(h, id, { kind: 'done', message: 'shipped' }, id)).status).toBe(200);
    expect((await say(h, id, { kind: 'done' }, id)).status).toBe(200);
    await turnEnds(h, id);
    expect((await say(h, id, { kind: 'done', message: 'shipped again' }, id)).status).toBe(200);
    await settle();
    expect(heard).toEqual([{ ferret: ferretId(id), message: 'shipped' }]);
    expect(history(h, id).filter(event => event.type === 'session.completed')).toHaveLength(1);
    expect(await h.provided(FerretsPort).summary(ferretId(id))).toBe('shipped\n');
    await h.stop();
  });

  test('an owner stop followed by a late done for that launch never certifies completion, even after restart', async () => {
    const { heard, plugin } = doneListener();
    let h = await host([], { harness: new FakeHarness(), runner: new FakeRunner(), plugins: [plugin] as never });
    try {
      const id = await started(h);
      expect((await h.request('POST', `/v1/ferrets/${id}/stop`, { body: {} })).status).toBe(200);
      h = await h.restart();
      expect((await say(h, id, { kind: 'done', message: 'late completion' }, id)).status).toBe(200);
      await settle();
      expect((await summary(h, id)).finishedAt).toBeUndefined();
      expect(history(h, id).filter(event => event.type === 'session.completed')).toHaveLength(0);
      expect(heard).toEqual([]);
      expect(await h.provided(FerretsPort).summary(ferretId(id))).toBeUndefined();
    } finally {
      await h.stop();
    }
  });

  test.each([
    ['straight after', false, false],
    ['after a restart of the daemon', true, false],
    ['sent at the same time', false, true],
  ])('an automode help that failed the launch is never certified by a done %s', async (_when, restart, together) => {
    const { heard, plugin } = doneListener();
    let h = await host([], { harness: new FakeHarness(), runner: new FakeRunner(), plugins: [plugin] as never });
    try {
      const id = await started(h, { mode: 'auto', prompt: 'do the work' });
      const help = { kind: 'help', message: 'which database?' };
      const done = { kind: 'done', message: 'late completion' };
      if (together) await Promise.all([say(h, id, help, id), say(h, id, done, id)]);
      else {
        await say(h, id, help, id);
        if (restart) h = await h.restart();
        expect((await say(h, id, done, id)).status).toBe(200);
      }
      await settle();
      expect((await summary(h, id)).finishedAt).toBeUndefined();
      expect((await summary(h, id)).cause).toEqual({ kind: 'stopped' });
      expect(history(h, id).filter(event => event.type === 'session.completed')).toHaveLength(0);
      expect(heard).toEqual([]);
    } finally {
      await h.stop();
    }
  });

  test('two concurrent deliveries are one event', async () => {
    const { heard, plugin } = doneListener();
    const h = await host([], { harness: new FakeHarness(), runner: new FakeRunner(), plugins: [plugin] as never });
    const id = await started(h);
    const answers = await Promise.all([
      say(h, id, { kind: 'done', message: 'built' }, id),
      say(h, id, { kind: 'done', message: 'built' }, id),
    ]);
    expect(answers.map(answer => answer.status)).toEqual([200, 200]);
    await turnEnds(h, id);
    await settle();
    expect(heard).toEqual([{ ferret: ferretId(id), message: 'built' }]);
    expect(history(h, id).filter(event => event.type === 'session.completed')).toHaveLength(1);
    await h.stop();
  });

  test('a new launch of the same ferret completes again', async () => {
    const { heard, plugin } = doneListener();
    const h = await host([], { harness: new FakeHarness(), runner: new FakeRunner(), plugins: [plugin] as never });
    const id = await started(h);
    await say(h, id, { kind: 'done', message: 'first' }, id);
    await turnEnds(h, id);
    await h.clock.advance(1_000);
    expect((await h.request('POST', `/v1/ferrets/${id}/resume`, { body: {} })).status).toBe(200);
    expect((await say(h, id, { kind: 'done', message: 'second' }, id)).status).toBe(200);
    await turnEnds(h, id);
    await settle();
    expect(heard).toEqual([
      { ferret: ferretId(id), message: 'first' },
      { ferret: ferretId(id), message: 'second' },
    ]);
    await h.stop();
  });
});
