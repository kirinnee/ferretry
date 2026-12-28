import { describe, expect, test } from 'bun:test';
import type { FencedPath, FerretId, KernelPorts } from '@ferretry/kernel/contract';
import { sampleLaunchSpec } from '@ferretry/core-ferrets/contract/testing';
import { ok } from '@ferretry/std';
import { HARNESS_KEYS } from '../../contract/index.ts';
import { ferretryHomes } from '../../daemon/lib/home.ts';

/** A roots port that places every handle at `/<root>/<subfolder>` and records what is made private, made, or written. */
function recordingRoots() {
  const privateFolders: string[] = [];
  const madeFolders: string[] = [];
  const written: string[] = [];
  const roots = {
    root(name: string, scope?: { readonly subfolder?: string }) {
      const base = scope?.subfolder === undefined ? `/${name}` : `/${name}/${scope.subfolder}`;
      return {
        resolve: (relative: string) => ok((relative === '' ? base : `${base}/${relative}`) as FencedPath),
        ensurePrivateDirectory: async (path: string) => void privateFolders.push(path),
        makeDirectory: async (path: string) => void madeFolders.push(path),
        writeText: async (path: string) => void written.push(path),
        lstat: async () => undefined,
        list: async () => [],
      };
    },
  };
  return { kernel: { roots } as unknown as Pick<KernelPorts, 'roots'>, privateFolders, madeFolders, written };
}

const FERRET = 'f1' as FerretId;
const overlaps = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

describe('a ferret’s home is per harness key', () => {
  test('the two keys name homes that neither equal nor contain one another, for one ferret', async () => {
    const { kernel } = recordingRoots();
    const free = await ferretryHomes(kernel, HARNESS_KEYS.free).homeFor(FERRET);
    const strict = await ferretryHomes(kernel, HARNESS_KEYS.strict).homeFor(FERRET);
    expect(String(free)).toBe(`/agent-homes/${HARNESS_KEYS.free}/f1`);
    expect(String(strict)).toBe(`/agent-homes/${HARNESS_KEYS.strict}/f1`);
    expect(overlaps(free, strict)).toBe(false);
  });

  test('prepareHome makes the key folder and then the ferret’s folder private before anything is written in it', async () => {
    for (const key of Object.values(HARNESS_KEYS)) {
      const world = recordingRoots();
      const homes = ferretryHomes(world.kernel, key);
      const home = await homes.homeFor(FERRET);
      const plan = await homes.prepareHome({ ...sampleLaunchSpec(key), home, instructions: [], parts: [] }, undefined);
      expect(world.privateFolders).toEqual([`/agent-homes/${key}`, `/agent-homes/${key}/f1`]);
      expect(world.madeFolders).toContain(`${home}/apps`);
      expect(plan.files.map(String)).toEqual([`${home}/AGENTS.md`]);
    }
  });
});

describe('the ferret’s own folder for things thrown away', () => {
  test('is listed and emptied below that ferret’s home; what is no plain folder holds nothing', async () => {
    const removed: string[] = [];
    const made: string[] = [];
    const kinds: Record<string, string> = {
      '/agent-homes/ferretry-free': 'directory',
      '/agent-homes/ferretry-free/f1/tmp': 'directory',
    };
    const kernel = {
      roots: {
        root: (name: string, scope?: { readonly subfolder?: string }) => {
          const base = scope?.subfolder === undefined ? `/${name}` : `/${name}/${scope.subfolder}`;
          return {
            resolve: (relative: string) => ok(`${base}/${relative}` as FencedPath),
            lstat: async (path: string) => (kinds[path] === undefined ? undefined : { kind: kinds[path] }),
            list: async (path: string) => [`in ${path}`],
            remove: async (path: string) => void removed.push(path),
            makeDirectory: async (path: string) => void made.push(path),
          };
        },
      },
    } as unknown as Pick<KernelPorts, 'roots'>;
    const homes = ferretryHomes(kernel, HARNESS_KEYS.free);
    expect(await homes.ferrets()).toEqual(['in /agent-homes/ferretry-free']);
    expect(await homes.scratchOf('f1')).toEqual(['in /agent-homes/ferretry-free/f1/tmp']);
    expect(await homes.scratchOf('f2')).toEqual([]);
    expect(await ferretryHomes(kernel, HARNESS_KEYS.strict).ferrets()).toEqual([]);
    await homes.clearScratch('f1');
    expect([removed, made]).toEqual([['/agent-homes/ferretry-free/f1/tmp'], ['/agent-homes/ferretry-free/f1/tmp']]);
  });
});

describe('prepareHome refusals', () => {
  test('a model that is not a plain id is refused before anything is made', async () => {
    const world = recordingRoots();
    const homes = ferretryHomes(world.kernel, HARNESS_KEYS.free);
    const home = await homes.homeFor(FERRET);
    await expect(
      homes.prepareHome({ ...sampleLaunchSpec(HARNESS_KEYS.free), home, model: '--bad' }, undefined),
    ).rejects.toThrow('plain id');
    expect(world.privateFolders).toEqual([]);
  });

  test('a provider plan is written private beside the instructions', async () => {
    const world = recordingRoots();
    const homes = ferretryHomes(world.kernel, HARNESS_KEYS.strict);
    const home = await homes.homeFor(FERRET);
    const plan = await homes.prepareHome(
      { ...sampleLaunchSpec(HARNESS_KEYS.strict), home },
      { wire: 'anthropic-messages', keyVar: 'K', baseUrlVar: 'B' },
    );
    expect(plan.files).toHaveLength(2);
  });
});
