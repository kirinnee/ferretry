/**
 * EVERY PAGE OF AN ITEM NAMES ITS FERRET, and the name is a press to that ferret's chat: as a page, as a card of the deck, over that chat and over
 * another, with the message box and without, open and closed. What the program itself asks says "Ferretry".
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted, mount } from '@ferretry/app/testing';
import { OverlayOwnChatProvider, RouterProvider } from '@ferretry/app/testing/router';
import { useEffect } from 'react';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { Deck } from '../../../../app/features/deck/deck.tsx';
import { AGENDA_CONVERSATION_SLOT } from '../../../../contract/index.ts';
import { spin, tableOf } from '../../../support/app/agenda-mount.tsx';
import { askWorld, full, row } from '../../../support/app/ask-world.ts';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';
import { SlotShell } from '../../../support/app/slot-shell.tsx';

ensureDom();
parkLongWaits();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

/** That ferret's message box: it is there and can be typed in. */
const Box = ({ onUsable }: Record<string, unknown>) => {
  useEffect(() => (onUsable as ((usable: boolean) => void) | undefined)?.(true), [onUsable]);
  return <textarea aria-label="Reply to ferret-1" />;
};

type Over = NonNullable<Parameters<typeof full>[1]>;
/** What the page says whose item it is: its words, and where a press goes. */
const named = async (
  over: Over,
  { deck = false, box = false, chat }: { readonly deck?: boolean; readonly box?: boolean; readonly chat?: string } = {},
) => {
  const world = askWorld();
  world.daemon.asks.A1 = full(1, over);
  const { runtime } = tableOf(world);
  const rows = [row(1, over)];
  mounted = await mount(
    <RouterProvider>
      <SlotShell
        href={(_daemon, plugin, screen, params) =>
          plugin === 'conversation' && screen === 'chat' ? `/chat/${params?.ferret ?? ''}` : undefined
        }
        panels={box ? { [AGENDA_CONVERSATION_SLOT]: [{ plugin: 'board', id: 'box', view: Box }] } : {}}
      >
        <OverlayOwnChatProvider value={chat === undefined ? undefined : `${runtime.connection.daemonId}/${chat}`}>
          {deck ? (
            <Deck onClose={() => {}} place="Inbox" rows={rows} runtime={runtime} start={rows} />
          ) : (
            <AskPage ask="A1" onBack={() => {}} runtime={runtime} />
          )}
        </OverlayOwnChatProvider>
      </SlotShell>
    </RouterProvider>,
  );
  await spin();
  expect(mounted.container.querySelector('textarea') !== null).toBe(box);
  const found = [...mounted.container.querySelectorAll('.fy-ask-state > [data-ask-ferret]')].map(each => [
    each.textContent,
    each.getAttribute('href'),
  ]);
  await mounted.unmount();
  mounted = null;
  return found;
};

describe('whose item it is', () => {
  const ITS = [['Ferret-1', '/chat/ferret-1']];
  const CHOICE: Over = { from: 'ferret-1', type: 'choice', options: [{ label: 'Blue' }, { label: 'Red' }] };

  it('stands on its page and on its card in the deck, with the message box and without', async () => {
    for (const deck of [false, true])
      for (const box of [false, true])
        expect([deck, box, await named(CHOICE, { deck, box })]).toEqual([deck, box, ITS]);
  });

  it('stands over that ferret’s own chat and over another’s', async () => {
    for (const chat of ['ferret-1', 'ferret-2']) expect(await named(CHOICE, { chat })).toEqual(ITS);
  });

  it('stands on a closed one, and where the title begins with the name already', async () => {
    expect(await named({ ...CHOICE, state: 'answered' })).toEqual(ITS);
    expect(await named({ ...CHOICE, title: 'ferret-1 needs a colour' })).toEqual(ITS);
  });

  it('says Ferretry for what the program asks about no ferret, and says it where an item has none', async () => {
    const none: Over = { ...CHOICE, from: undefined };
    expect(await named({ ...none, raisedBy: 'daemon', about: { kind: 'machine' } as never })).toEqual([
      ['Ferretry', null],
    ]);
    expect(await named({ ...none, raisedBy: 'daemon', about: { kind: 'ferret', ref: 'nobody' } as never })).toEqual([
      ['Ferretry', null],
    ]);
    expect(await named({ ...none, raisedBy: 'human', state: 'dismissed' })).toEqual([['No ferret', null]]);
  });
});
