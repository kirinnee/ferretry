import { describe, expect, test } from 'bun:test';
import { AskConflictError } from '@ferretry/core-asks/contract/v2';
import { EMPTY_MCP_SIGN_IN_ASKS, type McpSignInAsksFile } from '../../contract/index.ts';
import { AsksSignIn, StateSignInAsks } from '../../daemon/adapters/sign-in-asks.ts';
import { signInAsksFeature } from '../../daemon/features/sign-in-asks/index.ts';
import { SignInAsks } from '../../daemon/lib/sign-in-asks/service.ts';
import { settle } from '../support/wrapper-fakes.ts';

/** A world of one ledger file, one Asks port and a clock the test moves. */
function world(options: { failRaise?: boolean; damaged?: boolean; failWrite?: boolean } = {}) {
  const w = {
    now: 1_000,
    ledger: EMPTY_MCP_SIGN_IN_ASKS as McpSignInAsksFile,
    raised: [] as Array<{ key: string; title: string; why: string; howToResolve: string; server: string }>,
    closed: [] as Array<{ id: string; note: string }>,
    failRaise: options.failRaise === true,
    damaged: options.damaged === true,
    writes: 0,
    failWrite: options.failWrite === true,
    failClose: false,
    crashAfterRaise: false,
    accepted: new Map<string, string>(),
    recovered: [] as string[],
  };
  const build = (): SignInAsks =>
    new SignInAsks({
      now: () => w.now,
      read: async () => {
        if (w.damaged) throw new Error('damaged');
        return w.ledger;
      },
      write: async file => {
        w.writes += 1;
        if (w.failWrite) throw new Error('disk');
        w.ledger = file;
      },
      raise: async request => {
        w.raised.push(request);
        if (w.crashAfterRaise) w.failWrite = true;
        if (w.failRaise) return undefined;
        const id = `A${String(w.raised.length)}`;
        w.accepted.set(request.key, id);
        return id;
      },
      recover: async key => {
        w.recovered.push(key);
        return w.failRaise ? undefined : (w.accepted.get(key) ?? null);
      },
      close: async (id, note) => {
        if (w.failClose) return false;
        w.closed.push({ id, note });
        return true;
      },
      nameOf: server => (server === 'proj:x' ? 'X' : server),
    });
  return { w, service: build(), build };
}

