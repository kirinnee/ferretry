import { expect, test } from 'bun:test';
import type { AskRef, SourceKey } from '@ferretry/core-asks/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { askVerb, ASK_ROUTES } from '../../../../cli/src/lib/commands/ask.ts';
import { agendaContext } from '../../../../core/asks/daemon/adapters/agenda-context.ts';
import { asksPort } from '../../../../core/asks/daemon/adapters/asks-port.ts';
import { AgendaService } from '../../../../core/asks/daemon/lib/agenda/index.ts';
import { agendaRoutes } from '../../../../core/asks/daemon/lib/routes/agenda.ts';
import {
  FakeLedgerRepository,
  routeDispatcher,
  NO_HELD_REPLIES,
  human,
  jsonBody,
} from '../../../../core/asks/tests/unit/daemon/routes/support.ts';
import { CreateConfigSchema, SPEND_LEDGER } from '../../contract/index.ts';
import manifest from '../../manifest.ts';
import { paidCall, serialQueue } from '../../daemon/lib/paid-call.ts';
import { SpendLedger } from '../../daemon/lib/spend.ts';

function world() {
  const now = '2026-11-28T00:00:00Z';
  const root = (id: string) => ({
    id,
    origin: 'human' as 'human' | 'session',
    mode: 'interactive',
    updatedAt: now,
    live: true,
    parent: undefined as string | undefined,
  });
  const sessions = new Map([
    ['lead', root('lead')],
    ['other', root('other')],
    ['child', { ...root('child'), origin: 'session' as const, parent: 'lead' }],
    ['sibling', { ...root('sibling'), origin: 'session' as const, parent: 'other' }],
  ]);
  let failure: 'none' | 'registry' | 'provider' | 'board' | 'old-board' = 'none';
  const context = agendaContext(
    key =>
      key === 'ferrets' && failure !== 'provider'
        ? {
            has: async (id: string) => {
              if (failure === 'registry') throw new Error('registry offline');
              return sessions.has(id);
            },
            leadOf: async (id: string) => sessions.get(id)?.parent,
            addressOf: async (id: string) => id,
            get: async (id: string) => sessions.get(id),
            all: async () => [...sessions.keys()],
          }
        : 'unavailable',
    () => {},
  );
  const repos = new Map<string, FakeLedgerRepository>();
  const repo = (id: string) => {
    if (!repos.has(id)) repos.set(id, new FakeLedgerRepository());
    return repos.get(id)!;
  };
  const service = new AgendaService(
    {
      read: async id => {
        if (failure === 'board' || (failure === 'old-board' && id === 'lead')) throw new Error('board offline');
        return repos.get(id)?.read() ?? null;
      },
      transact: async (id, apply) => {
        if (failure === 'board' || (failure === 'old-board' && id === 'lead')) throw new Error('board offline');
        return repo(id).transact(id, apply);
      },
    },
    { now: () => now },
    context.sessions,
    { raised: async () => undefined },
    undefined,
    context.focus,
    context.subFerrets,
    context.cards,
    context.homes,
  );
  const folder = new MemoryStateFolder();
  // Only core Asks routes are mounted. Agenda and Board are absent.
  const dispatch = routeDispatcher(agendaRoutes(service, NO_HELD_REPLIES));
  const cli = async (args: string[], options = {}) => {
    let output = '';
    let error = '';
    const code = await askVerb({
      invocation: { args, options },
      world: {
        identity: { binary: 'fy' },
        io: {
          out: (text: string) => {
            output += text;
          },
          err: (text: string) => {
            error += text;
          },
        },
      },
      surfaces: { routes: new Map(Object.values(ASK_ROUTES).map(key => [key, {}])), titles: {} },
      client: (plugin: string) => ({
        call: async (key: string, input: { params?: Record<string, string>; body?: unknown } = {}) => {
          if (plugin === 'ferrets')
            return key === ASK_ROUTES.archived ? { count: 0, sessions: [] } : [...sessions.keys()].map(id => ({ id }));
          const [method, template] = key.split(' ');
          const path = template!.replace(/:(\w+)/gu, (_, name: string) => input.params![name]!);
          const response = await dispatch({ method, path, headers: human, body: JSON.stringify(input.body) });
          if (response.status !== 200) throw new Error(response.body);
          return jsonBody(response);
        },
      }),
    } as never);
    return { code, output, error };
  };
  const source = 'create-spend' as SourceKey;
  let submissions = 0;
  const restart = (interrupt?: 'before' | 'after', interruptSuccessor = false, interruptClose?: 'before' | 'after') => {
    const asks = asksPort(
      service,
      { ferrets: async () => [...repos.keys()] },
      () => ({ schema: { parse: (ref: unknown) => ref } }) as never,
    );
    if (interrupt !== undefined) {
      const standing = asks.standing;
      asks.standing = async draft => {
        if (interrupt === 'after') await standing(draft);
        throw new Error('interrupted recovery ask');
      };
    }
    if (interruptSuccessor) {
      const raise = asks.raise;
      asks.raise = async draft => {
        if (draft.entry.endsWith('-r2')) throw new Error('interrupted successor');
        return raise(draft);
      };
    }
    if (interruptClose !== undefined) {
      const close = asks.close;
      asks.close = async (...args) => {
        if (interruptClose === 'after') await close(...args);
        throw new Error('interrupted recovery retirement');
      };
    }
    const ledger = new SpendLedger(folder.port(manifest.data.state));
    const serial = serialQueue();
    return {
      asks,
      open: async () => (await asks.open({ source })).map(({ ferret, id }) => ({ ferret: ferret!, id })),
      call: (ferret = 'child', cost = 1_200_000) =>
        serial(() =>
          paidCall(
            {
              asks,
              ledger,
              now: () => new Date(now),
              config: () => ({ ...CreateConfigSchema.parse({}), timeZone: 'UTC' }),
            },
            {
              tool: 'generate_image',
              what: 'one picture',
              promptLabel: 'Prompt',
              ferret,
              request: 'abcdef0123456789',
              cost,
              model: 'flux-pro',
              prompt: 'a fox',
              label: 'picture',
              priced: 'table',
              provider: 'synthetic',
              cheaper: 'Use a cheaper model',
              run: async () => {
                submissions++;
                return { made: true };
              },
            },
          ),
        ),
    };
  };
  const approve = (ref: AskRef) =>
    service.answer(ref.ferret, ref.id, { kind: 'permission', decision: 'approve' }, { kind: 'human' });
  const lines = () => (folder.files.get(SPEND_LEDGER.path) ?? '').trim().split('\n').filter(Boolean);
  return {
    sessions,
    context,
    restart,
    approve,
    service,
    cli,
    lines,
    fail: (value: typeof failure) => {
      failure = value;
    },
    submissions: () => submissions,
  };
}

