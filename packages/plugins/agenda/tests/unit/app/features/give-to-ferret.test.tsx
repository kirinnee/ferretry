/** AN ITEM WITH NO FERRET CAN BE GIVEN ONE on its page: one press, a list, and the page reads the item again. */
import { afterEach, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { givable } from '../../../../app/features/agenda/give-to-ferret.tsx';
import { mountShell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const draw = async (over: NonNullable<Parameters<typeof full>[1]>) => {
  const world = askWorld();
  world.daemon.asks.A1 = full(1, { type: 'agenda', from: undefined, ...over } as never);
  mounted = await mountShell(<AskPage ask="A1" onBack={() => {}} runtime={tableOf(world).runtime} />);
  await spin();
  return mounted.container;
};

it('stands on an item a hand wrote that has no ferret, and on no other', async () => {
  const root = await draw({ raisedBy: 'human' });
  expect(root.querySelector('.fy-ask-state > [data-ask-ferret]')?.textContent).toBe('No ferret');
  expect(root.querySelector('[data-ask-give] button')?.textContent).toContain('Give it to a ferret');
  await mounted?.unmount();
  expect((await draw({ raisedBy: 'daemon' })).querySelector('[data-ask-give]')).toBeNull();
  await mounted?.unmount();
  expect((await draw({ raisedBy: 'agent', from: 'ferret-1' })).querySelector('[data-ask-give]')).toBeNull();
});

it('says in one line why an item has the ferret it has', async () => {
  const world = askWorld();
  world.daemon.asks.A1 = full(1, { type: 'agenda', from: 'ferret-1' });
  const line = 'Given to Wren: Finch asked it and is stopped, and Wren has its task now.';
  world.daemon.agendas.A1 = {
    id: 'A1',
    etag: 'etag-1',
    state: 'open',
    action: { type: 'got-it' },
    given: line,
    agenda: {
      premise: 'The gate is mended.',
      context: '',
      whereWeAre: '',
      links: { tasks: [], artifacts: [] },
      rounds: [{ action: { type: 'got-it' } }],
    },
  } as never;
  mounted = await mountShell(<AskPage ask="A1" onBack={() => {}} runtime={tableOf(world).runtime} />);
  await spin();
  expect([...mounted.container.querySelectorAll('.fy-ask-state > [data-ask-given]')].map(each => each.textContent)).toEqual([line]);
});

it('lists the ferrets that run first, each with what it works on', () => {
  const names = new Map([
    ['f-1', { callsign: 'Wren', status: 'stopped', task: 'The pond' }],
    ['f-2', { callsign: 'Finch', status: 'working', task: 'The gate' }],
    ['f-3', { callsign: 'Mira' }],
  ]);
  expect(givable(names)).toEqual([
    { value: 'f-2', label: 'Finch', hint: 'The gate' },
    { value: 'f-3', label: 'Mira' },
    { value: 'f-1', label: 'Wren', hint: 'The pond · stopped' },
  ]);
});
