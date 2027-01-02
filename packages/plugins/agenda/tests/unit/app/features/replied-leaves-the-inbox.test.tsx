/**
 * WHAT HE REPLIED TO STANDS IN NONE OF THE INBOX'S LISTS, while the reply is on its way, once the ferret has begun, on another device and after the page is
 * loaded anew; on the item's own page it says with whom it is. Over the real Inbox and the real item page; the machine is a stand-in. Made-up content.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, installManualClock, interact, type ManualClock, type Mounted } from '@ferretry/app/testing';
import type { ScreenProps } from '@ferretry/kernel/manifest';
import type { AskRow } from '../../../../contract/index.ts';
import { INBOX_FILTERS } from '../../../../app/lib/places.ts';
import { createAgendaAskScreen } from '../../../../app/views/agenda-ask-screen.tsx';
import { createAgendaScreen } from '../../../../app/views/agenda-screen.tsx';
import { AGENDA_SCREENS, click, goTo, mountShell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';
import { type AskWorld, askWorld, full, page, row } from '../../../support/app/ask-world.ts';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

const DAEMON = 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
let mounted: Mounted | null = null;
let clock: ManualClock;
beforeEach(() => {
  clock = installManualClock();
  globalThis.localStorage?.clear();
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  clock.restore();
});

const ACTION = {
  type: 'choice',
  options: [
    { id: 'approve', label: 'Approve' },
    { id: 'not-now', label: 'Not now' },
  ],
};

/** One machine with one plan that needs his yes. `take()`: it has the reply now; `begin()`: that stands in the ferret's transcript. */
const machine = () => {
  let plan: AskRow = row(1, { type: 'agenda', title: 'The plan for the pond', from: 'ferret-1' });
  const world = askWorld();
  let landed: () => void = () => undefined;
  const stands = () => {
    world.daemon.asks.A1 = full(1, { ...plan, why: 'The plan is written.' });
    world.daemon.agendas.A1 = {
      id: 'A1',
      etag: 'A1.v1',
      state: plan.state,
      waiting: plan.waiting,
      request: { yes: ['approve'] },
      ...(plan.reply === undefined ? {} : { reply: plan.reply }),
      agenda: {
        title: plan.title,
        premise: 'The pond needs a pump.',
        context: '',
        whereWeAre: 'Nothing is built.',
        links: { tasks: [], artifacts: [] },
        rounds: [{ action: ACTION }],
      },
      action: ACTION,
    };
  };
  stands();
  world.daemon.pagesFor = query =>
    page(
      [plan].filter(
        each =>
          (query.state ?? 'open').split(',').includes(each.state) &&
          query.requests !== 'only' &&
          (query.reply !== 'only' || each.reply !== undefined),
      ),
    );
  world.daemon.routes = {
    'POST /v1/agendas/:id/answer': init => {
      const pressed = 'reply' in ((init as { readonly body: object }).body ?? {});
      return new Promise(resolve => {
        landed = () => {
          const at = new Date().toISOString();
          plan = { ...plan, waiting: 'ferret', reply: { ferret: 'ferret-1', state: 'awaiting', at } };
          if (pressed) plan = { ...plan, state: 'answered', answeredBy: 'device:phone' };
          stands();
          resolve(pressed ? { answered: true, told: 'ferret-1' } : { added: true, told: 'ferret-1' });
        };
      });
    },
  };
  const hear = async () => {
    await interact(() => world.changed('A1'));
    await spin();
  };
  return {
    world,
    take: async () => {
      await interact(() => landed());
      await hear();
    },
    begin: async () => {
      if (plan.reply !== undefined) plan = { ...plan, reply: { ...plan.reply, state: 'working' } };
      stands();
      await hear();
    },
  };
};

/** A device (or the same one after its page was loaded anew: nothing of the page before is left). */
const device = (world: AskWorld) => {
  const table = tableOf(world, DAEMON);
  table.ferrets = [{ id: 'ferret-1', name: 'Mira' }];
  return table;
};
type Device = ReturnType<typeof device>;

const inbox = async (table: Device): Promise<Record<string, readonly (string | null)[]>> => {
  await mounted?.unmount();
  goTo(`/d/${DAEMON}/agenda`);
  const Screen = createAgendaScreen(table.runtime);
  mounted = await mountShell(<Screen {...({ params: {} } as unknown as ScreenProps)} />, AGENDA_SCREENS);
  await spin();
  const root = mounted.container;
  const found: Record<string, readonly (string | null)[]> = {};
  for (const filter of INBOX_FILTERS) {
    await click(root, `[data-inbox-filter="${filter}"]`);
    await spin();
    found[filter] = [...root.querySelectorAll('[data-ask]')].map(each => each.getAttribute('data-ask'));
  }
  return found;
};
const NOWHERE = { needs: [], updates: [], later: [], done: [] };

const item = async (table: Device): Promise<HTMLElement> => {
  await mounted?.unmount();
  goTo(`/d/${DAEMON}/agenda/ferret-1/A1`);
  const Screen = createAgendaAskScreen(table.runtime);
  mounted = await mountShell(
    <Screen {...({ params: { ferret: 'ferret-1', ask: 'A1' } } as unknown as ScreenProps)} />,
    AGENDA_SCREENS,
  );
  await spin();
  await interact(() => clock.advance(600));
  return mounted.container;
};
const says = async (table: Device) => (await item(table)).querySelector('[data-ask-replied]')?.textContent;

describe('an item he replied to', () => {
  for (const how of ['words on a plan', 'a press on Approve'] as const)
    it(`${how}: it is in none of the four lists, here and on another device, from the press on, once the ferret has begun, and after a reload`, async () => {
      const { world, take, begin } = machine();
      const [here, other] = [device(world), device(world)];
      expect(await inbox(here)).toEqual({ ...NOWHERE, needs: ['A1'] });

      const root = await item(here);
      if (how === 'a press on Approve') await click(root, '[data-answer="approve"], [data-answer="act:yes"]');
      else
        await interact(() => {
          void here.answers.words(
            DAEMON as never,
            world.daemon.asks.A1 as never,
            {
              ferret: 'ferret-1',
              item: { id: 'A1', title: 'The plan for the pond', questions: [] } as never,
              etag: 'A1.v1',
            },
            'How deep is the pond?',
          );
        });
      await spin();
      expect(await inbox(here), 'the machine has said nothing yet').toEqual(NOWHERE);

      await take();
      expect(await says(here)).toBe('Awaiting Mira');
      for (const each of [here, other, device(world)]) expect(await inbox(each)).toEqual(NOWHERE);

      await begin();
      expect(await says(other)).toBe('Mira is working on it');
      for (const each of [here, other, device(world)]) expect(await inbox(each)).toEqual(NOWHERE);
    });
});