test.each(['reparented', 'stopped'] as const)(
  'a %s lead board keeps the original approval across restart',
  async change => {
    const w = world();
    const first = w.restart();
    expect((await first.call()).ok).toBe(false);
    const [ref] = await first.open();
    expect(ref?.ferret).toBe('lead');
    if (change === 'reparented') w.sessions.get('child')!.parent = 'other';
    else w.sessions.get('lead')!.live = false;
    expect(await w.context.homes.of('child')).toBe(change === 'reparented' ? 'other' : 'lead');
    expect((await w.approve(ref!)).ok).toBe(true);
    const second = w.restart();
    const results = await Promise.all([second.call(), second.call(), second.call()]);
    expect(results.filter(result => result.ok)).toHaveLength(1);
  },
);

test.each(['approve', 'cancel'] as const)(
  'removed successor home renews once; owner can %s across restart',
  async action => {
    const w = world();
    const first = w.restart();
    await first.call();
    const [prior] = await first.open();
    await first.asks.close(prior!, 'expired');
    await first.call();
    const [successor] = await first.open();
    w.sessions.delete('lead');
    expect(await w.context.homes.of('child')).toBe('other');
    const second = w.restart();
    const results = await Promise.all([second.call(), second.call(), second.call()]);
    expect(results.every(result => !result.ok && result.answer.text.includes('fresh ask'))).toBe(true);
    const open = await second.open();
    expect(open).toHaveLength(1);
    const fresh = open[0]!;
    expect(fresh.ferret).toBe('other');
    expect((await w.approve(successor!)).ok).toBe(false);
    expect(w.lines()).toHaveLength(0);
    if (action === 'approve') expect((await w.approve(fresh)).ok).toBe(true);
    else expect((await w.service.dismiss(fresh.ferret, fresh.id, { kind: 'human' })).ok).toBe(true);
    const third = w.restart();
    const retries = await Promise.all([third.call(), third.call(), third.call()]);
    expect(retries.filter(result => result.ok)).toHaveLength(action === 'approve' ? 1 : 0);
    expect(w.submissions()).toBe(action === 'approve' ? 1 : 0);
    expect(w.lines()).toHaveLength(action === 'approve' ? 1 : 0);
    if (action === 'cancel') expect(await third.open()).toEqual([]);
  },
);

