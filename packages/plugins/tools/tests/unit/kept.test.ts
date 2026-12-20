import { describe, expect, test } from 'bun:test';
import type { KeptBuildsFile } from '../../contract/index.ts';
import type { ToolFlake } from '../../daemon/lib/ports.ts';
import { buildKey, KeptBuilds } from '../../daemon/lib/update/kept.ts';
import { LOCK } from './support.ts';

const jq: ToolFlake = { ref: 'nixpkgs#jq', lock: LOCK };
const gh: ToolFlake = { ref: `github:NixOS/nixpkgs/${'a'.repeat(40)}#gh`, lock: `sha256-${'+/'.repeat(21)}B=` };
const own: ToolFlake = { ref: 'github:kirin/aws-login', lock: `sha256-${'C'.repeat(43)}=` };

function keptWorld(stored: KeptBuildsFile['builds'] = []) {
  let file = stored;
  const writes: KeptBuildsFile['builds'][] = [];
  const restored: (readonly [string, string])[] = [];
  const folders = new Set<string>();
  const state = {
    building: [] as ToolFlake[],
    gone: new Set<string>(),
    broken: false,
    warned: [] as string[],
    retained: false,
    resweeps: 0,
    forgotten: [] as string[],
  };
  const kept = new KeptBuilds({
    store: {
      read: async () => file,
      write: async builds => {
        if (state.broken) throw new Error('disk full');
        file = builds;
        writes.push(builds);
      },
    },
    folders: {
      link: async key => {
        folders.add(key);
        return `/builds/${key}/out`;
      },
      list: async () => [...folders],
      drop: async key => void folders.delete(key),
    },
    facts: {
      version: async flake => (flake.ref === 'nixpkgs#jq' ? '1.7.1' : undefined),
      present: async out => !state.gone.has(out),
    },
    programs: () => ({
      restore: (flake, out) => void restored.push([flake.ref, out]),
      building: () => state.building,
      forget: flake => void state.forgotten.push(flake.ref),
    }),
    warn: line => void state.warned.push(line),
    retained: async () => state.retained,
    resweep: () => {
      state.resweeps += 1;
    },
  });
  return { kept, writes, restored, folders, state, file: () => file };
}

describe('the built programs Tools keeps', () => {
  test('a removal-protected build queues one fresh sweep when it settles, then releases its root and record', async () => {
    const w = keptWorld();
    await w.kept.link(gh);
    w.state.building = [gh];
    await w.kept.sweep([]);
    expect(w.folders.has(buildKey(gh))).toBe(true);
    await w.kept.built(gh, '/nix/store/gh');
    w.state.building = [];
    w.kept.settled(jq);
    w.kept.settled(gh);
    w.kept.settled(gh);
    expect(w.state.resweeps).toBe(1);
    await w.kept.sweep([]);
    expect([...w.folders]).toEqual([]);
    expect(w.file()).toEqual([]);
    expect(w.state.forgotten).toEqual([gh.ref]);
  });

  test('a pending transaction and a held install keep roots; the fresh sweep uses the latest wants', async () => {
    const w = keptWorld();
    await w.kept.link(jq);
    await w.kept.built(jq, '/nix/store/jq');
    const release = await w.kept.lease();
    await w.kept.sweep([]);
    expect(w.file()).toHaveLength(1);
    release();
    release();
    expect(w.state.resweeps).toBe(1);
    w.state.retained = true;
    await w.kept.sweep([]);
    expect(w.folders.has(buildKey(jq))).toBe(true);
    w.state.retained = false;
    await w.kept.sweep([jq]);
    expect(w.file()).toHaveLength(1);
    await w.kept.sweep([]);
    expect(w.file()).toEqual([]);
  });

  test('each flake has a folder of its own, named for its content and what is built from it', () => {
    expect(buildKey(jq)).toBe(`${'A'.repeat(43)}.jq`);
    expect(buildKey(gh)).toBe(`${'-_'.repeat(21)}B.gh`);
    expect(buildKey(own)).toBe('C'.repeat(43));
    expect(buildKey({ ...own, ref: 'github:kirin/x#a b' })).toBe(`${'C'.repeat(43)}.a-b`);
  });

  test('a build is linked, recorded with its version when Nix can say, and named from the record after', async () => {
    const w = keptWorld();
    expect(await w.kept.link(jq)).toBe(`/builds/${buildKey(jq)}/out`);
    await w.kept.built(jq, '/nix/store/jq');
    await w.kept.built(own, '/nix/store/aws');
    expect(w.file()).toEqual([
      { ref: jq.ref, lock: jq.lock, out: '/nix/store/jq', version: '1.7.1' },
      { ref: own.ref, lock: own.lock, out: '/nix/store/aws' },
    ]);
    expect(w.kept.version(jq)).toBe('1.7.1');
    expect(w.kept.version(own)).toBeUndefined();
  });

  test('after a restart what is still on disk is usable at once, and what is gone is dropped', async () => {
    const w = keptWorld([
      { ref: jq.ref, lock: jq.lock, out: '/nix/store/jq', version: '1.7.1' },
      { ref: own.ref, lock: own.lock, out: '/nix/store/gone' },
    ]);
    w.state.gone.add('/nix/store/gone');
    await w.kept.restore();
    expect(w.restored).toEqual([['nixpkgs#jq', '/nix/store/jq']]);
    expect(w.kept.version(jq)).toBe('1.7.1');
    expect(w.file().map(build => build.out)).toEqual(['/nix/store/jq']);
    const same = keptWorld(w.file());
    await same.kept.restore();
    expect(same.writes).toEqual([]);
  });

  test('a program that did not start is no longer recorded; a record that cannot be saved is said', async () => {
    const w = keptWorld();
    await w.kept.built(jq, '/nix/store/jq');
    await w.kept.built(own, '/nix/store/aws');
    w.kept.forgotten(jq);
    w.kept.forgotten(gh);
    await Bun.sleep(1);
    expect(w.file().map(build => build.ref)).toEqual([own.ref]);
    w.state.broken = true;
    w.kept.forgotten(own);
    await Bun.sleep(1);
    expect(w.state.warned).toEqual(['Tools: could not record a lost build']);
  });

  test('a sweep lets go of what no project asks for, and never of one being built', async () => {
    const w = keptWorld();
    for (const flake of [jq, gh, own]) await w.kept.link(flake);
    await w.kept.built(jq, '/nix/store/jq');
    await w.kept.built(own, '/nix/store/aws');
    w.state.building = [gh];
    await w.kept.sweep([jq]);
    expect([...w.folders]).toEqual([buildKey(jq), buildKey(gh)]);
    expect(w.file().map(build => build.ref)).toEqual([jq.ref]);
    const writes = w.writes.length;
    await w.kept.sweep([jq]);
    expect(w.writes).toHaveLength(writes);
  });
});
