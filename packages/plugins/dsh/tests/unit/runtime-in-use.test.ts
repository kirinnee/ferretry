import { describe, expect, test } from 'bun:test';
import { definePort, type FerretId, type KernelPorts } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost, testProcessTable } from '@ferretry/kernel/testing';
import { minutes } from '@ferretry/std';
import manifest from '../../manifest.ts';
import { dshHomes } from '../../daemon/lib/home.ts';

/**
 * Which install folders a dsh still runs from, over the plugin's OWN manifest (its declared permission is what lets it ask): a home names
 * the folder its dsh was started from, and a live process has that home as its DSH_HOME.
 */
const RUNTIME = 'runtime-0123456789abcdef';
const FERRET = 'my0000-aaaaaaaa' as FerretId;
const Probe = definePort<{ kernel(): KernelPorts }>('kernel-probe');

/** Longer than a start takes: from then on a note alone keeps nothing. */
const LATER = minutes(10);

async function homesOver(table: { readonly home?: string; readonly listable?: boolean }) {
  const host = await testHost({
    plugins: [
      implementDaemon(
        definePlugin({
          id: manifest.id,
          title: manifest.title,
          version: manifest.version,
          api: manifest.api,
          core: false,
          kinds: [],
          provides: { probe: Probe },
          permissions: manifest.permissions,
        }),
        { build: ctx => ({ provides: { probe: { kernel: () => ctx.kernel } } }) },
      ),
    ],
    processes: testProcessTable({
      processes:
        table.home === undefined
          ? []
          : [{ pid: 4242, commandLine: 'node bin.js --profile acp', environment: { DSH_HOME: table.home } }],
      ...(table.listable === undefined ? {} : { listable: table.listable }),
    }),
  });
  const homes = dshHomes(host.provided(Probe).kernel(), '');
  return { host, homes };
}

/** Where the test world puts this ferret's home. */
async function homePath(): Promise<string> {
  const { host, homes } = await homesOver({});
  const home = await homes.homeFor(FERRET);
  await host.stop();
  return home;
}

describe('the install folder a running dsh keeps', () => {
  test('is in use while a process of the home that names it lives, and no other folder is', async () => {
    const { host, homes } = await homesOver({ home: await homePath() });
    await homes.noteRuntime(FERRET, RUNTIME);
    await host.clock.advance(LATER);
    expect(await homes.runtimeInUse(RUNTIME)).toBe(true);
    expect(await homes.runtimeInUse('runtime-ffffffffffffffff')).toBe(false);
    await host.stop();
  });

  test('is in use while a start may still be on its way, and not once that time is over with no process there', async () => {
    const { host, homes } = await homesOver({});
    await homes.noteRuntime(FERRET, RUNTIME);
    expect(await homes.runtimeInUse(RUNTIME)).toBe(true);
    expect(await homes.runtimeInUse('runtime-ffffffffffffffff')).toBe(false);
    await host.clock.advance(LATER);
    expect(await homes.runtimeInUse(RUNTIME)).toBe(false);
    await host.stop();
  });

  test('counts as in use where the processes cannot be listed', async () => {
    const { host, homes } = await homesOver({ listable: false });
    await homes.noteRuntime(FERRET, RUNTIME);
    await host.clock.advance(LATER);
    expect(await homes.runtimeInUse(RUNTIME)).toBe(true);
    await host.stop();
  });

  test("a ferret on the person's own programs, or a home with no note, keeps nothing", async () => {
    const { host, homes } = await homesOver({ home: await homePath() });
    await homes.noteRuntime(FERRET, undefined);
    host.putRoot('agent-homes', 'my0000-bbbbbbbb/AGENTS.md', 'no note here');
    host.putRoot('agent-homes', 'not a ferret/ferretry-runtime', RUNTIME);
    expect(await homes.runtimeInUse(RUNTIME)).toBe(false);
    await host.stop();
  });
});