test.each(['registry', 'provider', 'board'] as const)(
  'transient %s failure never renews or spends, then the original ask can be cancelled',
  async failure => {
    const w = world();
    const first = w.restart();
    await first.call();
    const [prior] = await first.open();
    await first.asks.close(prior!, 'expired');
    await first.call();
    const [successor] = await first.open();
    w.sessions.get('child')!.parent = 'other';
    w.fail(failure);
    const second = w.restart();
    const results = await Promise.all([second.call(), second.call(), second.call()]);
    expect(results.every(result => !result.ok)).toBe(true);
    expect(w.submissions()).toBe(0);
    expect(w.lines()).toHaveLength(0);
    w.fail('none');
    expect(await second.open()).toEqual([successor!]);
    expect((await w.service.dismiss(successor!.ferret, successor!.id, { kind: 'human' })).ok).toBe(true);
    expect((await w.restart().call()).ok).toBe(false);
    expect(await second.open()).toEqual([]);
    expect((await w.restart().call()).ok).toBe(false);
    expect(await second.open()).toEqual([]);
    expect(w.lines()).toHaveLength(0);
  },
);

test('siblings sharing the replacement home cannot spend on each others renewed approval', async () => {
  const w = world();
  const first = w.restart();
  await first.call();
  const [prior] = await first.open();
  await first.asks.close(prior!, 'expired');
  await first.call();
  w.sessions.delete('lead');
  const second = w.restart();
  await second.call();
  const [child] = await second.open();
  await second.call('sibling');
  const sibling = (await second.open()).find(ref => ref.id !== child!.id)!;
  expect(child!.ferret).toBe('other');
  expect(sibling.ferret).toBe('other');
  await w.approve(child!);
  const third = w.restart();
  expect((await third.call('sibling')).ok).toBe(false);
  expect((await third.call()).ok).toBe(true);
  expect(w.submissions()).toBe(1);
  await w.approve(sibling);
  expect((await third.call('sibling')).ok).toBe(true);
  expect(w.lines()).toHaveLength(2);
});