describe('the "Sign in again" request', () => {
  test('a restarted clock never reuses the closed request of an earlier episode', async () => {
    const { w, service, build } = world();
    await service.needed('linear', 'refused');
    await service.signedIn('linear');
    await build().needed('linear', 'refused');
    expect(w.raised[1]?.key).not.toBe(w.raised[0]?.key);
  });

  test('a failed withdrawal stays durable and a restart retries it', async () => {
    const { w, service, build } = world();
    await service.needed('linear', 'refused');
    w.failClose = true;
    await service.signedIn('linear');
    expect(w.ledger.episodes).toHaveLength(1);
    w.failClose = false;
    await build().signedIn('linear');
    expect(w.closed.map(entry => entry.id)).toEqual(['A1']);
    expect(w.ledger.episodes).toEqual([]);
  });

  test('a legacy episode keeps its old key when recovering an unacknowledged raise', async () => {
    const { w, service } = world();
    w.ledger = { format: 1, episodes: [{ server: 'linear', reason: 'refused', since: 1_000 }] };
    await service.needed('linear', 'refused');
    expect(w.raised[0]?.key).toBe('mcp.sign-in:fd1b0da4183c9ed6a80df0df');
  });

  test('an older pending close cannot consume the new episode for the same server', async () => {
    const { w, service } = world();
    await service.needed('linear', 'refused');
    w.failClose = true;
    await service.signedIn('linear');
    await service.needed('linear', 'refused');
    expect(w.ledger.episodes).toHaveLength(2);
    w.failClose = false;
    await service.retry();
    expect(w.ledger.episodes).toHaveLength(1);
    expect(w.ledger.episodes[0]?.askId).toBe('A2');
    expect(await service.needed('linear', 'refused')).toBe('open');
  });

  test('a crash after raising but before saving the id recovers and withdraws by the same key', async () => {
    const { w, service, build } = world();
    w.crashAfterRaise = true;
    await expect(service.needed('linear', 'refused')).rejects.toThrow('disk');
    w.crashAfterRaise = false;
    w.failWrite = false;
    await build().signedIn('linear');
    expect(w.recovered).toEqual(w.raised.map(request => request.key));
    expect(w.raised).toHaveLength(1);
    expect(w.closed.map(entry => entry.id)).toEqual(['A1']);
    expect(w.ledger.episodes).toEqual([]);
  });
  test('a server with no token raises ONE request, however many launches leave it out, and a daemon restart does not raise it again', async () => {
    const { w, service, build } = world();
    for (let launch = 0; launch < 3; launch += 1) await service.needed('linear', 'no-token');
    expect(w.raised).toHaveLength(1);
    // A daemon restart: a new service reads the same ledger.
    expect(await build().needed('linear', 'no-token')).toBe('open');
    expect(w.raised).toHaveLength(1);
    expect(w.raised[0]?.title).toBe('Sign in again: linear');
    expect(w.raised[0]?.why).toContain('no sign-in is held');
    expect(w.raised[0]?.howToResolve).toContain('closes by itself');
    expect(w.ledger.episodes).toMatchObject([{ server: 'linear', reason: 'no-token', since: 1_000, askId: 'A1' }]);
  });

  test('three launches at once raise one request', async () => {
    const { w, service } = world();
    await Promise.all([
      service.needed('linear', 'no-token'),
      service.needed('linear', 'no-token'),
      service.needed('linear', 'no-token'),
    ]);
    expect(w.raised).toHaveLength(1);
  });

  test('a provider refusal raises one request, and a second refusal in the same episode raises none', async () => {
    const { w, service } = world();
    expect(await service.needed('linear', 'refused')).toBe('raised');
    expect(await service.needed('linear', 'refused')).toBe('open');
    expect(w.raised).toHaveLength(1);
    expect(w.raised[0]?.why).toContain('refused to renew');
  });

  test('a different server has a request of its own', async () => {
    const { w, service } = world();
    await service.needed('linear', 'no-token');
    await service.needed('slack', 'no-token');
    expect(w.raised.map(request => request.server)).toEqual(['linear', 'slack']);
    expect(new Set(w.raised.map(request => request.key)).size).toBe(2);
  });

  test('the request is withdrawn when the sign-in finishes, and a later refusal is a new episode with a new request', async () => {
    const { w, service } = world();
    await service.needed('linear', 'refused');
    w.now += 5_000;
    await service.signedIn('linear');
    expect(w.closed).toEqual([{ id: 'A1', note: 'Signed in to linear; nothing more to do.' }]);
    expect(w.ledger.episodes).toEqual([]);
    expect(await service.needed('linear', 'refused')).toBe('raised');
    expect(w.raised).toHaveLength(2);
    // Another episode, another key: the Asks store sees a new request, not the closed one.
    expect(w.raised[1]?.key).not.toBe(w.raised[0]?.key);
  });

  test('not now, or ignored, changes nothing: the episode stays open and nothing is raised again until a sign-in finishes', async () => {
    const { w, service } = world();
    await service.needed('linear', 'no-token');
    // (the owner snoozes, dismisses or ignores the request: the ledger is not told, and none of that is a sign-in)
    for (let again = 0; again < 5; again += 1) await service.needed('linear', 'refused');
    expect(w.raised).toHaveLength(1);
    expect(w.closed).toEqual([]);
  });

  test('a request that could not be raised is tried again at the next call, and is then raised once', async () => {
    const { w, service } = world({ failRaise: true });
    expect(await service.needed('linear', 'no-token')).toBe('unknown');
    expect(await service.needed('linear', 'no-token')).toBe('unknown');
    expect(w.raised).toHaveLength(2);
    // Both tries used the same key: the Asks store keeps one request.
    expect(w.raised[0]?.key).toBe(w.raised[1]?.key);
    w.failRaise = false;
    expect(await service.needed('linear', 'no-token')).toBe('raised');
    expect(await service.needed('linear', 'no-token')).toBe('open');
    expect(w.ledger.episodes[0]?.askId).toBe('A3');
  });

  test('a ledger that cannot be read raises nothing and says it does not know', async () => {
    const { w, service } = world({ damaged: true });
    expect(await service.needed('linear', 'no-token')).toBe('unknown');
    await expect(service.signedIn('linear')).rejects.toThrow('damaged');
    expect(w.raised).toEqual([]);
    expect(w.closed).toEqual([]);
  });

  test('a sign-in with no episode does nothing; an unacknowledged raise stays pending until Asks returns', async () => {
    const { w, service } = world({ failRaise: true });
    await service.signedIn('linear');
    expect(w.writes).toBe(0);
    await service.needed('linear', 'no-token');
    await service.signedIn('linear');
    expect(w.ledger.episodes[0]?.closing).toBe(true);
    expect(w.closed).toEqual([]);
    w.failRaise = false;
    await service.retry();
    expect(w.ledger.episodes).toEqual([]);
  });

  test('a ledger that is full raises nothing more', async () => {
    const { w, service } = world();
    w.ledger = {
      format: 1,
      episodes: Array.from({ length: 1_024 }, (_, at) => ({
        server: `s${String(at)}`,
        reason: 'no-token' as const,
        since: 1,
        askId: 'A1',
      })),
    };
    expect(await service.needed('new', 'no-token')).toBe('unknown');
    expect(w.raised).toEqual([]);
  });

  test('names are one line and cut, so no title can carry a newline', async () => {
    const { w, service } = world();
    await service.needed('proj:x', 'no-token');
    expect(w.raised[0]?.title).toBe('Sign in again: X');
  });

  test('a ledger that cannot be written raises nothing (the episode is recorded first) and tells the caller', async () => {
    const { w, service } = world({ failWrite: true });
    await expect(service.needed('linear', 'no-token')).rejects.toThrow('disk');
    expect(w.raised).toEqual([]);
  });
});

