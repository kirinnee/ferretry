import { afterEach, describe, expect, test } from 'bun:test';
import { type AsksApiV2, AskIdSchema, AsksChangedV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, withOneOff } from '@ferretry/core-asks/contract/v2/testing';
import { FerretsChanged } from '@ferretry/core-ferrets/contract';
import { FakeGate, ferretStanding } from '@ferretry/core-gate/contract/testing';
import {
  type FerretId,
  jsonResponse,
  type OutputGuard,
  type TargetKind,
  WITHHELD_SENTENCE,
} from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon, route } from '@ferretry/kernel/manifest';
import { ferret, owner, standInAdmission, type TestHost, testHost } from '@ferretry/kernel/testing';
import {
  InputAnswersCursorFile,
  InputHoldsPort,
  InputTargets,
  OutputGuardPort,
  RedactionPort,
  ScriptRecordFile,
  VaultPort,
} from '../../../contract/index.ts';
import { FakeInputTarget } from '../../../contract/testing/index.ts';
import vault from '../../../daemon/index.ts';
import { type InputRequest, padInputValue } from '../../../daemon/lib/inputs/wire.ts';

const FERRET = 'mvv6b4qw-49d0158d' as FerretId;
const VALUE = 'typed-through-the-real-input-service';
const TERMINAL = { kind: 'terminal' as TargetKind, key: 'dev' };
const hosts: TestHost[] = [];
class AliasedTerminal extends FakeInputTarget {
  override async observe(...args: Parameters<FakeInputTarget['observe']>) {
    return { ...(await super.observe(...args)), names: ['dev', '%3'] };
  }
}
afterEach(async () => {
  for (const host of hosts.splice(0)) await host.stop();
});

async function setup(beforeRestore?: (host: TestHost) => void, wrap?: (asks: AsksApiV2) => AsksApiV2) {
  const target = new AliasedTerminal('terminal', 'dev');
  const built = Promise.withResolvers<void>();
  const send = Promise.withResolvers<void>();
  const fixture = definePlugin({
    // InputTargets admits only terminals and browsers as takers, so the fixture stands in for Terminals.
    id: 'terminals',
    title: 'Input test',
    version: '1.0.0',
    api: 5,
    core: false,
    kinds: [],
    hooks: { takes: [{ hook: InputTargets, key: 'terminal' }] },
    actions: {
      routes: [
        route('GET /v1/input-test/read', {
          minimum: 'operator',
          caller: 'any',
          guard: 'secrets',
          audit: { skip: 'a test read' },
        }),
      ],
    },
  });
  const terminals = implementDaemon(fixture, {
    build: () => ({
      hooks: { 'input.targets:terminal': target },
      routes: {
        'GET /v1/input-test/read': async () => {
          const response = jsonResponse({ text: 'the screen before typing' });
          built.resolve();
          await send.promise;
          return response;
        },
      },
    }),
  });
  let guard: OutputGuard;
  const admission = standInAdmission(() => owner());
  const store = new StubAsksV2Store();
  const asks = wrap === undefined ? store.view('vault') : wrap(store.view('vault'));
  const gate = new FakeGate();
  const host = await testHost({
    plugins: [vault, terminals],
    fakes: { asks, gate },
    gate: {
      ...admission,
      admit: input =>
        input.table === 'tool'
          ? { outcome: 'admitted', actor: 'ferret', standing: ferretStanding(FERRET) }
          : admission.admit(input),
    },
    outputGuard: {
      stamp: targets => guard.stamp(targets),
      stillShowable: stamp => guard.stillShowable(stamp),
    },
  });
  hosts.push(host);
  guard = host.provided(OutputGuardPort);
  beforeRestore?.(host);
  await host.runJob('inputs-restore');
  const api = host.provided(VaultPort);
  const raised = await api.raiseInput(FERRET, {
    target: { kind: 'terminal', key: 'dev' },
    prompt: 'Password',
    sensitivity: 'secret',
    submit: 'agent',
  });
  if (!raised.ok) throw new Error(raised.error);
  const id = raised.value;
  const listed = await host.request('GET', `/v1/ferrets/${FERRET}/input-requests`);
  expect(listed.status).toBe(200);
  const [request] = listed.json<{ requests: InputRequest[] }>().requests;
  if (request === undefined) throw new Error('expected an input card');
  const deliver = async () =>
    await host.request('POST', `/v1/ferrets/${FERRET}/input-requests/${id}/deliver`, {
      body: {
        deliveryId: crypto.randomUUID(),
        observedDigest: request.observedDigest,
        padded: padInputValue(VALUE),
        submit: false,
      },
    });
  return { host, api, id, request, target, deliver, built, send, guard, asks, store, gate };
}

