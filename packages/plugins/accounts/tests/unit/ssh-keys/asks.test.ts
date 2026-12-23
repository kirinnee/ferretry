import { describe, expect, test } from 'bun:test';
import { SshGrantAsksAdapter } from '../../../daemon/lib/ssh-keys/asks.ts';

const ASK = 'A42';
const card = {
  key: 'accounts.ssh-grant:F1:ss_00000001:0',
  ferretDoes: 'wants a key',
  why: 'w',
  context: 'c',
  howToResolve: 'h',
};

function adapter(over: { raised?: unknown; show?: unknown; consumed?: boolean | Error } = {}) {
  const raises: unknown[] = [];
  const closes: unknown[][] = [];
  const asks = {
    raise: async (...args: unknown[]) => {
      raises.push(args);
      return 'raised' in over ? over.raised : { ok: true, id: ASK, ferret: 'F1' };
    },
    close: async (...args: unknown[]) => void closes.push(args),
  };
  const reads = {
    show: async () => ('show' in over ? over.show : { state: 'open', version: 3, at: '2026-12-21T09:00:00Z' }),
    closeIfRevision: async () => {
      if (over.consumed instanceof Error) throw over.consumed;
      return { consumed: over.consumed ?? true };
    },
  };
  return { raises, closes, port: new SshGrantAsksAdapter(asks as never, reads as never) };
}

describe('the SSH key request’s ask', () => {
  test('raises a standing task under its own key and answers the ask’s id, or the refusal in words', async () => {
    const t = adapter();
    expect(await t.port.raise('F1', card)).toEqual({ ok: true, id: ASK });
    expect(t.raises[0]).toMatchObject([
      'F1',
      { key: card.key, kind: 'task', standing: true, ferretDoes: 'wants a key', why: 'w' },
    ]);
    expect(await adapter({ raised: { ok: false, message: 'asks is off' } }).port.raise('F1', card)).toEqual({
      ok: false,
      message: 'asks is off',
    });
  });

  test('closes with the daemon’s words, and says whether THIS call consumed the revision the owner saw', async () => {
    const t = adapter();
    await t.port.close(ASK, 'source-gone', 'The ferret stopped.');
    expect(t.closes).toHaveLength(1);
    expect(await t.port.closeIfRevision(ASK, 3, 'withdrawn', 'yes')).toBe(true);
    expect(await adapter({ consumed: false }).port.closeIfRevision(ASK, 3, 'withdrawn', 'yes')).toBe(false);
    expect(await adapter({ consumed: new Error('down') }).port.closeIfRevision(ASK, 3, 'withdrawn', 'yes')).toBe(false);
    expect(await t.port.closeIfRevision('not an ask id', 3, 'withdrawn', 'yes')).toBe(false);
  });

  test('reads an open card’s revision and time, and nothing for one that is closed, gone or not an id', async () => {
    expect(await adapter().port.read(ASK)).toEqual({ revision: 3, raisedAt: '2026-12-21T09:00:00Z' });
    expect(await adapter({ show: { state: 'answered', version: 4, at: 'x' } }).port.read(ASK)).toBeUndefined();
    expect(await adapter({ show: undefined }).port.read(ASK)).toBeUndefined();
    expect(await adapter().port.read('nope')).toBeUndefined();
  });
});