test.each(['dismiss', 'resolve', 'archive'] as const)(
  'an unreadable old home exposes one cancel-only recovery task; %s blocks late approval after restart',
  async action => {
    const w = world();
    const first = w.restart();
    await first.call();
    const [prior] = await first.open();
    await first.asks.close(prior!, 'expired');
    await first.call();
    const [original] = await first.open();
    w.sessions.get('child')!.parent = 'other';
    w.fail('old-board');
    const second = w.restart();
    const retries = await Promise.all([second.call(), second.call(), second.call()]);
    expect(retries.every(result => !result.ok && result.answer.text.includes('fy ask answer'))).toBe(true);
    const notices = await second.asks.open({ source: 'create-spend' as SourceKey });
    expect(notices).toHaveLength(1);
    const notice = notices[0]!;
    expect(notice).toMatchObject({ ferret: 'other', kind: 'task', subject: 'Paid call blocked — mark done to cancel' });
    const ref = { ferret: notice.ferret!, id: notice.id };
    expect(w.lines()).toHaveLength(0);
    expect(w.submissions()).toBe(0);
    if (action === 'resolve') expect((await w.service.resolve(ref.ferret, ref.id, { kind: 'human' })).ok).toBe(true);
    else await second.asks.ownerDismiss(ref);
    if (action === 'archive') {
      for (let i = 0; i < 100; i++) {
        const later = await second.asks.standing({
          source: 'create-spend' as SourceKey,
          entry: `later-${i}` as never,
          ref: {},
          ferret: 'sibling',
          raisedBy: { kind: 'daemon' },
          subject: 'Later notice',
          why: 'archive fixture',
        });
        await second.asks.ownerDismiss(later);
      }
      expect(await second.asks.get(ref)).toBeUndefined();
    }
    // The owner can cancel while the original board is still unreadable.
    expect((await w.restart().call()).ok).toBe(false);
    w.fail('none');
    expect((await w.approve(original!)).ok).toBe(true);
    const third = w.restart();
    await Promise.all([third.call(), third.call(), third.call()]);
    expect(w.submissions()).toBe(0);
    expect(w.lines()).toHaveLength(0);
  },
);

test('with Agenda and Board off, core fy ask lists the recovery task and the owner cancels it through core routes', async () => {
  const w = world();
  const first = w.restart();
  await first.call();
  const [prior] = await first.open();
  await first.asks.close(prior!, 'expired');
  await first.call();
  const [original] = await first.open();
  w.sessions.get('child')!.parent = 'other';
  w.fail('old-board');
  await w.restart().call();
  const [recovery] = await w.restart().open();
  const listed = await w.cli(['list']);
  expect(listed.output).toContain(`${recovery!.ferret}/${recovery!.id}`);
  expect(listed.output).toContain('Paid call blocked');
  const shown = await w.cli(['show', `${recovery!.ferret}/${recovery!.id}`]);
  expect(shown.output).toContain('cannot approve spending');
  const cancelled = await w.cli(['answer', `${recovery!.ferret}/${recovery!.id}`], { done: true });
  expect(cancelled.code).toBe(0);
  expect((await w.restart().call()).ok).toBe(false);
  w.fail('none');
  await w.approve(original!);
  await w.restart().call();
  expect(w.lines()).toHaveLength(0);
  expect(w.submissions()).toBe(0);
  expect(await w.restart().open()).toEqual([]);
});

test('owner cancellation also closes a journaled successor whose raise was interrupted', async () => {
  const w = world();
  const first = w.restart();
  await first.call();
  const [prior] = await first.open();
  await first.asks.close(prior!, 'expired');
  await first.call();
  const [original] = await first.open();
  w.sessions.get('child')!.parent = 'other';
  w.fail('old-board');
  await w.restart().call();
  const [recovery] = await w.restart().open();
  w.fail('none');
  await first.asks.close(original!, 'expired');
  expect((await w.restart(undefined, true).call()).ok).toBe(false);
  await w.cli(['answer', `${recovery!.ferret}/${recovery!.id}`], { done: true });
  const result = await w.restart().call();
  expect(!result.ok && result.answer.text).toContain('declined');
  expect(w.submissions()).toBe(0);
  expect(w.lines()).toHaveLength(0);
});

test.each(['before', 'after'] as const)(
  'interruption %s retiring recovery never leaves a cancel action open after spending',
  async interrupt => {
    const w = world();
    const first = w.restart();
    await first.call();
    const [original] = await first.open();
    w.sessions.get('child')!.parent = 'other';
    w.fail('old-board');
    await w.restart().call();
    const [recovery] = await w.restart().open();
    w.fail('none');
    await w.approve(original!);
    expect((await w.restart(undefined, false, interrupt).call()).ok).toBe(false);
    expect(w.submissions()).toBe(0);
    expect(w.lines()).toHaveLength(0);
    if (interrupt === 'before') await w.cli(['answer', `${recovery!.ferret}/${recovery!.id}`], { done: true });
    const result = await w.restart().call();
    expect(result.ok).toBe(interrupt === 'after');
    expect(w.lines()).toHaveLength(interrupt === 'after' ? 1 : 0);
    expect(await w.restart().open()).not.toContainEqual(recovery);
  },
);

