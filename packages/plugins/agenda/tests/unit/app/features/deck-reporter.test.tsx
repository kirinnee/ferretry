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
  const setup = () => {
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
    return { calls, facts, control, Page };
  };

  it('put off once: Undo and Change go on with that very act after the page says no Later, and after it is gone', async () => {
    const { calls, facts, control, Page } = setup();
    mounted = await mountShell(<Page />);
    await until(() => facts.at(-1)?.later !== null && facts.length > 0);
    const held = facts.at(-1)?.later;
    expect(held).not.toBeNull();
    // The Later is pressed while the page still has one.
    await held?.('2099-01-01T09:00:00.000Z');
    // The item is put off: its page re-renders with no Later of its own.
    await interact(() => control.off());
    await until(() => facts.at(-1)?.later === null);
    // Change (a second Later) goes on with the pressed act, and so does the page being gone; the Undo then ends it.
    await held?.('2099-01-01T10:00:00.000Z');
    await mounted?.unmount();
    mounted = null;
    await held?.('2099-01-01T11:00:00.000Z');
    await held?.(null);
    expect(calls).toEqual(['2099-01-01T09:00:00.000Z', '2099-01-01T10:00:00.000Z', '2099-01-01T11:00:00.000Z', null]);
  });

  it('never put off from here and the page says no Later: refused, not run with an old act', async () => {
    const { calls, facts, control, Page } = setup();
    mounted = await mountShell(<Page />);
    await until(() => facts.at(-1)?.later !== null && facts.length > 0);
    const held = facts.at(-1)?.later;
    await interact(() => control.off());
    await until(() => facts.at(-1)?.later === null);
    await expect(held?.('2099-01-01T09:00:00.000Z')).rejects.toThrow('cannot be put off');
    expect(calls).toEqual([]);
  });

  it('a refused first Later keeps nothing: after the page says no Later, a new press is refused and nothing is sent', async () => {
    const calls: (string | null)[] = [];
    const act: LaterAct = async until => {
      calls.push(until);
      throw new Error('refused');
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
    await until(() => facts.length > 0);
    const held = facts.at(-1)?.later;
    await expect(held?.('2099-01-01T09:00:00.000Z')).rejects.toThrow('refused');
    await interact(() => control.off());
    await until(() => facts.at(-1)?.later === null);
    await expect(held?.('2099-01-01T10:00:00.000Z')).rejects.toThrow('cannot be put off');
    expect(calls).toEqual(['2099-01-01T09:00:00.000Z']);
  });

  it('Later, Undo, then the page says no Later: a new press is refused (an Undo ends the kept act)', async () => {
    const { calls, facts, control, Page } = setup();
    mounted = await mountShell(<Page />);
    await until(() => facts.length > 0);
    const held = facts.at(-1)?.later;
    await held?.('2099-01-01T09:00:00.000Z');
    await held?.(null);
    await interact(() => control.off());
    await until(() => facts.at(-1)?.later === null);
    await expect(held?.('2099-01-01T10:00:00.000Z')).rejects.toThrow('cannot be put off');
    expect(calls).toEqual(['2099-01-01T09:00:00.000Z', null]);
  });

  it('says so when an item never had a Later', async () => {
    const facts: DeckFact[] = [];
    const seam = { facts: (fact: DeckFact) => void facts.push(fact) } as unknown as AskDeckSeam;
    mounted = await mountShell(<DeckReporter deck={seam} id="A2" later={null} version="1:" />);
    await spin();
    expect(facts.at(-1)?.later).toBeNull();
  });
});
