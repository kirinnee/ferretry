import { PERSON_ORIGIN } from '../../../../contract/index.ts';
import type { Instant } from '@ferretry/std';
import { expect, test } from 'bun:test';
import type { LimitsFile } from '../../../../contract/index.ts';
import { ferretsPort } from '../../../../daemon/lib/ferrets/port.ts';
import { additivesFixture } from './additives-fixture.ts';
import { createCauseLedger } from '../../../../daemon/lib/ferrets/causes.ts';
import { memoryCauses } from '../../../support/daemon/memory-cause-store.ts';
import { T0 } from '../../../../contract/testing/index.ts';

test('the conversation a ferret is bound to is read through the port, as a move reads it, and a ferret it does not know answers nothing', async () => {
  const f = additivesFixture();
  const port = ferretsPort(f.service, 'warden');
  const read = await port.boundConversation?.(f.id);
  expect(read).toBeDefined();
  expect(Object.keys(read ?? {}).sort()).toEqual(['id', 'present']);
  expect(await port.boundConversation?.('f-unknown' as typeof f.id)).toBeUndefined();
});

test('launch facts are a fresh session read through the port, never the registry summary', async () => {
  let model = 'pane-model';
  const f = additivesFixture({ session: { launchFacts: async () => ({ model, effort: 'high' }) } as never });
  const port = ferretsPort(f.service, 'warden');
  expect(await port.launchFacts(f.id)).toEqual({ model: 'pane-model', effort: 'high' });
  model = 'pane-model[1m]';
  expect(await port.launchFacts(f.id)).toEqual({ model: 'pane-model[1m]', effort: 'high' });
  const unbound = additivesFixture();
  expect(await ferretsPort(unbound.service, 'warden').launchFacts(unbound.id)).toBeUndefined();
});

test('endedBetweenTurns says yes only for a ferret whose last reported state was between turns; every doubt is unknown', async () => {
  let from: string | undefined = 'awaiting_user';
  let throws = false;
  const f = additivesFixture({
    session: {
      exitedFrom: async () => {
        if (throws) throw new Error('the journal could not be read');
        return from;
      },
    } as never,
  });
  const port = ferretsPort(f.service, 'warden');

  expect(await port.endedBetweenTurns!(f.id)).toBe(true);
  from = 'tool_running';
  expect(await port.endedBetweenTurns!(f.id)).toBe(false);
  from = undefined;
  expect(await port.endedBetweenTurns!(f.id)).toBeUndefined();
  throws = true;
  expect(await port.endedBetweenTurns!(f.id)).toBeUndefined();
  const unbound = additivesFixture();
  expect(await ferretsPort(unbound.service, 'warden').endedBetweenTurns!(unbound.id)).toBeUndefined();
});

test('endedBetweenTurns is false for a ferret holding an OPEN declared wait: its journal says awaiting_user, but it waits on something a restart may have killed', async () => {
  const f = additivesFixture({ session: { exitedFrom: async () => 'awaiting_user' } as never });
  const port = ferretsPort(f.service, 'warden');
  const at = (offsetMs: number): Instant => new Date(Date.parse(f.ports.now()) + offsetMs).toISOString() as Instant;
  const since = at(-60_000);
  // no wait: finished, as before
  expect(await port.endedBetweenTurns!(f.id)).toBe(true);
  // open: its deadline is ahead, or it named none
  f.registry.putWaiting(f.id, { since, until: at(3_600_000) });
  expect(await port.endedBetweenTurns!(f.id)).toBe(false);
  f.registry.putWaiting(f.id, { since, condition: 'a peer' });
  expect(await port.endedBetweenTurns!(f.id)).toBe(false);
  // over: the deadline has passed, the turn was finished
  f.registry.putWaiting(f.id, { since, until: at(-1_000) });
  expect(await port.endedBetweenTurns!(f.id)).toBe(true);
  // cleared again
  f.registry.putWaiting(f.id, undefined);
  expect(await port.endedBetweenTurns!(f.id)).toBe(true);
});

