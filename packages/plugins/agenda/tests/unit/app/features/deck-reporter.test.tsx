/**
 * THE DECK REPORTER: the one Later an item hands its deck. After the item is put off its page draws with no Later of its own (it is no
 * longer open), yet the deck's bar still holds this very act for Undo and Change: it must keep working.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import { useState } from 'react';
import { DeckReporter } from '../../../../app/features/deck/deck-reporter.tsx';
import type { AskDeckSeam, DeckFact, LaterAct } from '../../../../app/features/deck/deck-seam.ts';
import { mountShell, spin } from '../../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

/** Lets the page settle until the condition holds (bounded, no clock). */
const until = async (done: () => boolean): Promise<void> => {
  for (let turn = 0; turn < 50 && !done(); turn += 1) await spin();
  expect(done()).toBe(true);
};

describe('the reporter of an item to its deck', () => {
  it('keeps the act the bar holds working after the page draws with no Later (the item is put off)', async () => {
    const calls: (string | null)[] = [];
    const act: LaterAct = async until => {
      calls.push(until);
      return 'sent';
    };
    const facts: DeckFact[] = [];
    const seam = { facts: (fact: DeckFact) => void facts.push(fact) } as unknown as AskDeckSeam;
    const control: { off: () => void } = { off: () => undefined };
    function Page() {
      const [later, setLater] = useState<LaterAct | null>(() => act);
      control.off = () => setLater(null);
      return <DeckReporter deck={seam} id="A1" later={later} version="1:" />;
    }
    mounted = await mountShell(<Page />);
    await until(() => facts.at(-1)?.later !== null && facts.length > 0);
    const held = facts.at(-1)?.later;
    expect(held).not.toBeNull();
    // The item was put off: its page re-renders with no Later of its own.
    await interact(() => control.off());
    await until(() => facts.at(-1)?.later === null);
    // Undo runs the act the bar kept: it still reaches the machine.
    await held?.(null);
    expect(calls).toEqual([null]);
    // And a Change after the page is gone for good still reaches the machine.
    await mounted?.unmount();
    mounted = null;
    await held?.('2099-01-01T09:00:00.000Z');
    expect(calls).toEqual([null, '2099-01-01T09:00:00.000Z']);
  });

  it('says so when an item never had a Later', async () => {
    const facts: DeckFact[] = [];
    const seam = { facts: (fact: DeckFact) => void facts.push(fact) } as unknown as AskDeckSeam;
    mounted = await mountShell(<DeckReporter deck={seam} id="A2" later={null} version="1:" />);
    await spin();
    expect(facts.at(-1)?.later).toBeNull();
  });
});
