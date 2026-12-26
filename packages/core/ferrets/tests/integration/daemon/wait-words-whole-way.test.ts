import { expect, test } from 'bun:test';
import { StubAsksV2 } from '@ferretry/core-asks/contract/v2/testing';
import { FakeGate, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { definePlugin, implementDaemon, type PluginClient } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import {
  AGENT_ORIGIN,
  FERRET_WAKE_KEY,
  FerretsPort,
  FerretWake,
  Harnesses,
  PERSON_ORIGIN,
  Runners,
  StartDecide,
  type StartDecideInput,
  type WakeDelivery,
} from '../../../contract/index.ts';
import { FakeHarness, FakeRunner } from '../../../contract/testing/index.ts';
import { ClientSessionApi } from '../../../cli/lib/client.ts';
import { ListSessionsController } from '../../../cli/lib/session/ps-controller.ts';
import { StartSessionController } from '../../../cli/lib/session/start-controller.ts';
import { SessionStatusController } from '../../../cli/lib/session/status-controller.ts';
import { SessionSubtreeController } from '../../../cli/lib/session/subtree-controller.ts';
import ferrets from '../../../daemon/index.ts';
import { START_QUEUE_JOB } from '../../../daemon/lib/ferrets/start-queue-tick.ts';
import { capturedPresenter } from '../../unit/cli/session/controller-doubles.ts';

/**
 * THE WHOLE WAY of "the lead knows that a helper waits and starts by itself": the daemon's real composition (the real start line,
 * job and registry, the machine's hold on or off), its real routes, and the REAL `fy` client over them (the client's own parse
 * of every answer, `fy new`, `fy status`, `fy status --subtree`, `fy ps`), then the hold goes away and the lead is told once.
 * Stand-ins: the harness, the runner, Packs' yes, and the Mailbox (which only records the wake the lead is given). The helper
 * is started through the Ferrets port, as an agent's start is: a start over HTTP needs a ferret's own credential.
 */
const fakePlugin = (id: string) => ({ id, title: id, version: '5.0.0', api: 5 as const, core: false, kinds: [] });
const PLAIN = { amber: (cell: string) => cell };
const WORDS_2 = 'waits for memory, 2 ahead of it, starts by itself';

test('a helper in the start line is told to the lead in words about the helper, in every place, and the lead hears once when it starts or never starts', async () => {
  let hold = true;
  const wakes: { ferret: string; key: string; text: string }[] = [];
  const delivery: WakeDelivery = {
    wake: async (ferret, request) => {
      wakes.push({ ferret, key: request.key, text: request.text });
      return { kind: 'accepted', sendId: request.key, state: 'delivered' };
    },
    pendingFor: async () => ({ pending: 'none' }),
  };
  const heldFerrets: typeof ferrets = {
    ...ferrets,
    build: ctx =>
      ferrets.build!({
        ...ctx,
        kernel: {
          ...ctx.kernel,
          loop: {
            ...ctx.kernel.loop!,
            machineHold: () => ({ reason: 'memory', holdStarts: hold, shedOptional: hold }),
          },
        },
      }),
  };
  const runner = new FakeRunner();
  const host = await testHost({
    everyDirectory: true,
    plugins: [
      heldFerrets,
      implementDaemon(
        definePlugin({ ...fakePlugin('claude-code'), hooks: { takes: [{ hook: Harnesses, key: 'claude-code' }] } }),
        { build: () => ({ hooks: { 'harnesses:claude-code': new FakeHarness() } }) },
      ),
      implementDaemon(
        definePlugin({ ...fakePlugin('terminals'), hooks: { takes: [{ hook: Runners, key: 'tmux' }] } }),
        { build: () => ({ hooks: { 'runners:tmux': runner } }) },
      ),
      implementDaemon(definePlugin({ ...fakePlugin('packs'), hooks: { takes: [{ hook: StartDecide }] } }), {
        build: () => ({ hooks: { 'start.decide': async (_input: StartDecideInput) => ({ allow: true }) as never } }),
      }),
      implementDaemon(
        definePlugin({ ...fakePlugin('mailbox'), hooks: { takes: [{ hook: FerretWake, key: FERRET_WAKE_KEY }] } }),
        { build: () => ({ hooks: { [`ferrets.wake:${FERRET_WAKE_KEY}`]: delivery } }) },
      ),
      implementDaemon(definePlugin({ ...fakePlugin('loops'), needs: { ferrets: FerretsPort } }), { build: () => ({}) }),
    ],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
  });
  try {
    const port = host.provided(FerretsPort, 'loops');
    const lead = await port.start({ folder: '/work/lead', by: 'owner' }, PERSON_ORIGIN);
    if (!lead.ok) throw new Error('the lead did not start');
    const helper = { folder: '/work/helper', by: 'ferret' as const, parent: lead.value, prompt: 'do it' };

    // The real client, over the daemon's real routes: every route key `fy` calls is sent as the request it names.
    const client: PluginClient = {
      call: async <Answer>(route: string, init: Parameters<PluginClient['call']>[1] = {}) => {
        const [method = 'GET', template = ''] = route.split(' ');
        const path = template.replace(/:(\w+)/gu, (_all, key: string) => encodeURIComponent(init.params?.[key] ?? ''));
        const response = await host.request(method, path, {
          ...(init.body === undefined ? {} : { body: init.body }),
          ...(init.query === undefined ? {} : { query: init.query }),
          ...(init.headers === undefined ? {} : { headers: init.headers as Record<string, string> }),
        });
        if (response.status >= 400) throw new Error(`${route} answered ${String(response.status)}: ${response.body}`);
        return response.json<Answer>();
      },
    } as PluginClient;
    let started: string | undefined;
    const api = new ClientSessionApi(client);
    const asAgent = Object.assign(Object.create(api) as ClientSessionApi, {
      start: async () => {
        const answer = await port.start(helper, AGENT_ORIGIN);
        if (!answer.ok) throw new Error('a helper was refused instead of waiting');
        started = answer.value;
        return { id: answer.value, name: '' };
      },
    });

    // `fy new` for the first helper: the sentence, about the helper, with the lead told.
    const first = capturedPresenter();
    await new StartSessionController(asAgent as never, first.presenter, { cwd: '/w' }, 'fy').execute({
      mode: 'auto',
      prompt: 'do it',
    });
    const firstId = started as string;
    const firstName = (await api.get(firstId)).name;
    expect(first.io.err[0]?.split('\n')[0]).toBe(
      `${firstName} waits for memory, it is next. It starts by itself, and you are told when it does.`,
    );
    // and the second one, one place behind it
    const second = capturedPresenter();
    await new StartSessionController(asAgent as never, second.presenter, { cwd: '/w' }, 'fy').execute({
      mode: 'auto',
      prompt: 'do it',
    });
    const secondId = started as string;
    const secondName = (await api.get(secondId)).name;
    expect(second.io.err[0]?.split('\n')[0]).toBe(
      `${secondName} waits for memory, 1 ahead of it. It starts by itself, and you are told when it does.`,
    );
    expect(second.io.err.join('\n')).toContain(`fy stop ${secondId}   cancels it; nothing has started`);
    for (const said of [first.io.err.join('\n'), second.io.err.join('\n')])
      expect(said).not.toMatch(/ahead of you|you are next/u);

    // `--json`: the wire answer carries the same words, and the client parsed it (every strict schema it knows).
    const json = capturedPresenter();
    await new StartSessionController(
      Object.assign(Object.create(asAgent) as ClientSessionApi, {
        start: async () => ({ id: secondId, name: secondName }),
      }) as never,
      json.presenter,
      { cwd: '/w' },
      'fy',
    ).execute({ mode: 'auto', prompt: 'do it', json: true });
    expect((JSON.parse(json.io.out[0] ?? '{}') as { waiting?: { condition?: string } }).waiting?.condition).toBe(
      'waits for memory, 1 ahead of it, starts by itself',
    );

    // `fy status <id>`, `fy ps` and `fy status --subtree` say the same words, and the subtree shows it WAITING, not running.
    const status = capturedPresenter();
    await new SessionStatusController(api as never, status.presenter).execute(firstId);
    expect(status.io.out.join('\n')).toContain('waits for memory, it is next, starts by itself');
    const ps = capturedPresenter();
    await new ListSessionsController(api, ps.presenter, PLAIN).execute({ all: true });
    expect(ps.io.out.join('\n')).toContain('waits for memory, 1 ahead of it, starts by itself');
    const tree = capturedPresenter();
    await new SessionSubtreeController(api as never, tree.presenter, { cwd: '/w' }).execute(lead.value);
    const table = tree.io.out.join('\n');
    expect(table).toContain('waits for memory, it is next, starts by itself');
    expect(table).toMatch(/waiting/u);
    expect(table).not.toMatch(/ahead of you|you are next/u);
    const treeJson = capturedPresenter();
    await new SessionSubtreeController(api as never, treeJson.presenter, { cwd: '/w' }).execute(lead.value, {
      json: true,
    });
    const rows = (
      JSON.parse(treeJson.io.out[0] ?? '{}') as { rows: { id: string; state: string; last?: { text: string } }[] }
    ).rows;
    expect(rows.find(row => row.id === firstId)).toMatchObject({
      state: 'waiting',
      last: { text: 'waits for memory, it is next, starts by itself' },
    });
    expect(rows.find(row => row.id === secondId)).toMatchObject({
      state: 'waiting',
      last: { text: 'waits for memory, 1 ahead of it, starts by itself' },
    });
    expect(WORDS_2.length).toBeLessThanOrEqual(80);

    // The hold goes away: the first helper starts, and its lead is told ONCE, in the words the start line already used.
    await host.runJob(START_QUEUE_JOB); // the first look only rebuilds the line
    hold = false;
    await host.runJob(START_QUEUE_JOB);
    expect(runner.starts).toBe(2);
    expect(wakes.filter(wake => wake.key === `start-line-${firstId}`)).toHaveLength(1);
    expect(wakes.find(wake => wake.key === `start-line-${firstId}`)).toMatchObject({ ferret: lead.value });
    expect(wakes.find(wake => wake.key === `start-line-${firstId}`)?.text).toContain(
      `${firstName} started after waiting`,
    );
    await host.runJob(START_QUEUE_JOB);
    // The second one starts too; each lead message is sent once and never again by a later look.
    expect(wakes.filter(wake => wake.key === `start-line-${secondId}`)).toHaveLength(1);
    await host.runJob(START_QUEUE_JOB);
    expect(wakes.map(wake => wake.key).sort()).toEqual([`start-line-${firstId}`, `start-line-${secondId}`].sort());
  } finally {
    await host.stop();
  }
});

test('a helper stopped while it waits is never started, its lead is told once, and nobody is told it started', async () => {
  const wakes: { ferret: string; key: string; text: string }[] = [];
  const delivery: WakeDelivery = {
    wake: async (ferret, request) => {
      wakes.push({ ferret, key: request.key, text: request.text });
      return { kind: 'accepted', sendId: request.key, state: 'delivered' };
    },
    pendingFor: async () => ({ pending: 'none' }),
  };
  const heldFerrets: typeof ferrets = {
    ...ferrets,
    build: ctx =>
      ferrets.build!({
        ...ctx,
        kernel: {
          ...ctx.kernel,
          loop: {
            ...ctx.kernel.loop!,
            machineHold: () => ({ reason: 'memory', holdStarts: true, shedOptional: true }),
          },
        },
      }),
  };
  const runner = new FakeRunner();
  const host = await testHost({
    everyDirectory: true,
    plugins: [
      heldFerrets,
      implementDaemon(
        definePlugin({ ...fakePlugin('claude-code'), hooks: { takes: [{ hook: Harnesses, key: 'claude-code' }] } }),
        { build: () => ({ hooks: { 'harnesses:claude-code': new FakeHarness() } }) },
      ),
      implementDaemon(
        definePlugin({ ...fakePlugin('terminals'), hooks: { takes: [{ hook: Runners, key: 'tmux' }] } }),
        { build: () => ({ hooks: { 'runners:tmux': runner } }) },
      ),
      implementDaemon(definePlugin({ ...fakePlugin('packs'), hooks: { takes: [{ hook: StartDecide }] } }), {
        build: () => ({ hooks: { 'start.decide': async (_input: StartDecideInput) => ({ allow: true }) as never } }),
      }),
      implementDaemon(
        definePlugin({ ...fakePlugin('mailbox'), hooks: { takes: [{ hook: FerretWake, key: FERRET_WAKE_KEY }] } }),
        { build: () => ({ hooks: { [`ferrets.wake:${FERRET_WAKE_KEY}`]: delivery } }) },
      ),
      implementDaemon(definePlugin({ ...fakePlugin('loops'), needs: { ferrets: FerretsPort } }), { build: () => ({}) }),
    ],
    gate: new StandInAdmission(() => ownerStanding()),
    fakes: { gate: new FakeGate(), vault: new FakeVault(), asks: new StubAsksV2() },
  });
  try {
    const port = host.provided(FerretsPort, 'loops');
    const lead = await port.start({ folder: '/work/lead', by: 'owner' }, PERSON_ORIGIN);
    if (!lead.ok) throw new Error('the lead did not start');
    const waiting = await port.start(
      { folder: '/work/helper', by: 'ferret' as const, parent: lead.value, prompt: 'do it' },
      AGENT_ORIGIN,
    );
    if (!waiting.ok) throw new Error('a helper was refused instead of waiting');
    await host.runJob(START_QUEUE_JOB);
    const stopped = await host.request('POST', `/v1/ferrets/${waiting.value}/stop`, {
      query: { how: 'now' },
      body: { reason: 'not needed' },
    });
    expect(stopped.status, stopped.body).toBeLessThan(300);
    await Bun.sleep(50);
    await host.runJob(START_QUEUE_JOB);
    expect(runner.starts).toBe(1);
    const told = wakes.filter(wake => wake.key === `start-line-${waiting.value}`);
    expect(told).toHaveLength(1);
    expect(told[0]?.ferret).toBe(lead.value);
    expect(told[0]?.text).toMatch(/never started: it was cancelled after waiting/u);
    expect(told[0]?.text).not.toContain('started after waiting');
  } finally {
    await host.stop();
  }
});