test("endedBetweenTurns is false when the declared wait cannot be read: no read is today's text", async () => {
  const f = additivesFixture({ session: { exitedFrom: async () => 'awaiting_user' } as never });
  const port = ferretsPort(f.service, 'warden');
  Object.assign(f.registry, {
    waitingOf: () => {
      throw new Error('the registry could not be read');
    },
  });
  expect(await port.endedBetweenTurns!(f.id)).toBe(false);
});

test('lastResumedAt is the time of the latest resume line the session files serve; every doubt is unknown', async () => {
  let at: string | undefined = '2026-12-25T01:00:00.000Z';
  let throws = false;
  const f = additivesFixture({
    session: {
      resumedAt: async () => {
        if (throws) throw new Error('the journal could not be read');
        return at;
      },
    } as never,
  });
  const port = ferretsPort(f.service, 'warden');

  expect(await port.lastResumedAt!(f.id)).toBe('2026-12-25T01:00:00.000Z');
  at = undefined;
  expect(await port.lastResumedAt!(f.id)).toBeUndefined();
  throws = true;
  expect(await port.lastResumedAt!(f.id)).toBeUndefined();
  const unbound = additivesFixture();
  expect(await ferretsPort(unbound.service, 'warden').lastResumedAt!(unbound.id)).toBeUndefined();
});

test('through the port, a live ferret keeps its pane and runtime even when a plugin passes the move’s options anyway', async () => {
  const f = additivesFixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const before = (await f.service.handle(f.id))!;
  const port = ferretsPort(f.service, 'board');
  // A plugin that builds or spreads the options at runtime gets past the types; the port drops what is not its own.
  const sneaky = {
    origin: PERSON_ORIGIN,
    replaceLiveTerminal: true,
    target: { runtime: 'codex-two', harness: 'codex' },
  };
  const answer = await (port.resume as unknown as (...args: unknown[]) => Promise<{ ok: boolean; error?: unknown }>)(
    f.id,
    undefined,
    sneaky,
  );
  // Only the Warden replaces a live pane: for any other consumer it is a refusal, and nothing is resumed.
  expect(answer).toEqual({ ok: false, error: { code: 'refused', reason: 'only the Warden replaces a live pane' } });
  expect(await f.service.handle(f.id)).toBe(before);
  expect(await f.runner.alive(before)).toBe(true);
  expect(f.runner.starts).toBe(1);
  expect(f.registry.get(f.id)?.runtime).toBeUndefined();
  expect(f.registry.get(f.id)?.harness).toBe('claude-code');
});

test('KCB-F effectiveLimits answers limits.yaml as in effect, read fresh', async () => {
  let file: LimitsFile = { enabled: true, perFerret: { memoryMax: '512M' } };
  let reads = 0;
  const f = additivesFixture({
    limits: () => {
      reads += 1;
      return file;
    },
  });
  const port = ferretsPort(f.service, 'terminals');

  expect(await port.effectiveLimits!()).toEqual({ enabled: true, perFerret: { memoryMax: '512M' } });
  file = { enabled: false };
  expect(await port.effectiveLimits!()).toEqual({ enabled: false });
  expect(reads).toBe(2);

  // No limits port bound (or nothing answered): the empty file, so the defaults.
  expect(await ferretsPort(additivesFixture().service, 'terminals').effectiveLimits!()).toEqual({});
  expect(
    await ferretsPort(additivesFixture({ limits: () => undefined }).service, 'terminals').effectiveLimits!(),
  ).toEqual({});
});

test('through the port, automatic still reaches a stopped ferret’s resume, and the service’s other methods are bound', async () => {
  const f = additivesFixture();
  const port = ferretsPort(f.service, 'board');
  expect((await port.resume(f.id, undefined, { origin: PERSON_ORIGIN, automatic: true })).ok).toBe(true);
  expect(f.history.at(-1)).toMatchObject({ type: 'session.resumed', data: { automatic: true } });
  expect((await port.get(f.id))?.id).toBe(f.id);
});

