import { expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FULL_DEVICE_GRANTS } from '@ferretry/core-gate/contract';
import { deviceStanding, FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { ApiRequest, CallStanding } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import {
  AGENT_ORIGIN,
  FerretsPort,
  Harnesses,
  PERSON_ORIGIN,
  Runners,
  StartDecide,
  type StartDecideInput,
} from '../../../contract/index.ts';
import { FakeHarness, FakeRunner } from '../../../contract/testing/index.ts';
import ferrets from '../../../daemon/index.ts';
import { startNoteWords } from '../../../daemon/lib/ferrets/start-line.ts';
import { START_QUEUE_JOB } from '../../../daemon/lib/ferrets/start-queue-tick.ts';

/**
 * `GET /v1/ferrets/:ferretId/start-wait`, through the real daemon half and the real start line: the sentence a message to a
 * ferret that has not started is told (`fy send`, `fy queue` and the app ask it once), and nothing when the ferret runs.
 * The send's own answer is not touched. CI only (integration tier). Fixture values only.
 */
const fakePlugin = (id: string) => ({ id, title: id, version: '5.0.0', api: 5 as const, core: false, kinds: [] });
const NO_FLEET = { ...FULL_DEVICE_GRANTS, fleet: { use: false, configure: false } };
const standingFor = (request: ApiRequest): CallStanding =>
  request.headers.get('x-test-caller') === 'device:no-fleet'
    ? deviceStanding('phone', NO_FLEET)
    : ownerStanding(request.headers.get('x-test-caller') === 'app' ? 'ui' : 'cli');

test('a helper held by the load is told why, a running ferret is told nothing, and a device that may not read ferrets is refused', async () => {
  let hold = true;
  let unchecked = false;
  const harness = new FakeHarness();
  const heldFerrets: typeof ferrets = {
    ...ferrets,
    build: ctx =>
      ferrets.build!({
        ...ctx,
        kernel: {
          ...ctx.kernel,
          loop: {
            ...ctx.kernel.loop!,
            machineHold: () => ({ reason: 'load', holdStarts: hold, shedOptional: hold }),
          },
        },
      }),
  };
  const host = await testHost({
    everyDirectory: true,
    plugins: [
      heldFerrets,
      implementDaemon(
        definePlugin({ ...fakePlugin('claude-code'), hooks: { takes: [{ hook: Harnesses, key: 'claude-code' }] } }),
        { build: () => ({ hooks: { 'harnesses:claude-code': harness } }) },
      ),
      implementDaemon(
        definePlugin({ ...fakePlugin('terminals'), hooks: { takes: [{ hook: Runners, key: 'tmux' }] } }),
        { build: () => ({ hooks: { 'runners:tmux': new FakeRunner() } }) },
      ),
      implementDaemon(definePlugin({ ...fakePlugin('packs'), hooks: { takes: [{ hook: StartDecide }] } }), {
        build: () => ({
          hooks: {
            'start.decide': async (input: StartDecideInput) =>
              (unchecked && input.fast === true
                ? { allow: false, code: 'fast_unverified', reason: 'Fast mode could not be checked, so it is off.' }
                : { allow: true }) as never,
          },
        }),
      }),
      implementDaemon(definePlugin({ ...fakePlugin('loops'), needs: { ferrets: FerretsPort } }), { build: () => ({}) }),
    ],
    gate: new StandInAdmission(standingFor),
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
  });
  try {
    const port = host.provided(FerretsPort, 'loops');
    const lead = await port.start({ folder: '/work/lead', by: 'owner' }, PERSON_ORIGIN);
    if (!lead.ok) throw new Error('the lead did not start');
    const helper = { folder: '/work/helper', by: 'ferret' as const, parent: lead.value, prompt: 'do it' };
    const waiting = await port.start(helper, AGENT_ORIGIN);
    if (!waiting.ok) throw new Error('a helper was refused instead of waiting');

    const waits = await host.request('GET', `/v1/ferrets/${waiting.value}/start-wait`);
    expect(waits.status).toBe(200);
    expect(waits.json()).toEqual({ note: startNoteWords('load') });
    expect(startNoteWords('load')).toBe(
      'it has not started yet: it waits because this computer is overloaded, and starts by itself when the load falls',
    );
    // The lead, which runs, and a ferret that is not there: nothing to say, nothing in the way.
    expect((await host.request('GET', `/v1/ferrets/${lead.value}/start-wait`)).json()).toEqual({});
    expect((await host.request('GET', '/v1/ferrets/missing/start-wait')).status).toBe(404);
    // Whoever may not read the ferret may not read this.
    const refused = await host.request('GET', `/v1/ferrets/${waiting.value}/start-wait`, {
      headers: { 'x-test-caller': 'device:no-fleet' },
    });
    expect(refused.status).toBe(403);

    // The machine opens and the line lets the helper go: it runs, and the answer is nothing again.
    hold = false;
    await host.runJob(START_QUEUE_JOB);
    await host.runJob(START_QUEUE_JOB);
    expect((await host.request('GET', `/v1/ferrets/${waiting.value}/start-wait`)).json()).toEqual({});

    // A start that failed: its message is kept, and the answer is that one yes, never the message.
    const { prepareHome } = harness;
    const broken = async () => {
      throw new Error('made up');
    };
    harness.prepareHome = broken;
    const known = new Set((await port.list()).map(each => each.id));
    expect((await port.start({ folder: '/work/late', by: 'owner', prompt: 'water it' }, PERSON_ORIGIN)).ok).toBe(false);
    const late = (await port.list()).find(each => !known.has(each.id));
    expect(late?.cause).toEqual({
      kind: 'start_failed',
      explained: "the claude-code harness could not prepare this ferret's home, so it was not started",
    });
    const path = `/v1/ferrets/${late?.id}`;
    expect((await host.request('GET', `${path}/start-wait`)).json()).toEqual({ messageNotSent: true });

    // It is sent by name, never with words of one's own beside it; thrown away it waits no more, and nothing is started for it.
    const headers = { 'content-type': 'application/json' };
    const both = await host.request('POST', `${path}/resume`, {
      headers,
      body: JSON.stringify({ firstMessage: true, message: 'and mine' }),
    });
    expect(both.status).toBe(400);
    expect((await host.request('DELETE', `${path}/first-message`)).json()).toEqual({ dropped: true });
    expect((await host.request('DELETE', `${path}/first-message`)).json()).toEqual({ dropped: false });
    expect((await host.request('GET', `${path}/start-wait`)).json()).toEqual({});
    const none = await host.request('POST', `${path}/resume`, {
      headers,
      body: JSON.stringify({ firstMessage: true }),
    });
    expect(none.status).toBe(409);

    // Stopped before its first message went out, then resumed: a terminal is told that it runs without its task, the app shows the words.
    // What else the resume has to say stands before it, neither takes the other's place.
    const fastOff = 'Fast mode could not be checked, so it is off.';
    const noTask =
      'It runs, but its first message was never sent to it, because it was stopped first. Send that message again.';
    for (const [caller, fast, told] of [
      ['terminal', false, noTask],
      ['terminal', true, `${fastOff} ${noTask}`],
      ['app', false, undefined],
      ['app', true, fastOff],
    ] as const) {
      unchecked = false;
      harness.prepareHome = broken;
      const before = new Set((await port.list()).map(each => each.id));
      const ask = { folder: `/work/${caller}`, by: 'owner' as const, prompt: 'water it' };
      await port.start({ ...ask, ...(fast ? { options: { fast } } : {}) }, PERSON_ORIGIN);
      const id = (await port.list()).find(each => !before.has(each.id))?.id;
      await host.request('POST', `/v1/ferrets/${id}/stop`, { headers, body: '{}' });
      harness.prepareHome = prepareHome;
      unchecked = true;
      const resumed = await host.request('POST', `/v1/ferrets/${id}/resume`, {
        headers: { ...headers, 'x-test-caller': caller },
        body: '{}',
      });
      expect(resumed.status).toBe(200);
      expect((resumed.json() as { notice?: string }).notice).toBe(told);
      expect((await host.request('GET', `/v1/ferrets/${id}/start-wait`)).json()).toEqual({ messageNotSent: true });
    }
  } finally {
    await host.stop();
  }
});