test.each(['none', 'before', 'after'] as const)(
  'recovery interruption %s never loses cancellation or grants permission',
  async interrupt => {
    const w = world();
    const first = w.restart();
    await first.call();
    const [original] = await first.open();
    w.sessions.get('child')!.parent = 'other';
    w.fail('old-board');
    await w.restart(interrupt === 'none' ? undefined : interrupt).call();
    expect(await w.restart().open()).toHaveLength(interrupt === 'before' ? 0 : 1);
    expect(w.submissions()).toBe(0);
    w.fail('none');
    await w.approve(original!);
    const second = w.restart();
    const results = await Promise.all([second.call(), second.call(), second.call()]);
    expect(results.filter(result => result.ok)).toHaveLength(1);
    expect(w.submissions()).toBe(1);
    expect(w.lines()).toHaveLength(1);
    const remaining = await second.asks.open({ source: 'create-spend' as SourceKey });
    expect(remaining.every(ask => ask.kind === 'permission')).toBe(true);
  },
);

test('PROBE A: one whole-board blip on the single home, owner then approves original -> should spend once', async () => {
  const w = world();
  const first = w.restart();
  expect((await first.call()).ok).toBe(false);
  const [original] = await first.open();
  expect(original!.ferret).toBe('lead');
  w.fail('board');
  expect((await w.restart().call()).ok).toBe(false);
  w.fail('none');
  expect((await w.approve(original!)).ok).toBe(true);
  const r = w.restart();
  const results = await Promise.all([r.call(), r.call(), r.call()]);
  expect(results.filter(result => result.ok)).toHaveLength(1);
  expect(w.submissions()).toBe(1);
});

test('PROBE B: one registry blip on the single home, owner approves -> should spend once', async () => {
  const w = world();
  const first = w.restart();
  await first.call();
  const [original] = await first.open();
  w.fail('registry');
  expect((await w.restart().call()).ok).toBe(false);
  w.fail('none');
  expect((await w.approve(original!)).ok).toBe(true);
  const r = w.restart();
  const results = await Promise.all([r.call(), r.call(), r.call()]);
  expect(results.filter(result => result.ok)).toHaveLength(1);
  expect(w.submissions()).toBe(1);
});

test('PROBE C: a provider blip before authoritative home removal still renews once', async () => {
  const w = world();
  const first = w.restart();
  await first.call();
  w.fail('provider');
  expect((await w.restart().call()).ok).toBe(false);
  w.fail('none');
  w.sessions.delete('lead');
  const r = w.restart();
  await Promise.all([r.call(), r.call()]);
  expect(w.submissions()).toBe(0);
  const permissions = (await r.asks.open({ source: 'create-spend' as SourceKey })).filter(
    ask => ask.kind === 'permission',
  );
  expect(permissions).toHaveLength(1);
  const fresh = permissions[0]!;
  expect(fresh.ferret).toBe('other');
  expect((await w.approve({ ferret: fresh.ferret!, id: fresh.id })).ok).toBe(true);
  const restarted = w.restart();
  const results = await Promise.all([restarted.call(), restarted.call(), restarted.call()]);
  expect(results.filter(result => result.ok)).toHaveLength(1);
  expect(w.lines()).toHaveLength(1);
});

test.each(['dismiss', 'resolve'] as const)(
  'interrupted recovery adopts the owner’s %s before a late original approval',
  async action => {
    const w = world();
    const first = w.restart();
    await first.call();
    const [original] = await first.open();
    w.sessions.get('child')!.parent = 'other';
    w.fail('old-board');
    await w.restart('after').call();
    const [recovery] = await first.open();
    expect(recovery!.ferret).toBe('other');
    expect((await w.service[action](recovery!.ferret, recovery!.id, { kind: 'human' })).ok).toBe(true);
    w.fail('none');
    await w.approve(original!);
    const restarted = w.restart();
    const results = await Promise.all([restarted.call(), restarted.call(), restarted.call()]);
    expect(results.every(result => !result.ok && result.answer.text.includes('declined'))).toBe(true);
    expect(w.submissions()).toBe(0);
    expect(w.lines()).toHaveLength(0);
    expect(await restarted.open()).toEqual([]);
  },
);

