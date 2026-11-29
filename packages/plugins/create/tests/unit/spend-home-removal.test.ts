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

function world(frozen = false, boardError = 'board offline') {
  let tick = 0;
  let rollback = 0;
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
  let failedReads = 0;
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
        if (id === 'lead' && failedReads > 0) {
          failedReads--;
          throw Object.assign(new Error('EIO'), { code: 'EIO' });
        }
        if (failure === 'board' || (failure === 'old-board' && id === 'lead'))
          throw Object.assign(new Error(boardError), { code: boardError });
        return repos.get(id)?.read() ?? null;
      },
      transact: async (id, apply) => {
        if (failure === 'board' || (failure === 'old-board' && id === 'lead'))
          throw Object.assign(new Error(boardError), { code: boardError });
        return repo(id).transact(id, apply);
      },
    },
    { now: () => (frozen ? now : new Date(Date.UTC(2026, 10, 28) + ++tick + rollback).toISOString()) },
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
    rollback: () => {
      rollback = -86_400_000;
    },
    forgetBoard: (id: string) => repos.delete(id),
    reject: (ref: AskRef) =>
      service.answer(ref.ferret, ref.id, { kind: 'permission', decision: 'reject' }, { kind: 'human' }),
    restReject: async (ref: AskRef) => {
      const ledger = await repo(ref.ferret).read();
      const item = ledger!.entries.find(entry => entry.item.id === ref.id)!.item;
      item.ownerAnswer = { at: now, response: { kind: 'permission', decision: 'reject' }, request: 1 };
    },
    context,
    restart,
    approve,
    service,
    cli,
    lines,
    fail: (value: typeof failure) => {
      failure = value;
    },
    failOnce: () => {
      failedReads = 1;
    },
    submissions: () => submissions,
  };
}

for (const resting of [false, true]) {
  test.each([false, true])(`one bulk read fails after rejection; resting=${resting}, restart=%s`, async restart => {
    const w = world();
    const first = w.restart();
    expect((await first.call()).ok).toBe(false);
    const [original] = await first.open();
    if (resting) await w.restReject(original!);
    else expect((await w.reject(original!)).ok).toBe(true);
    const next = restart ? w.restart() : first;
    w.failOnce();
    const blocked = await next.call('child', 900_000);
    expect(!blocked.ok && blocked.answer.text).toContain('nothing was sent');
    expect(tally(w)).toEqual({ submissions: 0, reservations: 0 });
    // The bulk read alone failed: a targeted read already works, including a resting answer reported as open.
    expect((await next.asks.get(original!))?.state).toBe(resting ? 'open' : 'answered');
    expect((await w.restart().call('child', 900_000)).ok).toBe(false);
    expect(tally(w)).toEqual({ submissions: 0, reservations: 0 });
    const fresh = (await w.restart().open()).find(ref => ref.id !== original!.id)!;
    expect((await w.approve(fresh)).ok).toBe(true);
    expect((await w.restart().call('child', 900_000)).ok).toBe(true);
    expect(tally(w)).toEqual({ submissions: 1, reservations: 1 });
  });
}

test.each(['reject', 'dismiss'] as const)(
  'a pending ask %s after the answer snapshot enters recovery',
  async action => {
    const w = world();
    const next = w.restart();
    expect((await next.call()).ok).toBe(false);
    const [original] = await next.open();
    const answers = next.asks.answers;
    next.asks.answers = async (...args) => {
      const snapshot = await answers(...args);
      if (action === 'reject') expect((await w.reject(original!)).ok).toBe(true);
      else expect((await w.service.dismiss(original!.ferret, original!.id, { kind: 'human' })).ok).toBe(true);
      return snapshot;
    };
    const blocked = await next.call('child', 900_000);
    expect(!blocked.ok && blocked.answer.text).toContain('could not check');
    expect(tally(w)).toEqual({ submissions: 0, reservations: 0 });
  },
);

