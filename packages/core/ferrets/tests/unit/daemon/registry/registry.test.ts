import { describe, expect, test } from 'bun:test';
import type { BearerDigest } from '@ferretry/core-gate/contract';
import type { Instant } from '@ferretry/std';
import type { FerretId, FerretRecord, FerretsApi } from '../../../../contract/index.ts';
import { mayTouchConformance, T0, workFoldersConformance } from '../../../../contract/testing/index.ts';
import { ConditionalFleetList, entityTag } from '../../../../daemon/lib/fleet-list/conditional.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import { FerretTokenDirectory, issueToken, tokenDigest } from '../../../../daemon/lib/tokens/tokens.ts';
import { RegistryWorkFolders } from '../../../../daemon/lib/work-folders/work-folders.ts';

const record = (id: string, parent?: string, folder = `/work/${id}`): FerretRecord => ({
  format: 1,
  id: id as FerretId,
  name: id,
  ...(parent === undefined ? {} : { parent: parent as FerretId }),
  role: parent === undefined ? 'lead' : 'helper',
  harness: 'claude-code',
  runner: 'tmux',
  folder,
  state: 'working',
  createdAt: T0,
  stateAt: T0,
});

mayTouchConformance('FerretRegistry', () => {
  const registry = new FerretRegistry();
  return {
    ferrets: { mayTouch: (a: FerretId, b: FerretId) => registry.mayTouch(a, b) } as FerretsApi,
    add: (id, parent) => registry.put(record(id, parent)),
  };
});

workFoldersConformance('RegistryWorkFolders', () => {
  const registry = new FerretRegistry([record('f1', undefined, '/work/project')]);
  return { folders: new RegistryWorkFolders(registry), ferret: 'f1' as FerretId, folder: '/work/project' };
});

describe('lineage', () => {
  test('G43 an unknown ferret, a cycle and a chain past the depth limit are never an ancestor', () => {
    const chain = Array.from({ length: 20 }, (_, index) =>
      record(`c${index}`, index === 0 ? undefined : `c${index - 1}`),
    );
    const registry = new FerretRegistry([...chain, record('x', 'y'), record('y', 'x')]);
    expect(registry.mayTouch('c0' as FerretId, 'c5' as FerretId)).toBe(true);
    expect(registry.mayTouch('c0' as FerretId, 'c19' as FerretId)).toBe(false);
    expect(registry.mayTouch('x' as FerretId, 'y' as FerretId)).toBe(true);
    expect(registry.isAncestorOf('nobody' as FerretId, 'x' as FerretId)).toBe(false);
  });

  test('a summary is the same object while its record has not moved', () => {
    const registry = new FerretRegistry([record('a'), record('b')]);
    const [a] = registry.list();
    registry.put(record('b'));
    expect(registry.list()[0]).toBe(a as never);
  });
});

describe('ferret tokens', () => {
  test('a token is fys_ and 43 base64url characters; only its digest is kept', () => {
    const issued = issueToken('f1' as FerretId, T0 as Instant);
    expect(issued.token).toMatch(/^fys_[A-Za-z0-9_-]{43}$/u);
    expect(issued.entry.digest).toBe(tokenDigest(issued.token));
    expect(JSON.stringify(issued.entry)).not.toContain('fys_');
  });

  test('the directory names a ferret by digest; a new token revokes the old one; revoke ends it', () => {
    const directory = new FerretTokenDirectory();
    const first = issueToken('f1' as FerretId, T0 as Instant);
    directory.add(first.entry);
    expect(directory.ferretFor(first.entry.digest as BearerDigest)).toBe('f1' as FerretId);
    const second = issueToken('f1' as FerretId, T0 as Instant);
    directory.add(second.entry);
    expect(directory.ferretFor(first.entry.digest as BearerDigest)).toBeUndefined();
    expect(directory.ferretFor(second.entry.digest as BearerDigest)).toBe('f1' as FerretId);
    const before = directory.generation();
    expect(directory.revoke('f1' as FerretId, T0 as Instant)).toBe(true);
    expect(directory.generation()).toBeGreaterThan(before);
    expect(directory.ferretFor(second.entry.digest as BearerDigest)).toBeUndefined();
    expect(directory.ferretFor('zz' as BearerDigest)).toBeUndefined();
  });
});

describe('the conditional fleet list', () => {
  test('R501 the tag is a digest of the body; R503 the same objects answer 304 without rendering again', () => {
    const registry = new FerretRegistry([record('a')]);
    const list = new ConditionalFleetList();
    const first = list.answer(registry.list(), undefined);
    expect(first.headers.get('etag')).toBe(entityTag(first.body));
    const second = list.answer(registry.list(), first.headers.get('etag'));
    expect(second.status).toBe(304);
    expect(list.answer(registry.list(), `W/${first.headers.get('etag')}`).status).toBe(304);
    registry.put({ ...record('a'), name: 'renamed' });
    const moved = list.answer(registry.list(), first.headers.get('etag'));
    expect(moved.status).toBe(200);
    expect(moved.headers.get('etag')).not.toBe(first.headers.get('etag'));
  });
});

