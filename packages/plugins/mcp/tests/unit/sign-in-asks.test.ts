import { describe, expect, test } from 'bun:test';
import { AskConflictError, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { EMPTY_MCP_SIGN_IN_ASKS, type McpSignInAsksFile } from '../../contract/index.ts';
import { AsksSignIn, StateSignInAsks } from '../../daemon/adapters/sign-in-asks.ts';
import { signInAsksFeature } from '../../daemon/features/sign-in-asks/index.ts';
import { SignInAsks, type SignInNeed } from '../../daemon/lib/sign-in-asks/service.ts';

const need: SignInNeed = { server: 'linear', generation: 'g1', reason: 'no-token' };
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

function world() {
  const store = new StubAsksV2Store();
  let file: McpSignInAsksFile = EMPTY_MCP_SIGN_IN_ASKS;
  let desired: readonly SignInNeed[] = [need];
  let available = true;
  let writeFails = false;
  let readFails = false;
  let desiredFails = false;
  const warned: string[] = [];
  const state = {
    read: async () => ({ ok: !readFails, value: file }),
    write: async (_definition: unknown, value: McpSignInAsksFile) => {
      if (writeFails) throw new Error('disk');
      file = value;
    },
  };
  const boot = () =>
    signInAsksFeature({
      kernel: { state, log: { warn: (line: string) => warned.push(line) } } as never,
      asks: () => (available ? store.view('mcp') : undefined),
      desired: async () => {
        if (desiredFails) throw new Error('configuration unreadable');
        return desired;
      },
      nameOf: server => (server === 'proj:x' ? ' X\n'.repeat(100) : server),
    });
  return {
    boot,
    store,
    warned,
    state,
    desired: (next: readonly SignInNeed[]) => {
      desired = next;
    },
    available: (value: boolean) => {
      available = value;
    },
    failWrite: (value: boolean) => {
      writeFails = value;
    },
    failRead: (value: boolean) => {
      readFails = value;
    },
    failDesired: (value: boolean) => {
      desiredFails = value;
    },
    file: () => file,
    open: () => [...store.asks.values()].filter(ask => ask.full.state === 'open'),
  };
}

describe('current-state sign-in reconciliation', () => {
  test('three launches, a refusal trigger and a restart converge to one idempotent ask', async () => {
    const w = world();
    const first = w.boot();
    first.leftOut('linear');
    first.leftOut('linear');
    first.refused('linear');
    await settle();
    await first.retry();
    await w.boot().retry();
    expect(w.store.asks.size).toBe(1);
    expect(w.open()[0]?.full.title).toBe('Sign in again: linear');
    expect(w.open()[0]?.full.why).toContain('no sign-in is held');
    expect(Object.values(w.file().open)).toEqual(['A1']);
  });

  test('Asks down for three passes then up, with a restart and no launch, raises exactly one ask', async () => {
    const w = world();
    w.available(false);
    for (let i = 0; i < 3; i++) await w.boot().retry();
    expect(w.store.asks.size).toBe(0);
    expect(w.file()).toEqual(EMPTY_MCP_SIGN_IN_ASKS);
    w.available(true);
    await w.boot().retry();
    await w.boot().retry();
    expect(w.store.asks.size).toBe(1);
  });

  test('sign-in or removal withdraws old keys before raising the next generation', async () => {
    const w = world();
    await w.boot().retry();
    w.desired([]);
    w.boot().signedIn('linear');
    await settle();
    expect(w.open()).toHaveLength(0);
    expect(w.file().open).toEqual({});
    w.desired([{ ...need, generation: 'g2', reason: 'refused' }]);
    await w.boot().retry();
    expect(w.open().map(ask => String(ask.full.id))).toEqual(['A2']);
    expect(w.open()[0]?.full.why).toContain('refused to renew');
    w.desired([]);
    await w.boot().retry();
    expect(w.open()).toHaveLength(0);
  });

  test('a lost raise acknowledgement recovers by prefix, even when the server is already signed in on restart', async () => {
    const w = world();
    w.failWrite(true);
    await w.boot().retry();
    expect(w.open()).toHaveLength(1);
    expect(w.file().open).toEqual({});
    w.desired([]);
    w.failWrite(false);
    await w.boot().retry();
    expect(w.open()).toHaveLength(0);
    expect(w.store.asks.size).toBe(1);
    expect(w.warned).toHaveLength(1);
  });

  test('an unreadable sign-in/configuration or index raises nothing and retries after recovery', async () => {
    const w = world();
    w.failDesired(true);
    await w.boot().retry();
    w.failDesired(false);
    w.failRead(true);
    await w.boot().retry();
    expect(w.store.asks.size).toBe(0);
    w.failRead(false);
    await w.boot().retry();
    expect(w.store.asks.size).toBe(1);
  });

  test('snooze and Not now suppress only that generation, surviving a restart and a clock rollback', async () => {
    for (const action of ['snooze', 'dismiss']) {
      const w = world();
      await w.boot().retry();
      const api = w.store.view('host');
      if (action === 'snooze')
        await api.snooze('A1' as never, { until: '2099-01-01T00:00:00Z' as never }, { requestId: 's' });
      else await api.close('A1' as never, { reason: 'dismissed' }, { requestId: 'd' });
      await w.boot().retry();
      await w.boot().retry();
      expect(w.file().suppressed).toHaveLength(1);
      expect(w.store.asks.size).toBe(1);
      w.desired([{ ...need, generation: 'g2' }]);
      await w.boot().retry();
      expect(w.open().map(ask => String(ask.full.id))).toEqual(['A2']);
      expect(w.store.asks.size).toBe(2);
    }
  });

  test('server names are one line and bounded; unrelated machine requests are untouched', async () => {
    const w = world();
    await w.store
      .view('mcp')
      .raise(
        { kind: 'task', title: 'evening', why: 'w', raisedBy: 'daemon', about: { kind: 'machine' } },
        { requestId: 'evening', raiseKey: 'evening' },
      );
    w.desired([{ ...need, server: 'proj:x' }]);
    await w.boot().retry();
    expect(w.open().find(ask => ask.full.id === 'A2')?.full.title).not.toContain('\n');
    expect(w.open().find(ask => ask.full.id === 'A2')?.full.title.length).toBeLessThanOrEqual(135);
    w.desired([]);
    await w.boot().retry();
    expect(w.open().map(ask => String(ask.full.id))).toEqual(['A1']);
  });

  test('sign-in during a reconcile leaves no stale ask after the next pass', async () => {
    const w = world();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const adapter = new AsksSignIn(() => w.store.view('mcp'));
    let desired: readonly SignInNeed[] = [need];
    const service = new SignInAsks({
      desired: async () => desired,
      read: async () => w.file(),
      write: value => w.state.write(undefined, value),
      open: () => adapter.open(),
      recover: key => adapter.recover(key),
      close: (id, note) => adapter.close(id, note),
      raise: async request => {
        entered.resolve();
        await release.promise;
        return await adapter.raise(request);
      },
      nameOf: server => server,
    });
    const first = service.reconcile();
    await entered.promise;
    desired = [];
    const next = service.reconcile();
    release.resolve();
    await first;
    await next;
    expect(w.open()).toHaveLength(0);
    expect(w.store.asks.size).toBe(1);
  });

  test('failed raises, lookups and withdrawals retry without retaining desired events', async () => {
    let file: McpSignInAsksFile = { format: 1, open: { old: 'A1' }, suppressed: [] };
    let closes = false;
    let lookup = false;
    let raises = false;
    const service = new SignInAsks({
      desired: async () => [need],
      read: async () => file,
      write: async next => {
        file = next;
      },
      open: async () => [{ key: 'old', id: 'A1', suppressed: false }],
      recover: async () => (lookup ? null : undefined),
      raise: async () => (raises ? 'A2' : undefined),
      close: async () => closes,
      nameOf: server => server,
    });
    await service.reconcile();
    expect(file.open).toEqual({ old: 'A1' });
    lookup = true;
    await service.reconcile();
    expect(file.open).toEqual({ old: 'A1' });
    raises = true;
    closes = true;
    await service.reconcile();
    expect(Object.values(file.open)).toEqual(['A2']);
  });
});

const request = { key: 'mcp.sign-in:abc', server: 'linear', title: 't', why: 'w', howToResolve: 'h' };
function api(overrides: Partial<AsksApiV2> = {}): Pick<AsksApiV2, 'raise' | 'close' | 'find' | 'show'> {
  return {
    raise: async () => 'A1' as never,
    close: async () => undefined as never,
    find: async () => ({ rows: [], next: null }) as never,
    show: async () => undefined,
    ...overrides,
  };
}

describe('Asks adapter and state index', () => {
  test('no port, malformed ids and downstream faults fail quietly', async () => {
    const none = new AsksSignIn(() => undefined);
    expect(await none.raise(request)).toBeUndefined();
    expect(await none.recover(request.key)).toBeUndefined();
    expect(await none.open()).toBeUndefined();
    expect(await none.close('A1', 'n')).toBe(false);
    expect(await none.close('bad', 'n')).toBe(false);
    const broken = new AsksSignIn(() =>
      api({
        raise: async () => {
          throw new Error('down');
        },
        close: async () => {
          throw new Error('down');
        },
        find: async () => {
          throw new Error('down');
        },
      }),
    );
    expect(await broken.raise(request)).toBeUndefined();
    expect(await broken.recover(request.key)).toBeUndefined();
    expect(await broken.open()).toBeUndefined();
    expect(await broken.close('A1', 'n')).toBe(false);
  });

  test('conflicts recover the same key, including absent and failed recovery', async () => {
    let mode = 'found';
    const adapter = new AsksSignIn(() =>
      api({
        raise: async () => {
          throw new AskConflictError('same key');
        },
        find: async () => {
          if (mode === 'down') throw new Error('down');
          return { rows: mode === 'found' ? [{ id: 'A3', state: 'open' }] : [] } as never;
        },
      }),
    );
    expect(await adapter.raise(request)).toBe('A3');
    expect(await adapter.recover(request.key)).toMatchObject({ id: 'A3', suppressed: false });
    mode = 'absent';
    expect(await adapter.raise(request)).toBeUndefined();
    expect(await adapter.recover(request.key)).toBeNull();
    mode = 'down';
    expect(await adapter.raise(request)).toBeUndefined();
  });

  test('prefix scanning reads every page and rejects rows without a matching key', async () => {
    let pages = 0;
    const adapter = new AsksSignIn(() =>
      api({
        find: async () =>
          ({
            rows: [{ id: 'A1', waiting: 'snoozed' }, { id: 'A2' }, { id: 'A3' }],
            next: ++pages === 1 ? 'next' : null,
          }) as never,
        show: async id =>
          (id === 'A1' ? { raiseKey: request.key } : id === 'A2' ? { raiseKey: 'other' } : undefined) as never,
      }),
    );
    expect(await adapter.open()).toEqual([
      { id: 'A1', key: request.key, suppressed: true },
      { id: 'A1', key: request.key, suppressed: true },
    ]);
    expect(pages).toBe(2);
  });

  test('state port reads an empty or populated index and refuses unreadable state', async () => {
    const w = world();
    const state = new StateSignInAsks(w.state as never);
    expect(await state.read()).toEqual(EMPTY_MCP_SIGN_IN_ASKS);
    await state.write({ format: 1, open: { key: 'A1' }, suppressed: [] });
    expect((await state.read()).open).toEqual({ key: 'A1' });
    w.failRead(true);
    await expect(state.read()).rejects.toThrow('can read');
    expect(await new StateSignInAsks({ read: async () => ({ ok: true }) } as never).read()).toEqual(
      EMPTY_MCP_SIGN_IN_ASKS,
    );
  });
});

test('unbinding an open need advances its durable identity, but unbinding after Not now remains silent', async () => {
  for (const dismissed of [false, true]) {
    const w = world();
    await w.boot().retry();
    if (dismissed) await w.store.view('host').close('A1' as never, { reason: 'dismissed' }, { requestId: 'owner' });
    w.desired([]);
    await w.boot().retry();
    expect(w.open()).toHaveLength(0);
    w.desired([need]);
    await w.boot().retry();
    expect(w.open().map(row => String(row.full.id))).toEqual(dismissed ? [] : ['A2']);
    expect(Object.values(w.file().sequences ?? {})).toEqual(dismissed ? [] : [1]);
  }
});

test('a crash after seq+1 but before withdrawal converges across restart without advancing twice', async () => {
  const w = world();
  await w.boot().retry();
  const adapter = new AsksSignIn(() => w.store.view('mcp'));
  let desired: readonly SignInNeed[] = [];
  const ports = {
    desired: async () => desired,
    read: async () => w.file(),
    write: (value: McpSignInAsksFile) => w.state.write(undefined, structuredClone(value)),
    open: () => adapter.open(),
    recover: (key: string) => adapter.recover(key),
    raise: (request: Parameters<AsksSignIn['raise']>[0]) => adapter.raise(request),
    nameOf: (server: string) => server,
  };
  const broken = new SignInAsks({
    ...ports,
    close: async () => {
      throw new Error('daemon stopped');
    },
  });
  await expect(broken.reconcile()).rejects.toThrow('daemon stopped');
  expect(Object.values(w.file().sequences ?? {})).toEqual([1]);
  expect(w.open()).toHaveLength(1);
  desired = [need];
  await new SignInAsks({ ...ports, close: (id, note) => adapter.close(id, note) }).reconcile();
  expect(w.open().map(row => String(row.full.id))).toEqual(['A2']);
  expect(Object.values(w.file().sequences ?? {})).toEqual([1]);
});

test('a failed counter save leaves the open ask intact until the next pass can persist the new identity', async () => {
  const w = world();
  await w.boot().retry();
  w.desired([]);
  w.failWrite(true);
  await w.boot().retry();
  expect(w.open().map(row => String(row.full.id))).toEqual(['A1']);
  expect(Object.values(w.file().sequences ?? {})).toEqual([]);
  w.failWrite(false);
  await w.boot().retry();
  w.desired([need]);
  await w.boot().retry();
  expect(w.open().map(row => String(row.full.id))).toEqual(['A2']);
});

test('a lost raise acknowledgement followed by an owner dismissal recovers the suppression', async () => {
  const w = world();
  w.failWrite(true);
  await w.boot().retry();
  await w.store.view('host').close('A1' as never, { reason: 'dismissed' }, { requestId: 'owner' });
  w.failWrite(false);
  await w.boot().retry();
  expect(w.file().suppressed).toHaveLength(1);
  expect(w.open()).toHaveLength(0);
  expect(w.store.asks.size).toBe(1);
});

test('a snoozed need stays silent after unbind, bind and a restart, and does not advance the counter', async () => {
  const w = world();
  await w.boot().retry();
  await w.store.view('host').snooze('A1' as never, { until: '2099-01-01T00:00:00Z' as never }, { requestId: 'owner' });
  w.desired([]);
  await w.boot().retry();
  w.desired([need]);
  await w.boot().retry();
  await w.boot().retry();
  expect(w.open()).toHaveLength(0);
  expect(w.store.asks.size).toBe(1);
  expect(Object.values(w.file().sequences ?? {})).toEqual([]);
});

test('an unproven need keeps its open ask without a withdrawal or a counter bump, and is never raised', async () => {
  const w = world();
  await w.boot().retry();
  w.desired([{ ...need, unproven: true }]);
  await w.boot().retry();
  expect(w.open().map(row => String(row.full.id))).toEqual(['A1']);
  expect(Object.values(w.file().sequences ?? {})).toEqual([]);
  w.desired([{ ...need, generation: 'g2', unproven: true }]); // another generation: positive evidence, the old one goes
  await w.boot().retry();
  expect(w.open()).toHaveLength(0); // and the new, unproven one is not raised
  expect(w.store.asks.size).toBe(1);
});