test('cancellation wins while retiring recovery for a resting owner answer', async () => {
  const w = world();
  const next = w.restart();
  await next.call();
  const [original] = await next.open();
  await w.restReject(original!);
  w.failOnce();
  await next.call('child', 900_000);
  const close = next.asks.close;
  next.asks.close = async (ref, ...args) => {
    expect((await w.service.resolve(ref.ferret, ref.id, { kind: 'human' })).ok).toBe(true);
    await close(ref, ...args);
  };
  expect((await next.call('child', 900_000)).ok).toBe(false);
  expect((await w.restart().call('child', 900_000)).ok).toBe(false);
  expect(tally(w)).toEqual({ submissions: 0, reservations: 0 });
});

test('Y5 a rejected request whose owner is gone and remaining boards are unreadable never spends', async () => {
  const w = world();
  const first = w.restart();
  await first.call();
  const [original] = await first.open();
  await w.reject(original!);
  w.sessions.delete('lead');
  w.sessions.get('child')!.parent = 'other';
  w.forgetBoard('lead');
  w.fail('board');
  const next = w.restart();
  const retries = await Promise.all([next.call('child', 900_000), next.call('child', 900_000)]);
  expect(retries.every(result => !result.ok)).toBe(true);
  expect(tally(w)).toEqual({ submissions: 0, reservations: 0 });
});

for (const failure of ['old-board', 'registry', 'provider'] as const) {
  for (const code of failure === 'old-board' ? ['EIO', 'EACCES'] : ['offline']) {
    test.each([false, true])(`unread rejection fails closed during ${failure}/${code}; restart=%s`, async restart => {
      const w = world(false, code);
      const first = w.restart();
      expect((await first.call()).ok).toBe(false);
      const [original] = await first.open();
      expect((await w.reject(original!)).ok).toBe(true);
      w.fail(failure);
      const next = restart ? w.restart() : first;
      for (let retry = 0; retry < 2; retry++) {
        expect((await next.call('child', 900_000)).ok).toBe(false);
        expect(w.submissions()).toBe(0);
        expect(w.lines()).toHaveLength(0);
      }
      w.fail('none');
      expect((await w.restart().call('child', 900_000)).ok).toBe(false);
      expect(w.submissions()).toBe(0);
      expect(w.lines()).toHaveLength(0);
      const [fresh] = await w.restart().open();
      expect(fresh).toBeDefined();
      expect(fresh).not.toEqual(original);
      expect((await w.approve(fresh!)).ok).toBe(true);
      expect((await w.restart().call('child', 900_000)).ok).toBe(true);
      expect(w.submissions()).toBe(1);
      expect(w.lines()).toHaveLength(1);
    });
  }
}

test('a verified open ask still permits a cheaper call below the threshold', async () => {
  const w = world();
  const first = w.restart();
  expect((await first.call()).ok).toBe(false);
  const [original] = await first.open();
  expect((await w.restart().call('child', 900_000)).ok).toBe(true);
  expect(await first.open()).toEqual([original!]);
  expect(w.submissions()).toBe(1);
  expect(w.lines()).toHaveLength(1);
});