describe('the Asks side of the request', () => {
  const request = { key: 'mcp.sign-in:abc', title: 't', why: 'w', howToResolve: 'h', server: 'linear' };

  test('raises a daemon task about the machine under the request key, with names only in its context', async () => {
    const calls: Array<{ input: Record<string, unknown>; meta: unknown }> = [];
    const adapter = new AsksSignIn(() => ({
      raise: async (input: never, meta: never) => {
        calls.push({ input, meta });
        return 'A7' as never;
      },
      close: async () => undefined as never,
      find: async () => ({ rows: [] }) as never,
    }));
    expect(await adapter.raise(request)).toBe('A7');
    expect(await adapter.recover(request.key)).toBeNull();
    expect(calls[0]?.meta).toEqual({ requestId: 'mcp.sign-in:abc', raiseKey: 'mcp.sign-in:abc' });
    expect(calls[0]?.input).toMatchObject({ kind: 'task', raisedBy: 'daemon', about: { kind: 'machine' } });
    expect(JSON.parse(calls[0]?.input.context as string)).toEqual({ server: 'linear' });
  });

  test('a repeat of the same key finds the open request; any other failure raises nothing; no Asks port is a quiet no', async () => {
    const find = async () => ({ rows: [{ id: 'A3' }] }) as never;
    const conflict = new AsksSignIn(() => ({
      raise: async () => {
        throw new AskConflictError('same key');
      },
      close: async () => undefined as never,
      find,
    }));
    expect(await conflict.raise(request)).toBe('A3');
    expect(await conflict.recover(request.key)).toBe('A3');
    const broken = new AsksSignIn(() => ({
      raise: async () => {
        throw new Error('asks down');
      },
      close: async () => undefined as never,
      find,
    }));
    expect(await broken.raise(request)).toBeUndefined();
    const lost = new AsksSignIn(() => ({
      raise: async () => {
        throw new AskConflictError('same key');
      },
      close: async () => undefined as never,
      find: async () => {
        throw new Error('find down');
      },
    }));
    expect(await lost.raise(request)).toBeUndefined();
    expect(await lost.recover(request.key)).toBeUndefined();
    const none = new AsksSignIn(() => undefined);
    expect(await none.raise(request)).toBeUndefined();
    expect(await none.recover(request.key)).toBeUndefined();
    await none.close('A1', 'note');
  });

  test('withdraws a request by its id, and ignores one that is not an id or an Asks port that is not there', async () => {
    const closed: unknown[] = [];
    const adapter = new AsksSignIn(() => ({
      raise: async () => 'A1' as never,
      close: async (id: never, input: never, meta: never) => {
        closed.push({ id, input, meta });
        return undefined as never;
      },
      find: async () => ({ rows: [] }) as never,
    }));
    await adapter.close('A9', 'done');
    await adapter.close('not-an-id', 'done');
    expect(closed).toEqual([
      { id: 'A9', input: { reason: 'withdrawn', note: 'done' }, meta: { requestId: 'mcp.sign-in.close:A9' } },
    ]);
    const failing = new AsksSignIn(() => ({
      raise: async () => 'A1' as never,
      close: async () => {
        throw new Error('down');
      },
      find: async () => ({ rows: [] }) as never,
    }));
    await failing.close('A9', 'done');
  });
});