test('M3 through the port, the callbacks a resume may carry reach the service, and nothing else does', async () => {
  const seen: unknown[] = [];
  const port = ferretsPort(
    {
      resume: async (_ferret: unknown, _message: unknown, options: unknown) => {
        seen.push(options);
        return { ok: true, value: 'f1' };
      },
    } as never,
    'board',
  );
  const decided = () => undefined;
  const onCarried = () => undefined;

  await (port.resume as unknown as (...args: unknown[]) => Promise<unknown>)('f1', 'hi', {
    origin: PERSON_ORIGIN,
    decided,
    onCarried,
    confirmRestore: () => undefined,
  });
  await port.resume('f1' as never, 'hi', { origin: PERSON_ORIGIN });

  expect(seen).toEqual([
    { origin: PERSON_ORIGIN, causeActor: { kind: 'plugin', id: 'board' }, decided, onCarried },
    { origin: PERSON_ORIGIN, causeActor: { kind: 'plugin', id: 'board' } },
  ]);
});

test('through the port, stop’s 4th cause argument is ignored: a plugin cannot stamp an end cause', async () => {
  const f = additivesFixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const port = ferretsPort(f.service, 'board') as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  await port.stop!(f.id, 'now', 'x', { kind: 'completed' });
  expect(f.registry.get(f.id)?.state).toBe('stopped');
  expect(f.registry.get(f.id)?.cause).toEqual({ kind: 'stopped' });
});

test('through the port, the service’s own members are not there: revokeToken, releaseLive, launch, tokens, rename', () => {
  const f = additivesFixture();
  const port = ferretsPort(f.service, 'board') as unknown as Record<string, unknown>;
  for (const name of ['revokeToken', 'releaseLive', 'retarget', 'launch', 'tokens', 'ports', 'rename', 'turnObserved'])
    expect(port[name]).toBeUndefined();
  // Exactly the FerretsApi members the service implements are there.
  expect(Object.keys(port).sort()).toEqual(
    [
      'adoptTitle',
      'agentControl',
      'attach',
      'backgroundJobs',
      'moveRefusal',
      'stopBackgroundJobs',
      'moveKeep',
      'bootId',
      'boundConversation',
      'causes',
      'children',
      'compactAt',
      'effectiveLimits',
      'endedBetweenTurns',
      'exclusive',
      'get',
      'handle',
      'harness',
      'harnessFacts',
      'harnessInstall',
      'harnessRuntime',
      'harnesses',
      'importConversation',
      'historySources',
      'lastResumedAt',
      'lastSnapshot',
      'launchDrift',
      'launchFacts',
      'list',
      'managedWorktrees',
      'markLoginEnded',
      'markLoginRestored',
      'markStalled',
      'mayTouch',
      'move',
      'prompt',
      'reading',
      'relocateWorktrees',
      'repointRuntime',
      'rereadHarnessInstall',
      'reservationOf',
      'reservationsWith',
      'reserve',
      'resolve',
      'resume',
      'rosterComplete',
      'runtimeRecords',
      'setCompactAt',
      'sitrep',
      'start',
      'stop',
      'summary',
      'systemCallsign',
      'turnUsage',
      'turns',
      'workBranch',
      'workFolder',
    ].sort(),
  );
});

test('resolve answers an id or a callsign (any case, with the composer’s colon) with the one ferret it names', async () => {
  const f = additivesFixture();
  const port = ferretsPort(f.service, 'conversation');
  const name = f.registry.get(f.id)!.name;

  expect(await port.resolve(f.id)).toEqual({ kind: 'ferret', id: f.id });
  expect(await port.resolve(name)).toEqual({ kind: 'ferret', id: f.id });
  expect(await port.resolve(`:${name.toUpperCase()}`)).toEqual({ kind: 'ferret', id: f.id });
  expect(await port.resolve('nobody-has-this-name')).toEqual({ kind: 'unknown' });
});

