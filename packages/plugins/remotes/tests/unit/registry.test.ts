import { describe, expect, test } from 'bun:test';
import { LINK_CLOSES } from '../../contract/index.ts';
import { type LinkClose, type LiveWorker, WorkerRegistry } from '../../daemon/lib/registry.ts';

function worker(id: string, ended: LinkClose[] = []): LiveWorker {
  return {
    id,
    name: `box ${id}`,
    capabilities: ['android'],
    relay: true,
    linkedAt: '2026-12-19T09:00:00.000Z',
    bytes: {} as LiveWorker['bytes'],
    lane: () => ({}) as ReturnType<LiveWorker['lane']>,
    end: close => ended.push(close),
  };
}

describe('the registry of live workers', () => {
  test('refuses a worker whose name is another live worker’s id, and lets that id stay its own worker’s', () => {
    const registry = new WorkerRegistry();
    registry.admit(worker('a'), () => undefined);
    const welcomed: string[] = [];
    const liar = registry.admit({ ...worker('b'), name: 'a' }, () => welcomed.push('b'));
    expect(liar).toEqual({ ok: false, close: LINK_CLOSES.nameIsAnId });
    expect(welcomed).toEqual([]);
    expect(registry.list().map(entry => entry.id)).toEqual(['a']);
    // The worker may of course call itself what it likes when nobody else has that id.
    expect(registry.admit({ ...worker('c'), name: 'zzz' }, () => undefined).ok).toBe(true);
  });

  test('lists the workers whose links are up, in the order they came up, and forgets one that goes', () => {
    const registry = new WorkerRegistry();
    const a = registry.admit(worker('a'), () => undefined);
    registry.admit(worker('b'), () => undefined);
    expect(registry.list().map(entry => entry.id)).toEqual(['a', 'b']);
    if (a.ok) a.release();
    expect(registry.list().map(entry => entry.id)).toEqual(['b']);
  });

  test('says welcome before any listener hears of the worker, so a bus listener sees the worker already welcomed', () => {
    const registry = new WorkerRegistry();
    const order: string[] = [];
    registry.onLinked(() => order.push('listener'));
    registry.admit(worker('a'), () => order.push('welcome'));
    expect(order).toEqual(['welcome', 'listener']);
  });

  test('a worker that links again replaces its older link, which is ended; the old link cannot remove the new one', () => {
    const registry = new WorkerRegistry();
    const endedOlder: LinkClose[] = [];
    const older = registry.admit(worker('a', endedOlder), () => undefined);
    const newer = worker('a');
    registry.admit(newer, () => undefined);
    expect(endedOlder).toEqual([LINK_CLOSES.replaced]);
    if (older.ok) older.release();
    expect(registry.get('a')).toBe(newer);
  });

  test('a new worker past the cap is refused, and one already linked is never turned away by it', () => {
    const registry = new WorkerRegistry(1);
    expect(registry.admit(worker('a'), () => undefined).ok).toBe(true);
    const refused = registry.admit(worker('b'), () => undefined);
    expect(refused).toEqual({ ok: false, close: LINK_CLOSES.full });
    expect(registry.admit(worker('a'), () => undefined).ok).toBe(true);
    expect(registry.list().map(entry => entry.id)).toEqual(['a']);
  });

  test('ending a worker closes its link with the close given, and says whether it had one', () => {
    const registry = new WorkerRegistry();
    const ended: LinkClose[] = [];
    registry.admit(worker('a', ended), () => undefined);
    expect(registry.end('a', LINK_CLOSES.revoked)).toBe(true);
    expect(ended).toEqual([LINK_CLOSES.revoked]);
    expect(registry.list()).toEqual([]);
    expect(registry.end('a', LINK_CLOSES.revoked)).toBe(false);
  });

  test('a listener that throws does not stop the others', () => {
    const registry = new WorkerRegistry();
    const heard: string[] = [];
    registry.onLinked(() => {
      throw new Error('boom');
    });
    registry.onLinked(entry => heard.push(entry.id));
    expect(registry.admit(worker('a'), () => undefined).ok).toBe(true);
    expect(heard).toEqual(['a']);
  });

  test('live() hands back the workers whose links are up, with their links, in the order they came up, and not one that went', () => {
    const registry = new WorkerRegistry();
    const a = worker('a');
    const b = worker('b');
    const admitted = registry.admit(a, () => undefined);
    registry.admit(b, () => undefined);
    expect(registry.live()).toEqual([a, b]);
    if (admitted.ok) admitted.release();
    expect(registry.live()).toEqual([b]);
  });
});