describe('the ledger file', () => {
  const stateWith = (read: unknown) => {
    const written: unknown[] = [];
    return {
      state: {
        read: async () => read,
        write: async (_d: unknown, value: unknown) => void written.push(value),
      } as never,
      written,
    };
  };

  test('reads what is there, an empty ledger when nothing is, and raises when the file will not read', async () => {
    const some: McpSignInAsksFile = { format: 1, episodes: [{ server: 'a', reason: 'refused', since: 1 }] };
    expect(await new StateSignInAsks(stateWith({ ok: true, value: some }).state).read()).toEqual(some);
    expect(await new StateSignInAsks(stateWith({ ok: true, value: undefined }).state).read()).toEqual(
      EMPTY_MCP_SIGN_IN_ASKS,
    );
    await expect(new StateSignInAsks(stateWith({ ok: false }).state).read()).rejects.toThrow('can read');
  });

  test('writes through the state port', async () => {
    const { state, written } = stateWith({ ok: true });
    await new StateSignInAsks(state).write(EMPTY_MCP_SIGN_IN_ASKS);
    expect(written).toEqual([EMPTY_MCP_SIGN_IN_ASKS]);
  });
});

describe('the request, wired', () => {
  function wired(failRaise = false) {
    const raised: unknown[] = [];
    const closed: unknown[] = [];
    const warned: string[] = [];
    let file: McpSignInAsksFile = EMPTY_MCP_SIGN_IN_ASKS;
    const feature = signInAsksFeature({
      kernel: {
        clock: { nowMs: () => 5 },
        log: { warn: (line: string) => void warned.push(line) },
        state: {
          read: async () => ({ ok: true, value: file }),
          write: async (_def: unknown, value: McpSignInAsksFile) => {
            file = value;
          },
        },
      } as never,
      asks: () => ({
        raise: async (input: never) => {
          raised.push(input);
          if (failRaise) throw new Error('asks down');
          return 'A1' as never;
        },
        close: async (id: never) => void closed.push(id),
        find: async () => ({ rows: [] }) as never,
      }),
      nameOf: server => server,
    });
    return { feature, raised, closed, warned, file: () => file };
  }

  test('a launch and a refusal return at once, raise one request, and the sign-in withdraws it', async () => {
    const t = wired();
    t.feature.leftOut('linear');
    t.feature.refused('linear');
    await settle();
    expect(t.raised).toHaveLength(1);
    await t.feature.signedIn('linear');
    expect(t.closed).toEqual(['A1']);
    expect(t.file().episodes).toEqual([]);
  });

  test('a ledger that cannot be written is said in the log, never thrown at a launch or a sign-in', async () => {
    const warned: string[] = [];
    const feature = signInAsksFeature({
      kernel: {
        clock: { nowMs: () => 5 },
        log: { warn: (line: string) => void warned.push(line) },
        state: {
          read: async () => ({ ok: true, value: EMPTY_MCP_SIGN_IN_ASKS }),
          write: async () => {
            throw new Error('disk full');
          },
        },
      } as never,
      asks: () => undefined,
      nameOf: server => server,
    });
    feature.leftOut('linear');
    await expect(feature.refused('linear')).rejects.toThrow('disk full');
    await settle();
    expect(warned).toEqual(['the sign-in request could not be raised']);
    // A sign-in on an unwritable ledger of one open episode: nothing to withdraw.
    await feature.signedIn('linear');
  });

  test('a refusal alone raises one; and an Asks port that is down is not an error anyone sees', async () => {
    const refused = wired();
    refused.feature.refused('slack');
    await settle();
    expect(refused.raised).toHaveLength(1);
    const down = wired(true);
    down.feature.leftOut('slack');
    await settle();
    expect(down.warned).toEqual([]);
  });
});