test('historySources lists each harness that answered (an empty answer too), and a harness that throws is left out', async () => {
  const f = additivesFixture();
  const files = { entries: async () => [], stat: async () => undefined, read: async () => undefined };
  const source = { kind: 'computer', label: 'owner', files } as const;
  const harnesses: Record<string, unknown> = {
    'claude-code': { historySources: async () => [source] },
    gone: { historySources: async () => Promise.reject(new Error('gone')) },
    codex: { historySources: async () => [] },
    plain: {},
  };
  (f.service as unknown as { ports: Record<string, unknown> }).ports = {
    ...(f.service as unknown as { ports: Record<string, unknown> }).ports,
    harnessKeys: () => Object.keys(harnesses),
    harness: (key: string) => harnesses[key],
  };
  const port = ferretsPort(f.service, 'conversation');
  expect(await port.historySources?.()).toEqual([
    { harness: 'claude-code', sources: [source] },
    { harness: 'codex', sources: [] },
  ]);
});

test('only Conversation can import a transcript, and only id/source are forwarded in a fresh request', async () => {
  const seen: { harness: string; input: unknown }[] = [];
  const service = {
    importConversation: async (harness: string, input: unknown) => {
      seen.push({ harness, input });
      return { ok: true, value: undefined };
    },
  };
  const denied = ferretsPort(service as never, 'board').importConversation;
  if (denied === undefined) throw new Error('the import boundary is missing');
  await expect(denied('claude-code', { id: 'c1', source: 'projects/p/c1.jsonl' })).rejects.toThrow(
    'only the Conversation plugin',
  );
  expect(seen).toEqual([]);
  const allowed = ferretsPort(service as never, 'conversation').importConversation;
  if (allowed === undefined) throw new Error('the import boundary is missing');
  const request = { id: 'c1', source: 'projects/p/c1.jsonl', credential: 'must-not-be-forwarded' };
  expect(await allowed('claude-code', request)).toEqual({ ok: true, value: undefined });
  expect(seen).toEqual([{ harness: 'claude-code', input: { id: 'c1', source: 'projects/p/c1.jsonl' } }]);
  expect(seen[0]?.input).not.toBe(request);
});

test('a shared copy delegates to its harness and reports unavailable, unsupported and failed imports without leaking an exception', async () => {
  const f = additivesFixture();
  const input = { id: 'c1', source: 'projects/p/c1.jsonl' };
  const seen: unknown[] = [];
  const harnesses: Record<string, unknown> = {
    'claude-code': {
      importConversation: async (request: unknown) => {
        seen.push(request);
        return { ok: true, value: undefined };
      },
    },
  };
  (f.service as unknown as { ports: Record<string, unknown> }).ports = {
    ...(f.service as unknown as { ports: Record<string, unknown> }).ports,
    harness: (key: string) => harnesses[key],
  };
  const copy = ferretsPort(f.service, 'conversation').importConversation;
  if (copy === undefined) throw new Error('the import boundary is missing');
  expect(await copy('codex', input)).toEqual({
    ok: false,
    error: { reason: 'The codex harness is off, so its conversation cannot be copied.' },
  });
  harnesses.codex = {};
  expect(await copy('codex', input)).toEqual({
    ok: false,
    error: { reason: 'The codex harness keeps no shared copy of a conversation.' },
  });
  harnesses.codex = {
    importConversation: async () => {
      throw new Error('private failure detail');
    },
  };
  expect(await copy('codex', input)).toEqual({
    ok: false,
    error: { reason: 'The conversation could not be copied.' },
  });
  harnesses.codex = { importConversation: async () => ({ ok: false, error: { reason: 'the transcript is absent' } }) };
  expect(await copy('codex', input)).toEqual({ ok: false, error: { reason: 'the transcript is absent' } });
  expect(await copy('claude-code', input)).toEqual({ ok: true, value: undefined });
  expect(seen).toEqual([input]);
});