/** What an older build made beside an input card: a small agenda (and its topic) that says the same again. */
const oldTwin = async (store: StubAsksV2Store, id: string) =>
  await withOneOff(store.view('vault')).oneOff?.({
    key: `vault.input:${id}`,
    title: 'The same again',
    premise: 'p',
    after: 'a',
  });

describe('the composed Vault input half', () => {
  test('restore reports a damaged page-script record while ordinary input remains available', async () => {
    const { host, api, id } = await setup(host => host.state('vault').plant(ScriptRecordFile, 'damaged'));
    expect(
      host.logs.some(entry => entry.level === 'warn' && entry.message.includes('page-script record cannot be read')),
    ).toBe(true);
    expect(await api.inputState(id)).toBe('pending');
  });

  test('with Accounts off, a sealed-copy raise refuses without replacing the pending typed input', async () => {
    const { api, id, target } = await setup();
    const raised = await api.raiseInput(FERRET, {
      target: { kind: 'terminal', key: 'dev' },
      prompt: 'Paste the saved copy',
      sensitivity: 'secret',
      submit: 'agent',
      source: { kind: 'sealed', name: 'missing-copy' },
    });
    expect(raised.ok).toBe(false);
    expect(await api.inputState(id)).toBe('pending');
    expect(target.live.writes()).toBe(0);
  });

  test('no lock after an answer: the ferret reads the terminal at once, under every alias, and a restart changes nothing', async () => {
    const { host, deliver } = await setup();
    expect((await deliver()).status).toBe(200);
    const alias = { ...TERMINAL, key: '%3' };
    const holds = host.provided(InputHoldsPort);
    for (const act of ['read', 'wait', 'stream'] as const) {
      expect(holds.decide(TERMINAL, act, 'ferret')).toBe('allow');
      expect(holds.decide(alias, act, 'ferret')).toBe('allow');
    }
    expect(holds.decide(TERMINAL, 'read', 'owner-tools')).toBe('allow');
    const quarantines = await host.request('GET', `/v1/ferrets/${FERRET}/input-quarantines`);
    expect(quarantines.status).toBe(404);
    const restarted = await host.restart();
    hosts.push(restarted);
    await restarted.runJob('inputs-restore');
    expect(restarted.provided(InputHoldsPort).decide(alias, 'read', 'ferret')).toBe('allow');
    expect(restarted.provided(InputHoldsPort).decide(TERMINAL, 'read', 'ferret')).toBe('allow');
  });
  test('I53 owner-dismissed asks cancel the current pending input and prevent any later delivery', async () => {
    const { host, store, gate, api, id, request, target, deliver } = await setup();
    const ask = AskIdSchema.parse(request.agendaItemId);
    // A wake-up with nothing dismissed cannot withdraw it.
    host.emit(AsksChangedV2, { ask });
    await host.settle();
    expect(await api.inputState(id)).toBe('pending');
    await store.view('agenda').answer(ask, { effect: 'dismiss' }, { requestId: 'owner-dismiss-1', by: 'host' });
    host.emit(AsksChangedV2, { ask });
    await host.settle();
    expect(await api.inputState(id)).toBe('cancelled');
    expect((await deliver()).status).toBe(410);
    expect(target.live.writes()).toBe(0);
    // The same dismissal read again (a second wake-up) ends nothing twice.
    host.emit(AsksChangedV2, { ask });
    await host.settle();
    expect(gate.audits.filter(event => event.event === 'input.cancelled')).toHaveLength(1);
  });
  test('an owner dismissal whose wake-up was missed is read by the next sweep, once', async () => {
    const { host, store, gate, api, id, request, deliver } = await setup();
    const ask = AskIdSchema.parse(request.agendaItemId);
    await store.view('agenda').answer(ask, { effect: 'dismiss' }, { requestId: 'owner-dismiss-2', by: 'host' });
    // No wake-up reached Vault: the answers feed, read from its durable cursor, ends the request.
    expect(await api.inputState(id)).toBe('pending');
    await host.runJob('inputs-sweep');
    expect(await api.inputState(id)).toBe('cancelled');
    await host.runJob('inputs-sweep');
    expect(gate.audits.filter(event => event.event === 'input.cancelled')).toHaveLength(1);
    expect((await deliver()).status).toBe(410);
  });
  test('an owner dismissal that landed while Vault was off leaves no request to type into after a restart', async () => {
    const { host, store, id, request } = await setup();
    const ask = AskIdSchema.parse(request.agendaItemId);
    await store.view('agenda').answer(ask, { effect: 'dismiss' }, { requestId: 'owner-dismiss-3', by: 'host' });
    const restarted = await host.restart();
    hosts.push(restarted);
    // A startup reconciliation write can wake the feed before the producer's history has restored its pending requests.
    restarted.emit(AsksChangedV2, { ask });
    await restarted.settle();
    await restarted.runJob('inputs-restore');
    await restarted.settle();
    expect(await restarted.provided(VaultPort).inputState(id)).not.toBe('pending');
    const listed = await restarted.request('GET', `/v1/ferrets/${FERRET}/input-requests`);
    expect(listed.json<{ requests: InputRequest[] }>().requests).toEqual([]);
  });
  test('a restart closes the card and the small agenda of a request that ran out of time while the daemon was down, and finishes a close a crash stopped', async () => {
    const { host, store, id, request, api } = await setup(undefined, withOneOff);
    const view = store.view('vault');
    await oldTwin(store, id);
    const card = AskIdSchema.parse(request.agendaItemId);
    const open = async (key: string) => (await view.find({ key, state: ['open'], limit: 1 })).rows[0];
    expect(await open(`vault.input:${id}`)).toBeDefined();
    expect(await open(`oneoff:vault.input:${id}`)).toBeDefined();
    // the daemon is down for longer than the request lives
    await host.clock.advance(11 * 60 * 1000);
    const restarted = await host.restart();
    hosts.push(restarted);
    await restarted.runJob('inputs-restore');
    await restarted.settle();
    expect(await restarted.provided(VaultPort).inputState(id)).not.toBe('pending');
    expect(await open(`vault.input:${id}`)).toBeUndefined();
    expect(await open(`oneoff:vault.input:${id}`)).toBeUndefined();
    expect((await view.show(card))?.state).not.toBe('open');
    expect(api).toBeDefined();
  });
  test('a restart finishes the agenda close of a producer-ended request whose card close committed first', async () => {
    let interrupt = true;
    const { host, store, id } = await setup(undefined, real =>
      withOneOff(
        new Proxy(real, {
          get: (target, name) => {
            if (name === 'close')
              return async (...args: Parameters<AsksApiV2['close']>) => {
                if (interrupt && (await target.show(args[0]))?.raiseKey?.startsWith('oneoff:') === true)
                  throw new Error('agenda close interrupted');
                return await target.close(...args);
              };
            const value = Reflect.get(target, name);
            return typeof value === 'function' ? value.bind(target) : value;
          },
        }),
      ),
    );
    const view = store.view('vault');
    const open = async (key: string) => (await view.find({ key, state: ['open'], limit: 1 })).rows[0];
    await oldTwin(store, id);
    // The producer's durable state ends first. A crash interrupts its actual agenda close after its card close committed.
    expect((await host.request('POST', `/v1/ferrets/${FERRET}/input-requests/${id}/cancel`)).status).toBe(200);
    expect(await open(`vault.input:${id}`)).toBeUndefined();
    expect(await open(`oneoff:vault.input:${id}`)).toBeDefined();
    interrupt = false;
    const restarted = await host.restart();
    hosts.push(restarted);
    await restarted.runJob('inputs-restore');
    await restarted.settle();
    expect(await open(`oneoff:vault.input:${id}`)).toBeUndefined();
  });
  test('R10 the owner dismisses the input card: its one-off agenda closes with the request, with no restart', async () => {
    const { host, store, api, id, request } = await setup(undefined, withOneOff);
    const view = store.view('vault');
    await oldTwin(store, id);
    const open = async (key: string) => (await view.find({ key, state: ['open'], limit: 1 })).rows[0];
    const ask = AskIdSchema.parse(request.agendaItemId);
    expect(await open(`oneoff:vault.input:${id}`)).toBeDefined();
    await store.view('agenda').answer(ask, { effect: 'dismiss' }, { requestId: 'owner-dismiss', by: 'host' });
    host.emit(AsksChangedV2, { ask });
    await host.settle();
    await host.runJob('inputs-sweep');
    await host.settle();
    expect(await api.inputState(id)).toBe('cancelled');
    expect(await open(`vault.input:${id}`)).toBeUndefined();
    expect(await open(`oneoff:vault.input:${id}`)).toBeUndefined();
  });
  for (const end of ['cancelled by the owner', 'expired', 'delivered'] as const)
    test(`every other end closes the one-off agenda as well: a request ${end}`, async () => {
      const { host, store, api, id, deliver } = await setup(undefined, withOneOff);
      const view = store.view('vault');
      await oldTwin(store, id);
      const open = async (key: string) => (await view.find({ key, state: ['open'], limit: 1 })).rows[0];
      expect(await open(`oneoff:vault.input:${id}`)).toBeDefined();
      if (end === 'delivered') expect((await deliver()).status).toBe(200);
      else if (end === 'expired') {
        await host.clock.advance(11 * 60 * 1000);
        await host.runJob('inputs-sweep');
      } else expect((await host.request('POST', `/v1/ferrets/${FERRET}/input-requests/${id}/cancel`)).status).toBe(200);
      await host.settle();
      expect(await api.inputState(id)).toBe(
        end === 'expired' ? 'expired' : end === 'delivered' ? 'delivered' : 'cancelled',
      );
      expect(await open(`vault.input:${id}`)).toBeUndefined();
      expect(await open(`oneoff:vault.input:${id}`)).toBeUndefined();
    });
  test('an end whose one-off pass fails still ends the request, and the next sweep closes the agenda', async () => {
    let broken = true;
    const { host, store, api, id, request } = await setup(undefined, real =>
      withOneOff({
        ...real,
        registerSource: real.registerSource.bind(real),
        raise: real.raise.bind(real),
        show: real.show.bind(real),
        find: real.find.bind(real),
        answers: real.answers?.bind(real) as never,
        tell: real.tell?.bind(real) as never,
        oneOff: real.oneOff?.bind(real) as never,
        close: async (ask, close, meta) => {
          if (broken) throw new Error('asks is down');
          return await real.close(ask, close, meta);
        },
      }),
    );
    const view = store.view('vault');
    await oldTwin(store, id);
    const ask = AskIdSchema.parse(request.agendaItemId);
    await store.view('agenda').answer(ask, { effect: 'dismiss' }, { requestId: 'owner-dismiss-down', by: 'host' });
    host.emit(AsksChangedV2, { ask });
    await host.settle();
    expect(await api.inputState(id)).toBe('cancelled');
    expect((await view.find({ key: `oneoff:vault.input:${id}`, state: ['open'], limit: 1 })).rows).toHaveLength(1);
    broken = false;
    const restarted = await host.restart();
    hosts.push(restarted);
    await restarted.runJob('inputs-restore');
    await restarted.settle();
    expect((await view.find({ key: `oneoff:vault.input:${id}`, state: ['open'], limit: 1 })).rows).toHaveLength(0);
  });
  test('an end whose one-off pass fails is retried by the next inputs-sweep in the same process', async () => {
    let broken = true;
    const { host, store, api, id, request } = await setup(undefined, real =>
      withOneOff({
        ...real,
        registerSource: real.registerSource.bind(real),
        raise: real.raise.bind(real),
        show: real.show.bind(real),
        find: real.find.bind(real),
        answers: real.answers?.bind(real) as never,
        tell: real.tell?.bind(real) as never,
        oneOff: real.oneOff?.bind(real) as never,
        close: async (ask, close, meta) => {
          if (broken) throw new Error('asks is down');
          return await real.close(ask, close, meta);
        },
      }),
    );
    const view = store.view('vault');
    await oldTwin(store, id);
    const ask = AskIdSchema.parse(request.agendaItemId);
    await store.view('agenda').answer(ask, { effect: 'dismiss' }, { requestId: 'owner-dismiss-sweep', by: 'host' });
    host.emit(AsksChangedV2, { ask });
    await host.settle();
    expect(await api.inputState(id)).toBe('cancelled');
    expect((await view.find({ key: `oneoff:vault.input:${id}`, state: ['open'], limit: 1 })).rows).toHaveLength(1);
    broken = false;
    await host.runJob('inputs-sweep');
    expect((await view.find({ key: `oneoff:vault.input:${id}`, state: ['open'], limit: 1 })).rows).toHaveLength(0);
  });
  test("a restart inside the request's time leaves its card open, untouched, and leaves what an older build made beside it (an ordinary item); the next one writes nothing", async () => {
    const { host, store, id } = await setup(undefined, withOneOff);
    const view = store.view('vault');
    await oldTwin(store, id);
    const card = async () => {
      const [row] = (await view.find({ key: `vault.input:${id}`, state: ['open'], limit: 1 })).rows;
      return row === undefined ? undefined : await view.show(row.id);
    };
    const before = await card();
    expect(before).toBeDefined();
    const restarted = await host.restart();
    hosts.push(restarted);
    await restarted.runJob('inputs-restore');
    await restarted.settle();
    expect(await restarted.provided(VaultPort).inputState(id)).toBe('pending');
    expect(await card()).toEqual(before);
    expect((await view.find({ key: `oneoff:vault.input:${id}`, state: ['open'], limit: 1 })).rows).toHaveLength(1);
    const all = await view.find({ limit: 50 });
    const again = await restarted.restart();
    hosts.push(again);
    await again.runJob('inputs-restore');
    await again.settle();
    expect((await view.find({ limit: 50 })).rows).toEqual(all.rows);
  });
  test('a request restored just before it expires and expiring before the restart reconciles ends as expired, and the job finishes (the liveness read closes nothing)', async () => {
    let atListing: (() => Promise<void>) | undefined;
    // The restart sweep's first read of Asks is where time passes: the request is past its time by the time it is decided.
    const { host, store, id, api } = await setup(undefined, real =>
      withOneOff({
        ...real,
        registerSource: real.registerSource.bind(real),
        raise: real.raise.bind(real),
        close: real.close.bind(real),
        show: real.show.bind(real),
        answers: real.answers?.bind(real) as never,
        tell: real.tell?.bind(real) as never,
        oneOff: real.oneOff?.bind(real) as never,
        find: async query => {
          const run = query.keyPrefix === undefined ? undefined : atListing;
          atListing = query.keyPrefix === undefined ? atListing : undefined;
          await run?.();
          return await real.find(query);
        },
      }),
    );
    const view = store.view('vault');
    const open = async (key: string) => (await view.find({ key, state: ['open'], limit: 1 })).rows[0];
    await host.clock.advance(9 * 60 * 1000);
    const restarted = await host.restart();
    hosts.push(restarted);
    atListing = async () => void (await host.clock.advance(2 * 60 * 1000));
    await restarted.runJob('inputs-restore');
    await restarted.settle();
    expect(atListing).toBeUndefined();
    expect(await restarted.provided(VaultPort).inputState(id)).toBe('expired');
    expect(await open(`vault.input:${id}`)).toBeUndefined();
    expect(await open(`oneoff:vault.input:${id}`)).toBeUndefined();
    expect(api).toBeDefined();
  });
  test('an answers feed that cannot be read is said and never thrown: the job and the wake-up still finish', async () => {
    const { host, api, id } = await setup(undefined, real => ({
      ...real,
      registerSource: real.registerSource.bind(real),
      raise: real.raise.bind(real),
      close: real.close.bind(real),
      show: real.show.bind(real),
      find: real.find.bind(real),
      tell: real.tell?.bind(real) as never,
      answers: async () => {
        throw new Error('asks is down');
      },
    }));
    host.emit(AsksChangedV2, {});
    await host.settle();
    await host.runJob('inputs-sweep');
    expect(host.logs.filter(entry => entry.level === 'warn' && entry.message.includes('asks is down'))).not.toEqual([]);
    expect(await api.inputState(id)).toBe('pending');
  });
  test('a damaged cursor is said, and the request is left as it was', async () => {
    const { host, api, id } = await setup(before => before.state('vault').plant(InputAnswersCursorFile, '{broken'));
    await host.runJob('inputs-sweep');
    expect(host.logs.some(entry => entry.level === 'warn' && entry.message.includes('cursor is unreadable'))).toBe(
      true,
    );
    expect(await api.inputState(id)).toBe('pending');
  });
  test('an input card is never answered as an ask: the generic answer is refused and the request stays pending', async () => {
    const { store, api, id, request } = await setup();
    const ask = AskIdSchema.parse(request.agendaItemId);
    const owner = store.view('agenda');
    await expect(
      owner.answer(ask, { effect: 'approve' }, { requestId: 'approve-1', by: 'host' }),
    ).rejects.toMatchObject({
      code: 'source_refused',
    });
    await expect(
      owner.answer(ask, { effect: 'choose', choice: 'x' }, { requestId: 'choose-1', by: 'host' }),
    ).rejects.toMatchObject({
      code: 'source_refused',
    });
    expect((await store.view('vault').show(ask))?.state).toBe('open');
    expect(await api.inputState(id)).toBe('pending');
  });
  test('only the owner ends a request: a plugin or a lead cannot dismiss the input card', async () => {
    const { host, store, api, id, request } = await setup();
    const ask = AskIdSchema.parse(request.agendaItemId);
    store.leads.set(FERRET, 'a-lead');
    for (const who of ['plugin-a', 'a-lead', FERRET])
      await expect(
        store.view(who).answer(ask, { effect: 'dismiss' }, { requestId: `dismiss-${who}`, by: 'host' }),
      ).rejects.toMatchObject({ code: 'forbidden' });
    host.emit(AsksChangedV2, { ask });
    await host.settle();
    expect(await api.inputState(id)).toBe('pending');
  });
  test('no replay lock: the composed Vault refuses no read before restore completes (owner 2026-12-17)', async () => {
    const { host } = await setup(before => {
      const holds = before.provided(InputHoldsPort);
      expect(holds.decide(TERMINAL, 'read', 'ferret')).toBe('allow');
      expect(holds.decide({ kind: 'page' as TargetKind, key: 'login' }, 'read', 'ferret')).toBe('allow');
    });
    expect(host.provided(InputHoldsPort).decide(TERMINAL, 'read', 'ferret')).toBe('allow');
  });
  test('I102 S20 a value typed through an input is masked in a Redaction read afterwards', async () => {
    const { host, api, id, target, deliver } = await setup();
    expect((await deliver()).status).toBe(200);
    expect(target.live.writes()).toBe(1);
    expect(await api.inputState(id)).toBe('delivered');
    const redaction = host.provided(RedactionPort);
    await redaction.read(async scope => {
      expect(scope.text(`before ${VALUE} after`)).toBe('before [redacted:input A1] after');
      const wrapped = [VALUE.slice(0, 10), VALUE.slice(10)];
      expect(scope.lines(wrapped)).toEqual(wrapped.map(line => '*'.repeat(line.length)));
      expect(scope.cells({ columns: 10, rows: wrapped.map(line => [...line]) }).rows.map(row => row.join(''))).toEqual(
        wrapped.map(line => '*'.repeat(line.length)),
      );
      await Promise.resolve();
      expect(scope.text(VALUE)).not.toContain(VALUE);
    });
    expect([...host.state('vault').files.values()].join('')).not.toContain(VALUE);
  });

  for (const end of [{ state: 'stopped' }, { gone: true }] as const) {
    test(`I108 J-0055 the composed Vault drops a ${'gone' in end ? 'gone' : 'stopped'} ferret's delivered value before its TTL`, async () => {
      const { host, deliver } = await setup();
      host.emit(FerretsChanged, { ferret: FERRET, generation: 1, state: 'working' });
      await host.settle();
      expect((await deliver()).status).toBe(200);
      const redaction = host.provided(RedactionPort);
      const deliveredAt = host.clock.nowMs();
      await host.runJob('inputs-sweep');
      expect(await redaction.read(scope => scope.text(VALUE))).not.toContain(VALUE);

      host.emit(FerretsChanged, { ferret: FERRET, generation: 2, ...end });
      await host.settle();
      await host.runJob('inputs-sweep');
      expect(host.clock.nowMs()).toBe(deliveredAt);
      expect(await redaction.read(scope => scope.text(VALUE))).toBe(VALUE);
    });
  }

  test('I108 J-0055 missing or unreadable ferret state keeps masking until a known end', async () => {
    const { host, deliver } = await setup();
    expect((await deliver()).status).toBe(200);
    const redaction = host.provided(RedactionPort);
    // No lifecycle evidence, then a notification with no readable status: neither proves an end.
    await host.runJob('inputs-sweep');
    expect(await redaction.read(scope => scope.text(VALUE))).not.toContain(VALUE);
    host.emit(FerretsChanged, { ferret: FERRET, generation: 1 });
    await host.settle();
    await host.runJob('inputs-sweep');
    expect(await redaction.read(scope => scope.text(VALUE))).not.toContain(VALUE);
    for (const [index, state] of (['starting', 'working', 'idle'] as const).entries()) {
      host.emit(FerretsChanged, { ferret: FERRET, generation: index + 2, state });
      await host.settle();
      await host.runJob('inputs-sweep');
      expect(await redaction.read(scope => scope.text(VALUE))).not.toContain(VALUE);
    }
    host.emit(FerretsChanged, { ferret: FERRET, generation: 5 });
    await host.settle();
    await host.runJob('inputs-sweep');
    expect(await redaction.read(scope => scope.text(VALUE))).not.toContain(VALUE);
  });

  test('I74 an answer withholds no earlier guarded response: the read that was in flight still goes through', async () => {
    const { host, deliver, built, send, guard } = await setup();
    const earlier = host.request('GET', '/v1/input-test/read');
    await built.promise;
    const stamp = guard.stamp([TERMINAL]);
    expect((await deliver()).status).toBe(200);
    expect(guard.stillShowable(stamp)).toBe(true);
    expect(host.provided(InputHoldsPort).decide(TERMINAL, 'read', 'ferret')).toBe('allow');
    send.resolve();
    const answered = await earlier;
    expect(answered.status).toBe(200);
    expect(answered.body).not.toContain(WITHHELD_SENTENCE);
    expect((await host.request('GET', '/v1/input-test/read')).status).toBe(200);
  });

  test('I240 I44 the Vault facade refuses ferret cancellation before mutating its own pending input', async () => {
    const { host, api, id, request } = await setup();
    expect(id).toBe(request.id);
    expect(id).toMatch(/^[0-9a-f]{32}$/u);
    expect(await api.inputState(id)).toBe('pending');
    await expect(api.cancelInput('another-ferret' as FerretId, id)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(api.cancelInput(FERRET, id)).rejects.toMatchObject({ code: 'forbidden' });
    expect(await api.inputState(id)).toBe('pending');
    expect((await host.request('POST', `/v1/ferrets/${FERRET}/input-requests/${id}/cancel`)).status).toBe(200);
    expect(await api.inputState(id)).toBe('cancelled');
    expect(
      await host.tool('input_wait', { id: request.agendaItemId, timeoutMs: 100 }, { as: ferret(FERRET) }),
    ).toMatchObject({ data: { state: 'cancelled' } });
  });
});