for (const retained of [true, false]) {
  test(`unread rejection survives owner removal before learning; retained=${retained}`, async () => {
    const w = world();
    const first = w.restart();
    expect((await first.call()).ok).toBe(false);
    const [original] = await first.open();
    expect((await w.reject(original!)).ok).toBe(true);
    w.sessions.delete('lead');
    w.sessions.get('child')!.parent = 'other';
    if (!retained) w.forgetBoard('lead');
    for (const next of [first, w.restart()]) {
      expect((await next.call('child', 900_000)).ok).toBe(false);
      expect(w.submissions()).toBe(0);
      expect(w.lines()).toHaveLength(0);
    }
    const [fresh] = await w.restart().open();
    expect(fresh?.ferret).toBe('other');
    expect((await w.approve(fresh!)).ok).toBe(true);
    expect((await w.restart().call('child', 900_000)).ok).toBe(true);
    expect(w.submissions()).toBe(1);
    expect(w.lines()).toHaveLength(1);
  });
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

type W = ReturnType<typeof world>;
const tally = (w: W) => ({ submissions: w.submissions(), reservations: w.lines().length });
async function byPrice(w: W, cost: number) {
  const items = await w.restart().asks.open({ source: 'create-spend' as SourceKey });
  const found = items.find(item => String((item as { entry?: string }).entry ?? '').endsWith(`-${cost}`));
  return found === undefined ? undefined : { ferret: found.ferret!, id: found.id };
}
/** A restart whose answers() lists in a chosen order. */
function ordered(w: W, order: 'asc' | 'desc') {
  const n = w.restart();
  const answers = n.asks.answers;
  n.asks.answers = async (...args) => {
    const all = [...(await answers(...args))].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    return order === 'asc' ? all : all.reverse();
  };
  return n;
}

for (const order of ['asc', 'desc'] as const) {
  test(`A1 [${order}] approve $1.50 THEN reject $1.20 (same receipt), both unread -> nothing spends`, async () => {
    const w = world();
    expect((await w.restart().call('child', 1_200_000)).ok).toBe(false);
    expect((await w.restart().call('child', 1_500_000)).ok).toBe(false);
    const a120 = (await byPrice(w, 1_200_000))!;
    const a150 = (await byPrice(w, 1_500_000))!;
    expect((await w.approve(a150)).ok).toBe(true);
    expect((await w.reject(a120)).ok).toBe(true);
    const r = await ordered(w, order).call('child', 1_500_000);
    expect(r.ok).toBe(false);
    for (let i = 0; i < 2; i++) {
      expect((await w.restart().call('child', 900_000)).ok).toBe(false);
      expect((await ordered(w, order).call('child', 1_500_000)).ok).toBe(false);
    }
    expect(tally(w)).toEqual({ submissions: 0, reservations: 0 });
  });
  test(`A2 [${order}] reject $1.20 THEN approve $1.50 -> $1.50 spends once (owner's last word = yes)`, async () => {
    const w = world();
    expect((await w.restart().call('child', 1_200_000)).ok).toBe(false);
    expect((await w.restart().call('child', 1_500_000)).ok).toBe(false);
    const a120 = (await byPrice(w, 1_200_000))!;
    const a150 = (await byPrice(w, 1_500_000))!;
    expect((await w.reject(a120)).ok).toBe(true);
    expect((await w.approve(a150)).ok).toBe(true);
    expect((await ordered(w, order).call('child', 1_500_000)).ok).toBe(true);
    expect(tally(w)).toEqual({ submissions: 1, reservations: 1 });
  });
  test(`A3 [${order}] receipt advance: approve $1.30@r1, THEN reject $1.20@r0 -> $1.30, $0.90, $1.10 never spend`, async () => {
    const w = world();
    expect((await w.restart().call('child', 1_200_000)).ok).toBe(false);
    expect((await w.restart().call('child', 900_000)).ok).toBe(true);
    expect((await w.restart().call('child', 1_300_000)).ok).toBe(false);
    const a = (await byPrice(w, 1_200_000))!;
    const b = (await byPrice(w, 1_300_000))!;
    expect((await w.approve(b)).ok).toBe(true);
    expect((await w.reject(a)).ok).toBe(true);
    for (const cost of [1_300_000, 900_000, 1_100_000, 1_300_000])
      expect((await ordered(w, order).call('child', cost)).ok).toBe(false);
    expect(tally(w)).toEqual({ submissions: 1, reservations: 1 });
  });
}

test('A4 recovery CANCEL (newer) vs approval of current receipt (older), learned together', async () => {
  const w = world();
  const first = w.restart();
  expect((await first.call()).ok).toBe(false);
  w.sessions.get('child')!.parent = 'other';
  w.fail('old-board');
  const unavailable = await w.restart().call();
  expect(!unavailable.ok && unavailable.answer.text).toContain('could not check');
  const [recovery] = await w.restart().open();
  w.fail('none');
  expect((await w.restart().call('child', 900_000)).ok).toBe(true);
  expect((await w.restart().call('child', 1_500_000)).ok).toBe(false);
  const a150 = await byPrice(w, 1_500_000);
  expect(a150).toBeDefined();
  expect((await w.approve(a150!)).ok).toBe(true); // t1
  expect((await w.cli(['answer', `${recovery!.ferret}/${recovery!.id}`], { done: true })).code).toBe(0); // t2: cancel
  const r = await w.restart().call('child', 1_500_000);
  expect(r.ok).toBe(false);
  expect(tally(w)).toEqual({ submissions: 1, reservations: 1 });
});

test.each(['asc', 'desc'] as const)('A5 same-ms answers in %s order: approve $1.50 then reject $1.20', async order => {
  const w = world(true);
  expect((await w.restart().call('child', 1_200_000)).ok).toBe(false);
  expect((await w.restart().call('child', 1_500_000)).ok).toBe(false);
  const a120 = (await byPrice(w, 1_200_000))!;
  const a150 = (await byPrice(w, 1_500_000))!;
  expect((await w.approve(a150)).ok).toBe(true);
  expect((await w.reject(a120)).ok).toBe(true);
  const r = await ordered(w, order).call('child', 1_500_000);
  expect(r.ok).toBe(false);
  expect(tally(w)).toEqual({ submissions: 0, reservations: 0 });
});

test('A6 restart between: reject learned, older approval of current receipt learned on a later restart', async () => {
  const w = world();
  expect((await w.restart().call('child', 1_200_000)).ok).toBe(false);
  expect((await w.restart().call('child', 1_500_000)).ok).toBe(false);
  const a120 = (await byPrice(w, 1_200_000))!;
  const a150 = (await byPrice(w, 1_500_000))!;
  expect((await w.approve(a150)).ok).toBe(true);
  expect((await w.reject(a120)).ok).toBe(true);
  // first restart sees only the reject
  const n = w.restart();
  const answers = n.asks.answers;
  n.asks.answers = async (...args) => (await answers(...args)).filter(a => a.effect !== 'approve');
  expect((await n.call('child', 900_000)).ok).toBe(false);
  for (let i = 0; i < 3; i++) expect((await w.restart().call('child', 1_500_000)).ok).toBe(false);
  expect(tally(w)).toEqual({ submissions: 0, reservations: 0 });
  // the owner then approves the fresh held ask -> clears
  const open = await w.restart().open();
  expect(open.length).toBeGreaterThan(0);
});

test('A4b cancel learned FIRST (separate pass + restart), older current-receipt approval learned later', async () => {
  const w = world();
  expect((await w.restart().call()).ok).toBe(false);
  w.sessions.get('child')!.parent = 'other';
  w.fail('old-board');
  expect((await w.restart().call()).ok).toBe(false);
  const [recovery] = await w.restart().open();
  w.fail('none');
  expect((await w.restart().call('child', 900_000)).ok).toBe(true);
  expect((await w.restart().call('child', 1_500_000)).ok).toBe(false);
  const a150 = (await byPrice(w, 1_500_000))!;
  expect((await w.approve(a150)).ok).toBe(true); // t1
  expect((await w.cli(['answer', `${recovery!.ferret}/${recovery!.id}`], { done: true })).code).toBe(0); // t2 cancel
  const n = w.restart();
  const answers = n.asks.answers;
  n.asks.answers = async (...args) => (await answers(...args)).filter(a => a.effect !== 'approve');
  const first = await n.call('child', 1_100_000);
  const r = await w.restart().call('child', 1_500_000);
  expect(first.ok).toBe(false);
  expect(r.ok).toBe(false);
  expect(tally(w)).toEqual({ submissions: 1, reservations: 1 });
});

for (const order of ['asc', 'desc'] as const) {
  test(`same-millisecond legacy ties ask with zero submissions, ${order}`, async () => {
    const w = world();
    await w.restart().call('child', 1_200_000);
    await w.restart().call('child', 1_500_000);
    await w.approve((await byPrice(w, 1_500_000))!);
    await w.reject((await byPrice(w, 1_200_000))!);
    const legacy = () => {
      const n = ordered(w, order);
      const answers = n.asks.answers;
      n.asks.answers = async (...args) =>
        (await answers(...args)).map(({ sequence: _sequence, ...answer }) => ({
          ...answer,
          at: '2026-11-28T00:00:00.000Z' as typeof answer.at,
        }));
      return n;
    };
    for (const price of [1_500_000, 900_000, 1_100_000]) expect((await legacy().call('child', price)).ok).toBe(false);
    expect(tally(w)).toEqual({ submissions: 0, reservations: 0 });
    const fresh = (await byPrice(w, 1_100_000))!;
    await w.approve(fresh);
    expect((await w.restart().call('child', 1_100_000)).ok).toBe(true);
    expect(tally(w)).toEqual({ submissions: 1, reservations: 1 });
  });

  test(`same-millisecond latest approval clears a sequenced rejection, ${order}`, async () => {
    const w = world(true);
    await w.restart().call('child', 1_200_000);
    await w.restart().call('child', 1_500_000);
    await w.reject((await byPrice(w, 1_200_000))!);
    await w.approve((await byPrice(w, 1_500_000))!);
    expect((await ordered(w, order).call('child', 1_500_000)).ok).toBe(true);
    expect(tally(w)).toEqual({ submissions: 1, reservations: 1 });
  });
}

for (const retained of [true, false]) {
  test(`cancelled recovery on a removed owner board asks afresh; retained=${retained}`, async () => {
    const w = world();
    const { recovery } = await waitForRecovery(w);
    expect((await w.cli(['answer', `${recovery.ferret}/${recovery.id}`], { done: true })).code).toBe(0);
    w.sessions.delete('other');
    w.sessions.get('child')!.parent = 'lead';
    w.fail('none');
    if (!retained) w.forgetBoard('other');
    const retry = await w.restart().call('child', 900_000);
    expect(!retry.ok && retry.answer.text).toContain('rejected');
    const fresh = await byPrice(w, 900_000);
    expect(fresh?.ferret).toBe('lead');
    expect(tally(w)).toEqual({ submissions: 0, reservations: 0 });
    expect((await w.approve(fresh!)).ok).toBe(true);
    expect((await w.restart().call('child', 900_000)).ok).toBe(true);
    expect(tally(w)).toEqual({ submissions: 1, reservations: 1 });
  });
}

for (const split of [false, true]) {
  test(`undated cancellation survives clock rollback; approval learned after restart=${split}`, async () => {
    const w = world();
    const { recovery } = await waitForRecovery(w);
    w.fail('none');
    expect((await w.restart().call('child', 900_000)).ok).toBe(true);
    expect((await w.restart().call('child', 1_500_000)).ok).toBe(false);
    expect((await w.approve((await byPrice(w, 1_500_000))!)).ok).toBe(true);
    w.rollback();
    expect((await w.cli(['answer', `${recovery.ferret}/${recovery.id}`], { done: true })).code).toBe(0);
    const n = w.restart();
    const snapshots = n.asks.snapshots;
    n.asks.snapshots = async filter => (await snapshots(filter)).map(board => ({ ...board, resolved: [] }));
    if (split) {
      const answers = n.asks.answers;
      n.asks.answers = async (...args) => (await answers(...args)).filter(answer => answer.effect !== 'approve');
    }
    const before = tally(w);
    expect((await n.call('child', split ? 1_100_000 : 1_500_000)).ok).toBe(false);
    for (const cost of [1_500_000, 900_000, 1_100_000]) expect((await w.restart().call('child', cost)).ok).toBe(false);
    expect(tally(w)).toEqual(before);
    const fresh = (await byPrice(w, 1_100_000))!;
    expect((await w.approve(fresh)).ok).toBe(true);
    expect((await w.restart().call('child', 1_100_000)).ok).toBe(true);
    expect(tally(w)).toEqual({ submissions: before.submissions + 1, reservations: before.reservations + 1 });
  });
}
