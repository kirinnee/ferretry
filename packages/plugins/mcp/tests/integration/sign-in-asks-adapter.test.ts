import { describe, expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { EMPTY_MCP_SIGN_IN_ASKS, type McpSignInAsksFile } from '../../contract/index.ts';
import { AsksSignIn, StateSignInAsks } from '../../daemon/adapters/sign-in-asks.ts';

/** The two ports of the "Sign in again" request against the Asks conformance store: every answer they give, in one file. */
const request = (key: string) => ({
  key,
  server: 'linear',
  title: 'Sign in again: linear',
  why: 'A ferret needs linear, but no sign-in is held for it.',
  howToResolve: 'Open Settings › Sign-ins',
});
const down = async (): Promise<never> => {
  throw new Error('Asks is down');
};

describe('the sign-in request on the Asks port', () => {
  test('one key is one request: raised about the machine, found again, withdrawn once', async () => {
    const store = new StubAsksV2Store();
    const adapter = new AsksSignIn(() => store.view('mcp'));
    expect(await adapter.recover('mcp.sign-in:a')).toBeNull();
    const id = await adapter.raise(request('mcp.sign-in:a'));
    expect(id).toBeDefined();
    expect(await adapter.raise(request('mcp.sign-in:a'))).toBe(id);
    expect(store.asks.size).toBe(1);
    expect(await store.view('mcp').show(id as never)).toMatchObject({ about: { kind: 'machine' }, raisedBy: 'daemon' });
    expect(await adapter.recover('mcp.sign-in:a')).toEqual({
      key: 'mcp.sign-in:a',
      id: id as string,
      suppressed: false,
    });
    expect(await adapter.close(id as string, 'Signed in.')).toBe(true);
    // A closed request is still found by its key, as one that must not be raised again; the open list no longer has it.
    expect(await adapter.recover('mcp.sign-in:a')).toMatchObject({ suppressed: true });
    expect(await adapter.open()).toEqual([]);
  });

  test('the same key with other words is refused by Asks, and the first request is found instead of a second', async () => {
    const store = new StubAsksV2Store();
    const view = store.view('mcp');
    const id = await new AsksSignIn(() => view).raise(request('mcp.sign-in:a'));
    const other = { ...request('mcp.sign-in:a'), title: 'Other words' };
    expect(await new AsksSignIn(() => view).raise(other)).toBe(id);
    expect(store.asks.size).toBe(1);
    // Refused, and the search for the first one fails too: nothing is claimed.
    const blind = new AsksSignIn(() => ({
      raise: (...args) => view.raise(...args),
      close: (...args) => view.close(...args),
      show: ask => view.show(ask),
      find: down,
    }));
    expect(await blind.raise(other)).toBeUndefined();
  });

  test('the open list walks every page, keeps only our keys and says which request is snoozed', async () => {
    const store = new StubAsksV2Store();
    const view = store.view('mcp');
    const adapter = new AsksSignIn(() => view);
    const first = (await adapter.raise(request('mcp.sign-in:a'))) as string;
    const second = (await adapter.raise(request('mcp.sign-in:b'))) as string;
    await store
      .view('host')
      .snooze(second as never, { until: '2099-01-01T00:00:00Z' as never }, { requestId: 'owner' });
    const cursors: (string | undefined)[] = [];
    const paged = new AsksSignIn(() => ({
      raise: (...args) => view.raise(...args),
      close: (...args) => view.close(...args),
      // One row a page; the second page also names a request that is gone by the time it is read.
      show: async ask => (String(ask) === 'A99' ? undefined : await view.show(ask)),
      find: async query => {
        cursors.push(query.cursor);
        const all = await view.find({ ...query, cursor: undefined });
        const page = query.cursor === undefined ? all.rows.slice(0, 1) : all.rows.slice(1);
        return {
          ...all,
          rows: query.cursor === undefined ? page : [...page, { ...all.rows[0]!, id: 'A99' as never }],
          next: query.cursor === undefined ? 'page-2' : null,
        } as never;
      },
    }));
    const rows = await paged.open();
    expect(cursors).toEqual([undefined, 'page-2']);
    expect([...(rows ?? [])].sort((a, b) => a.key.localeCompare(b.key))).toEqual([
      { key: 'mcp.sign-in:a', id: first, suppressed: false },
      { key: 'mcp.sign-in:b', id: second, suppressed: true },
    ]);
  });

  test('with no Asks, or with Asks down, nothing is claimed and nothing throws', async () => {
    for (const adapter of [
      new AsksSignIn(() => undefined),
      new AsksSignIn(() => ({ raise: down, close: down, find: down, show: down })),
    ]) {
      expect(await adapter.raise(request('mcp.sign-in:a'))).toBeUndefined();
      expect(await adapter.recover('mcp.sign-in:a')).toBeUndefined();
      expect(await adapter.open()).toBeUndefined();
      expect(await adapter.close('A1', 'n')).toBe(false);
      expect(await adapter.close('not an id', 'n')).toBe(false);
    }
  });
});

test('the index starts empty, keeps what was written, and an unreadable file is an error, never an empty index', async () => {
  let file: McpSignInAsksFile | undefined;
  let readable = true;
  const index = new StateSignInAsks({
    read: async () => (readable ? { ok: true, value: file } : { ok: false }),
    write: async (_definition: unknown, value: McpSignInAsksFile) => {
      file = value;
    },
  } as never);
  expect(await index.read()).toEqual(EMPTY_MCP_SIGN_IN_ASKS);
  const next: McpSignInAsksFile = { ...EMPTY_MCP_SIGN_IN_ASKS, open: { 'mcp.sign-in:a': 'A1' } };
  await index.write(next);
  expect(await index.read()).toEqual(next);
  readable = false;
  await expect(index.read()).rejects.toThrow('sign-in-asks.json');
});
