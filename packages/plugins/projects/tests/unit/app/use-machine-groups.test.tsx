import { describe, expect, it } from 'bun:test';
import { deviceViewHarness, fakeReachRow, interact, mount, settleUntil } from '@ferretry/app/testing';
import { ProjectInfoSchema } from '../../../contract/index.ts';
import { machinesOf, sourcesOf, useMachineGroups } from '../../../app/hooks/use-machine-groups.ts';
import { ProjectsStore } from '../../../app/lib/projects-store.ts';
import { projectsStoreFor } from '../../../app/views/context.ts';
import { scripted } from './support/client.ts';

const LIST = 'GET /v1/projects';
const row = (id: string, name: string, remote: string) =>
  ProjectInfoSchema.parse({
    id: `00000000-0000-4000-8000-00000000000${id}`,
    name,
    path: `/work/${name}`,
    source: 'existing-folder',
    createdAt: '2026-08-01T10:00:00.000Z',
    repos: [{ path: '.', remote }],
  });

function Rows({ here, store }: { readonly here: string; readonly store: ProjectsStore }) {
  const groups = useMachineGroups(here, store);
  return (
    <output>
      {groups
        .map(group => group.chips.map(chip => `${chip.daemon}${chip.reachable ? '' : '(away)'}`).join('+'))
        .join(' | ') || 'none'}
    </output>
  );
}

const read = (container: HTMLElement): string => container.querySelector('output')?.textContent ?? '';

describe('useMachineGroups', () => {
  it('joins the same project from two machines into one row, reading the other machine through its own client', async () => {
    const harness = deviceViewHarness({ plugin: 'projects', fragments: [] });
    const here = scripted({ [LIST]: [row('1', 'site', 'https://github.com/o/site')] });
    const there = scripted({ [LIST]: [row('2', 'site', 'https://github.com/o/site.git')] });
    harness.setRows([
      fakeReachRow({ daemon: 'laptop', client: here as never }),
      fakeReachRow({ daemon: 'box', client: there as never }),
    ]);
    const store = projectsStoreFor(here);
    await store.hydrate();
    const mounted = await mount(
      <harness.Harness place="daemon">
        <Rows here="laptop" store={store} />
      </harness.Harness>,
    );
    await settleUntil(() => read(mounted.container) === 'laptop+box', 'one row, two chips', interact);
    await mounted.unmount();
  });

  it('greys a machine that is offline, keeps what it last said, and reads it again when it is back', async () => {
    const harness = deviceViewHarness({ plugin: 'projects', fragments: [] });
    const here = scripted({ [LIST]: [row('1', 'site', 'https://github.com/o/site')] });
    let reads = 0;
    const there = scripted({
      [LIST]: () => {
        reads += 1;
        return [row('2', 'site', 'https://github.com/o/site')];
      },
    });
    harness.setRows([
      fakeReachRow({ daemon: 'laptop', client: here as never }),
      fakeReachRow({ daemon: 'box', client: there as never }),
    ]);
    const store = projectsStoreFor(here);
    await store.hydrate();
    const mounted = await mount(
      <harness.Harness place="daemon">
        <Rows here="laptop" store={store} />
      </harness.Harness>,
    );
    await settleUntil(() => read(mounted.container) === 'laptop+box', 'both answering', interact);

    await interact(() =>
      harness.setRows([
        fakeReachRow({ daemon: 'laptop', client: here as never }),
        fakeReachRow({ daemon: 'box', client: there as never, online: false }),
      ]),
    );
    await settleUntil(() => read(mounted.container) === 'laptop+box(away)', 'box greyed', interact);
    expect(reads).toBe(1);

    await interact(() =>
      harness.setRows([
        fakeReachRow({ daemon: 'laptop', client: here as never }),
        fakeReachRow({ daemon: 'box', client: there as never }),
      ]),
    );
    await settleUntil(() => read(mounted.container) === 'laptop+box', 'box back', interact);
    expect(reads).toBe(2);
    await mounted.unmount();
  });

  it('shows a machine whose read failed as away, and still lists this machine with no shell rows at all', async () => {
    const harness = deviceViewHarness({ plugin: 'projects', fragments: [] });
    const here = scripted({ [LIST]: [row('1', 'site', 'https://github.com/o/site')] });
    const there = scripted({ [LIST]: new Error('down') });
    const store = projectsStoreFor(here);
    await store.hydrate();
    harness.setRows([]);
    const alone = await mount(
      <harness.Harness place="daemon">
        <Rows here="laptop" store={store} />
      </harness.Harness>,
    );
    await settleUntil(() => read(alone.container) === 'laptop', 'this machine alone', interact);
    await alone.unmount();

    harness.setRows([
      fakeReachRow({ daemon: 'laptop', client: here as never }),
      fakeReachRow({ daemon: 'box', client: there as never }),
    ]);
    const mounted = await mount(
      <harness.Harness place="daemon">
        <Rows here="laptop" store={store} />
      </harness.Harness>,
    );
    await settleUntil(
      () => read(mounted.container) === 'laptop',
      'a machine that never answered adds nothing',
      interact,
    );
    await mounted.unmount();
  });
});

describe('sourcesOf and machinesOf', () => {
  it('puts this machine first on the page’s own store, names it from its row, and marks a failed read unreachable', async () => {
    const mine = new ProjectsStore({ projects: async () => [] });
    const other = scripted({ [LIST]: new Error('down') });
    const rows = [fakeReachRow({ daemon: 'box', client: other as never, machine: 'The box' })];

    const sources = sourcesOf(rows, 'laptop', mine);
    expect(sources.map(source => [source.daemon, source.machine, source.online])).toEqual([
      ['laptop', 'laptop', true],
      ['box', 'The box', true],
    ]);
    await sources[1]?.store.hydrate().catch(() => undefined);
    expect(machinesOf(sources).map(machine => [machine.daemon, machine.reachable, machine.projects])).toEqual([
      ['laptop', true, null],
      ['box', false, null],
    ]);
  });
});
