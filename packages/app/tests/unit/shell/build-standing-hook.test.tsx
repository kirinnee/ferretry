import { afterEach, describe, expect, test } from 'bun:test';
import { DaemonList } from '../../../src/daemons/daemon-list.ts';
import { type ShellModel, ShellContext, useAppBuildStanding } from '../../../src/shell/context.tsx';
import { ShellRuntime } from '../../../src/shell/runtime.ts';
import { type ViewPlace, WithViewPlace } from '../../../src/shell/view-place.tsx';
import { memoryStore } from '../../../src/storage/records.ts';
import { type Mounted, mount } from '../../support/dom.ts';
import { CORE, FakeTransport, inventoryOf, json } from '../client/fixtures.ts';

/**
 * THE HOOK BEHIND SETTINGS › UPDATES' BUILD LINE (`useAppBuildStanding`). The runtime is keyed by the durable paired id
 * (`daemon`); the place also carries the owner's LABEL for the machine (`machine`). A view drawn for the machine whose id
 * is `d1` and whose label is "Durian" must read the standing of `d1`: reading the label found no connection, so every
 * machine said "Older than this machine".
 */

const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await new Promise(resolve => setTimeout(resolve, 0));
};

const lists: DaemonList[] = [];
let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
  for (const daemons of lists.splice(0)) for (const id of ['d1', 'd2']) daemons.remove(id);
});

/** A runtime with connected machines `d1` and `d2`, each built at its own stamp, against an app built at `appBuild`. */
async function runtimeOf(appBuild: number, builds: Readonly<Record<string, number>>): Promise<ShellRuntime> {
  const transportOf = (build: number) =>
    new FakeTransport(request =>
      request.path === '/v1/plugins' ? json(inventoryOf(CORE)) : json({ protocol: 1, version: '5.0.0', build }),
    );
  const daemons = new DaemonList({ storage: memoryStore(), now: () => 1 });
  lists.push(daemons);
  for (const id of Object.keys(builds))
    daemons.add({
      daemon: id,
      machine: `machine-${id}`,
      deviceId: 'dev',
      address: `http://127.0.0.1:4024${id.slice(1)}`,
    });
  const runtime = new ShellRuntime({
    appVersion: '5.0.0',
    appBuild,
    surfaces: CORE,
    daemons,
    connect: async paired => transportOf(builds[paired.daemon] ?? 0),
    openingGraceMs: 0,
  });
  for (const id of Object.keys(builds)) runtime.connection(id);
  await settle();
  return runtime;
}

/** What the hook answers in each place: `machine` is the owner's label, `daemon` the paired id the runtime is keyed by. */
async function standingsDrawn(
  appBuild: number,
  builds: Readonly<Record<string, number>>,
  places: readonly { readonly daemon: string; readonly machine: string }[],
): Promise<string[]> {
  const runtime = await runtimeOf(appBuild, builds);
  const seen: string[] = places.map(() => 'nothing');
  const Probe = ({ at }: { readonly at: number }) => {
    const standing = useAppBuildStanding();
    seen[at] = standing === undefined ? 'undefined' : standing.remedy;
    return null;
  };
  view = await mount(
    <ShellContext.Provider value={{ runtime } as unknown as ShellModel}>
      {places.map((place, at) => (
        <WithViewPlace key={place.daemon} place={place as unknown as ViewPlace}>
          <Probe at={at} />
        </WithViewPlace>
      ))}
    </ShellContext.Provider>,
  );
  await settle();
  return seen;
}

describe('useAppBuildStanding reads the machine by its paired id, not by its label', () => {
  test('the same stamps on both sides: "same-build" (the label "Durian" is not an id)', async () => {
    expect(await standingsDrawn(100, { d1: 100 }, [{ daemon: 'd1', machine: 'Durian' }])).toEqual(['same-build']);
  });
  test('an app newer than the machine: "update-daemon"', async () => {
    expect(await standingsDrawn(200, { d1: 100 }, [{ daemon: 'd1', machine: 'Durian' }])).toEqual(['update-daemon']);
  });
  test('two machines with different builds each get their OWN answer, even when one label is the other machine id', async () => {
    // d1 is built as the app is; d2 is built later. d2's label is the text "d1": a hook that reads the label answers d2's
    // place with d1's standing, and d1's place (label "Durian") with nothing.
    expect(
      await standingsDrawn(100, { d1: 100, d2: 200 }, [
        { daemon: 'd1', machine: 'Durian' },
        { daemon: 'd2', machine: 'd1' },
      ]),
    ).toEqual(['same-build', 'reload-app']);
  });
});