describe('the conditional fleet list names the daemon build', () => {
  test('the same fleet under another build is a 200 with the body; under the same build a 304', () => {
    const registry = new FerretRegistry([record('a')]);
    const list = new ConditionalFleetList();
    const held = list.answer(registry.list(), undefined, '5.0.0+aaa').headers.get('etag');
    expect(list.answer(registry.list(), held, '5.0.0+aaa').status).toBe(304);
    const upgraded = list.answer(registry.list(), held, '5.0.0+bbb');
    expect(upgraded.status).toBe(200);
    expect(upgraded.body).not.toBe('');
    expect(upgraded.headers.get('etag')).not.toBe(held);
  });
});

describe('the summary carries what the ferret was launched with', () => {
  test('model, effort and fast come from its details; a ferret without them shows none', () => {
    const registry = new FerretRegistry([record('a'), record('b')]);
    registry.putDetails('a' as FerretId, { options: { model: 'opus', effort: 'high', fast: true } });
    expect(registry.summary('a' as FerretId)).toMatchObject({ model: 'opus', effort: 'high', fast: true });
    const bare = registry.summary('b' as FerretId);
    expect(bare?.effort).toBeUndefined();
    expect(bare?.fast).toBeUndefined();
  });
  test('secureBrowser comes from its details, so Browsers can read it; a ferret without it shows none', () => {
    const registry = new FerretRegistry([record('a'), record('b')]);
    registry.putDetails('a' as FerretId, { options: { secureBrowser: true } });
    expect(registry.summary('a' as FerretId)).toMatchObject({ secureBrowser: true });
    expect(registry.summary('b' as FerretId)?.secureBrowser).toBeUndefined();
  });
});

describe('the summary carries what the ferret was started for', () => {
  test('W-09 the purpose comes from its details; a ferret that named none shows none, never a guess', () => {
    const registry = new FerretRegistry([record('a'), record('b')]);
    registry.putDetails('a' as FerretId, { options: { purpose: 'planning' } });
    expect(registry.summary('a' as FerretId)?.purpose).toBe('planning');
    registry.putDetails('b' as FerretId, { options: { model: 'opus' } });
    expect(registry.summary('b' as FerretId)?.purpose).toBeUndefined();
  });
});

describe('the summary names how interactive the ferret is (the Agents filter and Clear all from agent ferrets read it)', () => {
  test('a converted ferret, whose record has no mode, shows the mode its details were started with', () => {
    const registry = new FerretRegistry([record('a'), record('b'), record('c')]);
    registry.putDetails('a' as FerretId, { options: { mode: 'auto' } });
    registry.putDetails('b' as FerretId, { options: { mode: 'interactive' } });
    expect(registry.summary('a' as FerretId)?.mode).toBe('auto');
    expect(registry.summary('b' as FerretId)?.mode).toBe('interactive');
    expect(registry.summary('c' as FerretId)?.mode).toBeUndefined();
  });

  test('the record’s own mode wins over the details', () => {
    const registry = new FerretRegistry([{ ...record('a'), mode: 'interactive' }]);
    registry.putDetails('a' as FerretId, { options: { mode: 'auto' } });
    expect(registry.summary('a' as FerretId)?.mode).toBe('interactive');
  });
});

describe('list({ live: true })', () => {
  test('answers the ferrets that are not stopped, in creation order, and follows a change of state', () => {
    const registry = new FerretRegistry([
      record('a'),
      { ...record('b'), state: 'stopped' },
      { ...record('c'), state: 'idle' },
    ]);
    expect(registry.list({ live: true }).map(summary => summary.id)).toEqual(['a', 'c'] as FerretId[]);
    expect(registry.list().map(summary => summary.id)).toEqual(['a', 'b', 'c'] as FerretId[]);
    registry.put({ ...record('a'), state: 'stopped' });
    registry.put({ ...record('b'), state: 'starting' });
    expect(registry.list({ live: true }).map(summary => summary.id)).toEqual(['b', 'c'] as FerretId[]);
    expect(registry.list({ live: true, state: 'idle' }).map(summary => summary.id)).toEqual(['c'] as FerretId[]);
  });
});

describe('list keeps its creation order until something moves', () => {
  /** Counts the comparisons the sort makes, by watching `localeCompare` (the only thing the order is made with). */
  const comparisons = <T>(run: () => T): { readonly value: T; readonly calls: number } => {
    const original = String.prototype.localeCompare;
    let calls = 0;
    String.prototype.localeCompare = function (this: string, ...args: Parameters<string['localeCompare']>) {
      calls += 1;
      return original.apply(this, args);
    };
    try {
      return { value: run(), calls };
    } finally {
      String.prototype.localeCompare = original;
    }
  };
  const at = (id: string, createdAt: string): FerretRecord => ({ ...record(id), createdAt: createdAt as Instant });

  test('a read between two changes sorts nothing, and a change is seen by the next read', () => {
    const registry = new FerretRegistry(
      Array.from({ length: 500 }, (_, index) => at(`f${index}`, `2026-12-0${(index % 9) + 1}T00:00:00.000Z`)),
    );
    const first = registry.list();
    expect(comparisons(() => registry.list()).calls).toBe(0);
    expect(comparisons(() => registry.list({ state: 'working' })).calls).toBe(0);

    registry.put(at('early', '2026-11-01T00:00:00.000Z'));
    expect(registry.list()[0]?.id).toBe('early' as FerretId);
    expect(registry.list()).toHaveLength(first.length + 1);

    registry.remove('early' as FerretId);
    expect(registry.list()[0]?.id).not.toBe('early' as FerretId);
    expect(registry.list()).toHaveLength(first.length);
    expect(registry.list().map(summary => summary.id)).toEqual(first.map(summary => summary.id));
  });
});
