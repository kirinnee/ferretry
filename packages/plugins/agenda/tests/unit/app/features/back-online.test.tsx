/**
 * AN AGENDA ITEM ANSWERED ON ANOTHER DEVICE WHILE THIS ONE WAS OFFLINE shows the truth when the connection is back: the page was open, the
 * machine said "the asks changed" and this device never heard it, then the item was answered elsewhere. Made-up content.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { askWorld, full, page, row } from '../../../support/app/ask-world.ts';
import { mountShell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const FIELDS = [{ id: 'region', type: 'one', label: 'Which region?', options: [{ label: 'EU' }, { label: 'US' }] }];
const agendaOf = (state: 'open' | 'answered') => ({
  id: 'A9',
  etag: state === 'open' ? 'etag-1' : 'etag-2',
  state,
  waiting: 'owner',
  topic: 'A7',
  agenda: {
    title: 'Night settings',
    topic: 'A7',
    premise: 'The night job needs your settings.',
    context: '',
    whereWeAre: 'Waiting for the form.',
    links: { tasks: [], artifacts: [] },
    rounds: [{ action: { type: 'form', fields: FIELDS } }],
  },
  action: { type: 'form', fields: FIELDS },
});
const askRow = (state: 'open' | 'answered') => row(9, { type: 'agenda', state, title: 'Night settings' });

const setup = (inList: boolean) => {
  const world = askWorld(inList ? { '': page([askRow('open')]) } : { '': page([]) });
  world.daemon.asks.A9 = full(9, { type: 'agenda', from: undefined, about: { kind: 'machine' }, raiser: 'board', title: 'Night settings' });
  world.daemon.agendas.A9 = agendaOf('open');
  return tableOf(world);
};
const answeredElsewhere = (table: ReturnType<typeof tableOf>, bumpVersion: boolean): void => {
  const { daemon } = table.world;
  daemon.asks.A9 = full(9, {
    type: 'agenda',
    state: 'answered',
    from: undefined,
    about: { kind: 'machine' },
    raiser: 'board',
    title: 'Night settings',
    version: bumpVersion ? 2 : 1,
  });
  daemon.agendas.A9 = agendaOf('answered');
  daemon.pages = { '': page([]) };
};
const open = async (table: ReturnType<typeof tableOf>): Promise<HTMLElement> => {
  mounted = await mountShell(<AskPage ask="A9" onBack={() => {}} runtime={table.runtime} />);
  await spin();
  return mounted.container;
};
const offersTheForm = (root: ParentNode): boolean => root.querySelector('[data-form-send]') !== null;

describe('an agenda item answered elsewhere while this device was offline', () => {
  it('baseline: the event path closes the page (the machine said it live)', async () => {
    const table = setup(true);
    const root = await open(table);
    expect(offersTheForm(root), root.textContent ?? '').toBe(true);
    answeredElsewhere(table, true);
    table.world.changed();
    await spin(20);
    expect(offersTheForm(root), root.textContent ?? '').toBe(false);
  });

  for (const [inList, bump] of [
    [true, true],
    [true, false],
    [false, true],
    [false, false],
  ] as const) {
    it(`the event was missed, the connection is back: the page says so (row in the list: ${inList}, the ask's version moves: ${bump})`, async () => {
      const table = setup(inList);
      const root = await open(table);
      answeredElsewhere(table, bump);
      // The feed comes live again: what the runtime does then is read the list once more. Nothing else is told.
      const before = table.world.daemon.asked.length;
      await table.store.refresh(table.runtime.connection.daemonId, table.runtime.client, true);
      await spin(30);
      const since = table.world.daemon.asked.slice(before).map(each => each.route);
      expect(offersTheForm(root), `routes after the return: ${JSON.stringify(since)} | ${root.textContent?.slice(0, 80) ?? ''}`).toBe(false);
    });
  }
});