test('UNKNOWN recovery cannot infer absence from a board with parse errors', async () => {
  const w = world();
  const first = w.restart();
  await first.call();
  const [original] = await first.open();
  w.fail('board');
  await w.restart().call();
  w.fail('none');
  await w.approve(original!);
  const restarted = w.restart();
  const snapshots = restarted.asks.snapshots;
  restarted.asks.snapshots = async filter => (await snapshots(filter)).map(board => ({ ...board, parseErrors: 1 }));
  expect((await restarted.call()).ok).toBe(false);
  expect(w.submissions()).toBe(0);
  expect(w.lines()).toHaveLength(0);
  expect(await restarted.open()).toEqual([]);
  restarted.asks.snapshots = snapshots;
  expect((await restarted.call()).ok).toBe(true);
  expect(w.lines()).toHaveLength(1);
});

test('an interrupted recovery cancellation survives removal of its home before the receipt is bound', async () => {
  const w = world();
  const first = w.restart();
  await first.call();
  const [original] = await first.open();
  w.sessions.get('child')!.parent = 'other';
  w.fail('old-board');
  await w.restart('after').call();
  const [recovery] = await first.open();
  expect((await w.service.resolve(recovery!.ferret, recovery!.id, { kind: 'human' })).ok).toBe(true);
  w.sessions.delete('other');
  w.sessions.get('child')!.parent = 'lead';
  w.fail('none');
  expect((await w.service.list('other')).ok).toBe(false);
  expect((await w.service.list('other', { kind: 'daemon', cause: 'system' })).ok).toBe(true);
  await w.approve(original!);
  const restarted = w.restart();
  await Promise.all([restarted.call(), restarted.call(), restarted.call()]);
  expect(w.submissions()).toBe(0);
  expect(w.lines()).toHaveLength(0);
});

/** The first call asks on `lead`; its home is lost, so a cancel-only recovery task is raised on the new home. */
async function waitForRecovery(w: ReturnType<typeof world>) {
  const first = w.restart();
  expect((await first.call()).ok).toBe(false);
  const [original] = await first.open();
  expect(original?.ferret).toBe('lead');
  w.sessions.get('child')!.parent = 'other';
  w.fail('old-board');
  const next = w.restart();
  const unavailable = await next.call();
  expect(!unavailable.ok && unavailable.answer.text).toContain('could not check');
  const [recovery] = await next.open();
  expect(recovery?.ferret).toBe('other');
  expect(w.lines()).toHaveLength(0);
  return { original: original!, recovery: recovery! };
}

test.each([900_000, 1_100_000])(
  'after core CLI Done, a retry of the same request at %d microUSD asks afresh and spends nothing, across restart',
  async cost => {
    const w = world();
    const { original, recovery } = await waitForRecovery(w);
    expect((await w.cli(['answer', `${recovery.ferret}/${recovery.id}`], { done: true })).code).toBe(0);
    w.fail('none');
    expect((await w.approve(original)).ok).toBe(true);
    const retry = await w.restart().call('child', cost);
    expect(!retry.ok && retry.answer.text).toContain('rejected');
    const open = await w.restart().open();
    expect(open).toHaveLength(1);
    expect(open[0]).not.toEqual(original);
    // The same ask again: still one, and the late approval of the cancelled original never spends.
    expect((await w.restart().call('child', cost)).ok).toBe(false);
    expect(await w.restart().open()).toHaveLength(1);
    expect({ submissions: w.submissions(), reservations: w.lines().length }).toEqual({
      submissions: 0,
      reservations: 0,
    });
    // Approving the fresh ask clears the hold: exactly one submission at this price.
    expect((await w.approve(open[0]!)).ok).toBe(true);
    expect((await w.restart().call('child', cost)).ok).toBe(true);
    expect(w.submissions()).toBe(1);
  },
);
