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
  for (const daemons of lists.splice(0)) daemons.remove('d1');
});

/** A runtime with ONE connected machine, id `d1`, built at `daemonBuild` against an app built at `appBuild`. */
async function runtimeOf(appBuild: number, daemonBuild: number): Promise<ShellRuntime> {
  const transport = new FakeTransport(request =>
    request.path === '/v1/plugins'
      ? json(inventoryOf(CORE))
      : json({ protocol: 1, version: '5.0.0', build: daemonBuild }),
  );
  const daemons = new DaemonList({ storage: memoryStore(), now: () => 1 });
  lists.push(daemons);
  daemons.add({ daemon: 'd1', machine: 'laptop', deviceId: 'dev', address: 'http://127.0.0.1:40245' });
  const runtime = new ShellRuntime({
    appVersion: '5.0.0',
    appBuild,
    surfaces: CORE,
    daemons,
    connect: async () => transport,
    openingGraceMs: 0,
  });
  runtime.connection('d1');
  await settle();
  return runtime;
}

/** What the hook answers when drawn for the place `d1` / "Durian". */
async function standingDrawn(appBuild: number, daemonBuild: number): Promise<string> {
  const runtime = await runtimeOf(appBuild, daemonBuild);
  let seen = 'nothing';
  const Probe = () => {
    const standing = useAppBuildStanding();
    seen = standing === undefined ? 'undefined' : standing.remedy;
    return null;
  };
  view = await mount(
    <ShellContext.Provider value={{ runtime } as unknown as ShellModel}>
      <WithViewPlace place={{ daemon: 'd1', machine: 'Durian' } as unknown as ViewPlace}>
        <Probe />
      </WithViewPlace>
    </ShellContext.Provider>,
  );
  await settle();
  return seen;
}

describe('useAppBuildStanding reads the machine by its paired id, not by its label', () => {
  test('the same stamps on both sides: "same-build" (the label "Durian" is not an id)', async () => {
    expect(await standingDrawn(100, 100)).toBe('same-build');
  });
  test('an app newer than the machine: "update-daemon"', async () => {
    expect(await standingDrawn(200, 100)).toBe('update-daemon');
  });
});