test('rosterComplete never waits: false until the records have loaded whole, true only then; list never waits (r11 S11 round 8)', async () => {
  const f = additivesFixture();
  const ports = f.ports as { ready?: () => Promise<void>; wholeRoster?: () => boolean };
  const port = ferretsPort(f.service, 'conversation');
  // Unbound: nothing to wait for, nothing missing.
  expect(await port.rosterComplete?.()).toBe(true);

  // The registry is still loading (a flag the host flips once its load settles; `ready` is held and never consulted).
  let loaded = false;
  ports.ready = () => new Promise<void>(() => undefined);
  ports.wholeRoster = () => loaded;
  expect(await port.rosterComplete?.()).toBe(false);
  expect(await port.list()).toBeDefined();
  loaded = true;
  expect(await port.rosterComplete?.()).toBe(true);

  // A load that failed never flips it; a load that left a record unread answers false.
  loaded = false;
  ports.ready = async () => Promise.reject(new Error('the records could not be listed'));
  expect(await port.rosterComplete?.()).toBe(false);
});

test('through the port, causes and bootId answer what the cause ledger holds, and nothing without one', async () => {
  const f = additivesFixture();
  const port = ferretsPort(f.service, 'warden');
  // No ledger bound: it cannot be told, not "nothing was written"; and the host cannot say its boot id.
  expect(await port.causes!(f.id)).toEqual({ kind: 'unavailable' });
  expect(await port.bootId!()).toBeUndefined();

  f.ports.causes = createCauseLedger({
    store: memoryCauses().store,
    boot: { read: async () => 'boot-7' },
    now: () => T0,
  });
  const written = await f.ports.causes.write(f.id, 'start', { kind: 'owner' }, 'started for a test');

  expect(await port.causes!(f.id)).toEqual({
    kind: 'read',
    causes: [{ at: written.at, act: written.act, actor: written.actor, bootId: written.bootId }],
  });
  expect(JSON.stringify(await port.causes!(f.id))).not.toContain('started for a test');
  expect(written.bootId).toBe('boot-7');
  expect(await port.bootId!()).toBe('boot-7');
});

test('through the port, a conditional stop that names a launch is read strictly: a bad launch or confirm is refused and nothing is stopped', async () => {
  const f = additivesFixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const port = ferretsPort(f.service, 'warden') as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  for (const only of [{ launch: '' }, { launch: 7 }, { launch: 'x', confirm: 'yes' }])
    await expect(port.stop!(f.id, 'now', 'x', only)).rejects.toMatchObject({ status: 400 });
  expect(f.registry.get(f.id)?.state).toBe('working');
  // A well-formed one for another launch is refused 409 and still stops nothing.
  await expect(port.stop!(f.id, 'now', 'x', { launch: 'someone-else' })).rejects.toMatchObject({ status: 409 });
  expect(f.registry.get(f.id)?.state).toBe('working');
  // Without a confirm, for the launch it is in, it stops.
  await port.stop!(f.id, 'now', 'x', { launch: await f.service.handle(f.id) });
  expect(f.registry.get(f.id)?.state).toBe('stopped');
});

test('the two reservation reads are scoped to the CALLER’S principal, whatever the plugin passes, and are refused where no reservations are kept', async () => {
  const f = additivesFixture();
  const asked: unknown[][] = [];
  const gate = {
    reservationOf: async (...args: unknown[]) => (
      asked.push(['of', ...args]), { requestId: 'r', ferret: f.id, state: 'launched' }
    ),
    reservationsWith: async (...args: unknown[]) => (asked.push(['with', ...args]), []),
  };
  const port = ferretsPort(f.service, 'board', gate as never);

  expect(await port.reservationOf('work:F1:1')).toEqual({ requestId: 'r', ferret: f.id, state: 'launched' });
  expect(await port.reservationsWith('work:')).toEqual([]);
  expect(asked).toEqual([
    ['of', 'plugin:board', 'work:F1:1'],
    ['with', 'plugin:board', 'work:'],
  ]);

  const off = ferretsPort(f.service, 'board');
  await expect(off.reservationOf('work:F1:1')).rejects.toThrow('keeps no start reservations');
  await expect(off.reservationsWith('work:')).rejects.toThrow('keeps no start reservations');
});
